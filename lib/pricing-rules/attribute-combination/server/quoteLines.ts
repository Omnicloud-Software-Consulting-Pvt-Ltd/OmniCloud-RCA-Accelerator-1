/**
 * Quote and quote line integration. For each line it:
 *   1. reads the line's product, quantity, list price, manual discount, and selected attributes (QuoteLineItemAttribute);
 *   2. finds the product's active Attribute-Based Pricing Procedure Combination;
 *   3. runs that version's Expression Set and Lookup Tables (engine.ts);
 *   4. on Apply, writes the resulting price to the line's updateable price fields and re-reads the quote totals.
 *
 * No double application: the engine always starts from the line's List Price (the Price Book price), never from the
 * price this module wrote earlier, so applying again gives the same result. A line is only written when its stored
 * price differs from the engine's result.
 *
 * Price fields: Net Unit Price is written when it's updateable (the engine's final price, including the line's manual
 * discount). When the org has no Net price fields at all, Sales Price (UnitPrice) gets the price before the manual
 * discount, because Salesforce applies the line's Discount itself there. Fields are only written when Describe reports
 * them updateable, the same rule the Quote module's list-price writer follows.
 */
import { createHash } from "node:crypto";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";
import { resolveQuoteLineItemFieldSchema } from "@/lib/quotes/metadata/lineItemFields";
import { resolveProductAttributes, picklistValueId } from "@/lib/quotes/catalog/attributes";
import { discoverComboAttributes } from "./attributes";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { calculate, round2 } from "../engine";
import { findValue } from "../validate";
import type { AttributeComboProcedure, EvaluationContext, PricingBreakdown, ProcedureVersion, QuoteLineApplication } from "../types";
import { AbpcInputError, requireSfId, type AbpcContext } from "./context";
import { newId } from "./store";
import { rampApiFor } from "@/lib/ramp/server/api";
import { repriceQuote } from "@/lib/ramp/server/runner";
import { withDiagnosis } from "@/lib/pricing/server/pricingDiagnosis";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";

type Row = Record<string, unknown>;
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const rel = (r: Row, path: string): unknown => path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Row)[k] : undefined), r);

async function fieldSet(client: SalesforceClient, sobject: string) {
  const d = await describeObjectCached(client, sobject).catch(() => null);
  return d ? { d, has: (f: string) => d.fields.some(x => x.name === f), field: (f: string) => d.fields.find(x => x.name === f) ?? null } : null;
}

/* ── Quote search ── */

export async function searchQuotes(ctx: AbpcContext, q: string) {
  const qf = await fieldSet(ctx.client, "Quote");
  if (!qf) throw new AbpcInputError("Quotes aren't available in this org.", 404);
  const cols = ["Id", "Name", ...["QuoteNumber", "Status", "TotalPrice", "GrandTotal", "LastModifiedDate"].filter(qf.has)];
  const term = q.trim().slice(0, 80);
  const where = term ? ` WHERE Name LIKE '%${soqlEscape(term)}%'${qf.has("QuoteNumber") ? ` OR QuoteNumber LIKE '%${soqlEscape(term)}%'` : ""}` : "";
  const rows = await ctx.client.queryAll<Row>(`SELECT ${cols.join(", ")} FROM Quote${where} ORDER BY LastModifiedDate DESC LIMIT 25`);
  return { quotes: rows.map(r => ({ id: String(r.Id), name: s(r.Name), quoteNumber: s(r.QuoteNumber), status: s(r.Status), totalPrice: n(r.TotalPrice), grandTotal: n(r.GrandTotal) })) };
}

/* ── Reading a quote ── */

export interface LineAttribute { recordId: string; definitionId: string | null; name: string | null; value: string | null; options: string[] }
export type LineStatus = "no-procedure" | "no-base-price" | "error" | "up-to-date" | "needs-recalculation";

export interface QuoteLineEvaluation {
  lineId: string;
  productId: string | null;
  productName: string | null;
  quantity: number;
  listPrice: number | null;
  currentUnitPrice: number | null;
  currentPriceField: string | null;
  /** Sales Price (UnitPrice) as stored. */
  salesPrice: number | null;
  /** Salesforce's Net Unit Price as stored (null when the org has no such field). */
  netUnitPrice: number | null;
  discountPercent: number;
  /** "salesforce": the active version is published natively, so Salesforce prices the line (shown in Calculation Details). "app": the app writes the price. */
  pricedBy: "salesforce" | "app" | null;
  attributes: LineAttribute[];
  procedure: { id: string; name: string; version: number; calculationMode: string } | null;
  breakdown: PricingBreakdown | null;
  inputHash: string | null;
  status: LineStatus;
  message: string;
  lastApplication: { appliedAt: string; appliedBy: string | null; version: number; finalUnitPrice: number } | null;
}

export interface QuotePricing {
  quote: { id: string; name: string | null; quoteNumber: string | null; status: string | null; totalPrice: number | null; subtotal: number | null; grandTotal: number | null; currency: string | null };
  lines: QuoteLineEvaluation[];
  /** netManagedBySalesforce: Net Unit Price exists but is Salesforce-owned, so the app writes Sales Price and Salesforce derives the net. */
  write: { netUnitPriceField: string | null; unitPriceField: string | null; netManagedBySalesforce: boolean; blockedReason: string | null };
  attributeEditing: { available: boolean; reason: string | null };
}

interface LoadedQuote { pricing: QuotePricing; versions: Map<string, { procedure: AttributeComboProcedure; version: ProcedureVersion }>; attrsByProduct: Map<string, DiscoveredAttribute[]>; qliaValueField: string | null }

function hashInputs(procedureId: string, version: number, ctx: EvaluationContext): string {
  const stable = JSON.stringify([procedureId, version, ctx.basePrice, ctx.quantity, ctx.quoteQuantity, ctx.lineDiscountPercent, Object.entries(ctx.attributesById).sort(), Object.entries(ctx.attributesByName).sort()]);
  return createHash("sha256").update(stable).digest("hex").slice(0, 24);
}

async function loadQuote(ctx: AbpcContext, quoteId: string): Promise<LoadedQuote> {
  const { client } = ctx;
  const [qf, lf, af] = await Promise.all([fieldSet(client, "Quote"), fieldSet(client, "QuoteLineItem"), fieldSet(client, "QuoteLineItemAttribute")]);
  if (!qf || !lf) throw new AbpcInputError("Quotes aren't available in this org.", 404);

  const qcols = ["Id", "Name", ...["QuoteNumber", "Status", "TotalPrice", "Subtotal", "GrandTotal", "CurrencyIsoCode"].filter(qf.has)];
  const [h] = (await client.query<Row>(`SELECT ${qcols.join(", ")} FROM Quote WHERE Id = '${soqlEscape(quoteId)}' LIMIT 1`)).records;
  if (!h) throw new AbpcInputError("Quote not found.", 404);

  const lcols = ["Id", "Product2Id", "Product2.Name", "Quantity", ...["ListPrice", "UnitPrice", "NetUnitPrice", "TotalPrice", "NetTotalPrice", "Discount", "PricebookEntryId", "SortOrder"].filter(lf.has)];
  if (lf.has("PricebookEntryId")) lcols.push("PricebookEntry.UnitPrice");
  const order = lf.has("SortOrder") ? "SortOrder NULLS LAST, CreatedDate" : "CreatedDate";
  const lines = await client.queryAll<Row>(`SELECT ${lcols.join(", ")} FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}' ORDER BY ${order} LIMIT 500`);

  // Selected attribute values per line
  const valueField = af ? (["AttributeValue", "Value"].find(af.has) ?? null) : null;
  const defField = af?.has("AttributeDefinitionId") ? "AttributeDefinitionId" : null;
  let attrRows: Row[] = [];
  if (af && valueField && lines.length) {
    const acols = ["Id", "QuoteLineItemId", valueField, ...(defField ? [defField, "AttributeDefinition.Name"] : []), ...(af.has("AttributePicklistValueId") ? ["AttributePicklistValueId"] : [])];
    const ids = lines.map(l => `'${soqlEscape(String(l.Id))}'`).join(",");
    attrRows = await client.queryAll<Row>(`SELECT ${acols.join(", ")} FROM QuoteLineItemAttribute WHERE QuoteLineItemId IN (${ids}) LIMIT 5000`)
      .catch(() => client.queryAll<Row>(`SELECT ${acols.filter(c => c !== "AttributeDefinition.Name").join(", ")} FROM QuoteLineItemAttribute WHERE QuoteLineItemId IN (${ids}) LIMIT 5000`).catch(() => []));
  }

  // Active procedure per product
  const data = await ctx.store.load(ctx.orgId);
  const versions = new Map<string, { procedure: AttributeComboProcedure; version: ProcedureVersion }>();
  for (const p of data.procedures) {
    if (p.status !== "Active" || p.activeVersion === null) continue;
    const v = p.versions.find(x => x.version === p.activeVersion);
    if (v) versions.set(p.productId.slice(0, 15), { procedure: p, version: v });
  }

  // Attribute definitions for products that have an active procedure (to map Ids to names and canonical values).
  const attrsByProduct = new Map<string, DiscoveredAttribute[]>();
  const productIds = [...new Set(lines.map(l => s(l.Product2Id)).filter((x): x is string => !!x && versions.has(x.slice(0, 15))))];
  await Promise.all(productIds.map(async pid => attrsByProduct.set(pid.slice(0, 15), (await discoverComboAttributes(client, pid).catch(() => ({ attributes: [] }))).attributes)));

  const quoteQty = new Map<string, number>();
  for (const l of lines) { const pid = s(l.Product2Id)?.slice(0, 15); if (pid) quoteQty.set(pid, (quoteQty.get(pid) ?? 0) + (n(l.Quantity) ?? 0)); }

  const schema = await resolveQuoteLineItemFieldSchema(client);
  const ev = schema.pricingModelDiagnosis.evidence;
  // Write target, in order of preference:
  //  1. Net Unit Price when the app may write it: the final price (incl. the line's discount).
  //  2. Otherwise Sales Price (UnitPrice): the adjusted price BEFORE the line discount. On Revenue Cloud orgs Net Unit
  //     Price is Salesforce-owned (read-only) and derived from Sales Price and Discount, so writing the pre-discount
  //     price never double-discounts. List Price stays untouched and is always the calculation base, so re-applying
  //     never stacks adjustments.
  const netUnitPriceField = ev.netUnitPrice?.updateable ? ev.netUnitPrice.apiName : null;
  const unitPriceField = !netUnitPriceField && ev.unitPrice?.updateable ? ev.unitPrice.apiName : null;
  const netManagedBySalesforce = !netUnitPriceField && !!ev.netUnitPrice;
  const blockedReason = netUnitPriceField || unitPriceField ? null
    : `This org's quote lines have no price field the app may write (Net Unit Price ${ev.netUnitPrice ? "is read-only" : "doesn't exist"}, Sales Price ${ev.unitPrice ? "is read-only" : "doesn't exist"}). Results are shown but can't be saved to the lines.`;
  const currentPriceField = netUnitPriceField ? netUnitPriceField : unitPriceField ? unitPriceField : ev.netUnitPrice ? "NetUnitPrice" : "UnitPrice";

  const lastApp = new Map<string, QuoteLineApplication>();
  for (const a of data.applications) if (a.quoteId === quoteId) lastApp.set(a.quoteLineId, a);

  const evaluations: QuoteLineEvaluation[] = lines.map(l => {
    const lineId = String(l.Id);
    const productId = s(l.Product2Id);
    const pid15 = productId?.slice(0, 15) ?? "";
    const discovered = attrsByProduct.get(pid15) ?? [];
    const attributes: LineAttribute[] = attrRows.filter(a => a.QuoteLineItemId === l.Id).map(a => {
      const defId = defField ? s(a[defField]) : null;
      const def = discovered.find(d => d.attributeDefinitionId && defId && d.attributeDefinitionId.slice(0, 15) === defId.slice(0, 15));
      return { recordId: String(a.Id), definitionId: defId, name: def?.name ?? s(rel(a, "AttributeDefinition.Name")), value: valueField ? s(a[valueField]) : null, options: def ? def.values.map(v => v.label || v.value) : [] };
    });
    const listPrice = n(l.ListPrice) ?? n(rel(l, "PricebookEntry.UnitPrice"));
    const quantity = n(l.Quantity) ?? 0;
    const discountPercent = n(l.Discount) ?? 0;
    const currentUnitPrice = n(l[currentPriceField]);
    const netUnitPrice = lf.has("NetUnitPrice") ? n(l.NetUnitPrice) : null;
    const app = lastApp.get(lineId);
    const act = versions.get(pid15);
    const pricedBy = !act ? null : act.procedure.native && act.procedure.native.version === act.version.version ? "salesforce" as const : "app" as const;
    const base = {
      lineId, productId, productName: s(rel(l, "Product2.Name")), quantity, listPrice, currentUnitPrice, currentPriceField, salesPrice: n(l.UnitPrice), netUnitPrice, discountPercent, pricedBy, attributes,
      lastApplication: app ? { appliedAt: app.appliedAt, appliedBy: app.appliedBy, version: app.version, finalUnitPrice: app.breakdown.finalUnitPrice } : null,
    };
    const active = versions.get(pid15);
    if (!active) return { ...base, procedure: null, breakdown: null, inputHash: null, status: "no-procedure" as const, message: "No active Attribute-Based Pricing Procedure Combination for this product." };
    if (active.procedure.native && active.procedure.native.version !== active.version.version) {
      // Salesforce still applies the older published version; pricing by the app on top would apply adjustments twice.
      return { ...base, procedure: { id: active.procedure.id, name: active.procedure.name, version: active.version.version, calculationMode: active.version.calculationMode }, breakdown: null, inputHash: null, status: "error" as const, message: `Salesforce still has v${active.procedure.native.version} of this procedure published, but v${active.version.version} is active. Republish it (Procedures tab) before pricing this line.` };
    }
    const procedure = { id: active.procedure.id, name: active.procedure.name, version: active.version.version, calculationMode: active.version.calculationMode };
    if (listPrice === null) return { ...base, procedure, breakdown: null, inputHash: null, status: "no-base-price" as const, message: "The line has no List Price, so there's nothing to adjust." };

    const attributesById: Record<string, string> = {};
    const attributesByName: Record<string, string> = {};
    for (const a of attributes) {
      if (a.value === null) continue;
      const def = discovered.find(d => d.attributeDefinitionId && a.definitionId && d.attributeDefinitionId.slice(0, 15) === a.definitionId.slice(0, 15));
      const canonical = def ? findValue(a.value, def) ?? a.value : a.value;
      if (a.definitionId) { attributesById[a.definitionId] = canonical; if (def?.attributeDefinitionId) attributesById[def.attributeDefinitionId] = canonical; }
      if (a.name) attributesByName[a.name.toLowerCase()] = canonical;
    }
    const ectx: EvaluationContext = { basePrice: listPrice, quantity, quoteQuantity: quoteQty.get(pid15) ?? quantity, lineDiscountPercent: discountPercent, attributesById, attributesByName };
    const breakdown = calculate({ expressionSet: active.version.expressionSet, lookupTables: active.version.lookupTables, calculationMode: active.version.calculationMode, ctx: ectx });
    const inputHash = hashInputs(active.procedure.id, active.version.version, ectx);
    if (breakdown.errors.length) return { ...base, procedure, breakdown, inputHash, status: "error" as const, message: breakdown.errors.join(" ") };
    const matched = breakdown.components.filter(c => c.applied).length;
    if (base.pricedBy === "salesforce") {
      // Salesforce applies the adjustment: Sales Price must be back at List Price (no manual override) and Net Unit Price must match.
      const unitPrice = n(l.UnitPrice);
      const overridden = unitPrice !== null && Math.abs(unitPrice - listPrice) >= 0.005;
      const netOk = netUnitPrice !== null && Math.abs(round2(netUnitPrice) - breakdown.finalUnitPrice) < 0.005;
      const current = netOk && !overridden;
      return {
        ...base, procedure, breakdown, inputHash, status: current ? "up-to-date" as const : "needs-recalculation" as const,
        message: current ? `Priced by Salesforce (${matched} rule${matched === 1 ? "" : "s"}, shown in its Calculation Details).`
          : overridden ? `Sales Price is set manually (${unitPrice}), which overrides Salesforce pricing. Apply resets it to List Price and reprices the quote in Salesforce.`
          : `Salesforce's Net Unit Price (${netUnitPrice ?? "empty"}) differs from the expected ${breakdown.finalUnitPrice}. Apply reprices the quote in Salesforce.`,
      };
    }
    const target = netUnitPriceField || !unitPriceField ? breakdown.finalUnitPrice : breakdown.adjustedUnitPrice;
    const upToDate = currentUnitPrice !== null && Math.abs(round2(currentUnitPrice) - target) < 0.005;
    return {
      ...base, procedure, breakdown, inputHash, status: upToDate ? "up-to-date" as const : "needs-recalculation" as const,
      message: upToDate ? `Price is current (${matched} rule${matched === 1 ? "" : "s"} applied).` : `${matched} rule${matched === 1 ? "" : "s"} match. The stored price differs from the calculated price, so the line needs recalculation.`,
    };
  });

  const attributeEditing = !af || !valueField ? { available: false, reason: "This org has no QuoteLineItemAttribute value field." }
    : !af.field(valueField)?.updateable ? { available: false, reason: "Quote line attribute values are read-only in this org. Change them in the Quotes module." }
    : { available: true, reason: null };

  return {
    pricing: {
      quote: { id: String(h.Id), name: s(h.Name), quoteNumber: s(h.QuoteNumber), status: s(h.Status), totalPrice: n(h.TotalPrice), subtotal: n(h.Subtotal), grandTotal: n(h.GrandTotal), currency: s(h.CurrencyIsoCode) },
      lines: evaluations,
      write: { netUnitPriceField, unitPriceField, netManagedBySalesforce, blockedReason },
      attributeEditing,
    },
    versions, attrsByProduct, qliaValueField: valueField,
  };
}

export async function evaluateQuote(ctx: AbpcContext, quoteId: string): Promise<QuotePricing> {
  return (await loadQuote(ctx, requireSfId(quoteId, "Quote"))).pricing;
}

/* ── Applying ── */

export interface ApplyLineResult { lineId: string; productName: string | null; outcome: "written" | "skipped" | "failed"; detail: string }

export async function applyQuote(ctx: AbpcContext, quoteId: string, body: Record<string, unknown>): Promise<{ results: ApplyLineResult[]; pricing: QuotePricing; salesforcePricing: { ok: boolean; message: string } | null }> {
  requireSfId(quoteId, "Quote");
  const only = Array.isArray(body.lineIds) ? new Set(body.lineIds.filter((x): x is string => typeof x === "string")) : null;
  const { pricing } = await loadQuote(ctx, quoteId);
  const { netUnitPriceField, unitPriceField, blockedReason } = pricing.write;
  const lf = await fieldSet(ctx.client, "QuoteLineItem");
  const netTotalField = netUnitPriceField && lf?.field("NetTotalPrice")?.updateable ? "NetTotalPrice" : null;
  const salesPriceWritable = !!lf?.field("UnitPrice")?.updateable;

  const results: ApplyLineResult[] = [];
  const updates: { Id: string; [k: string]: unknown }[] = [];
  const pending = new Map<string, QuoteLineEvaluation>();
  /** Lines priced by Salesforce's own engine (the procedure is published natively). */
  const salesforceLines = new Map<string, QuoteLineEvaluation>();
  for (const line of pricing.lines) {
    if (only && !only.has(line.lineId)) continue;
    if (line.status === "no-procedure" || line.status === "no-base-price") { results.push({ lineId: line.lineId, productName: line.productName, outcome: "skipped", detail: line.message }); continue; }
    if (line.status === "error") { results.push({ lineId: line.lineId, productName: line.productName, outcome: "failed", detail: line.message }); continue; }
    if (line.status === "up-to-date") { results.push({ lineId: line.lineId, productName: line.productName, outcome: "skipped", detail: "Already at the calculated price. Nothing was written." }); continue; }
    if (line.pricedBy === "salesforce") {
      // Clear a manual Sales Price so Salesforce's pricing procedure applies the attribute adjustment itself.
      if (line.listPrice !== null && line.salesPrice !== null && Math.abs(line.salesPrice - line.listPrice) >= 0.005) {
        if (!salesPriceWritable) { results.push({ lineId: line.lineId, productName: line.productName, outcome: "failed", detail: "Sales Price is set manually and the app can't edit it, so Salesforce pricing can't take over." }); continue; }
        updates.push({ Id: line.lineId, UnitPrice: line.listPrice });
        pending.set(line.lineId, line);
      }
      salesforceLines.set(line.lineId, line);
      continue;
    }
    if (blockedReason) { results.push({ lineId: line.lineId, productName: line.productName, outcome: "failed", detail: blockedReason }); continue; }
    const b = line.breakdown!;
    const rec: { Id: string; [k: string]: unknown } = { Id: line.lineId };
    if (netUnitPriceField) { rec[netUnitPriceField] = b.finalUnitPrice; if (netTotalField) rec[netTotalField] = b.finalTotalPrice; }
    else if (unitPriceField) rec[unitPriceField] = b.adjustedUnitPrice;
    updates.push(rec);
    pending.set(line.lineId, line);
  }

  const apps: QuoteLineApplication[] = [];
  const record = (line: QuoteLineEvaluation, fields: Record<string, number>) => apps.push({
    id: newId("app"), orgId: ctx.orgId, quoteId, quoteLineId: line.lineId, procedureId: line.procedure!.id, version: line.procedure!.version,
    inputHash: line.inputHash!, breakdown: line.breakdown!, fieldsWritten: fields, appliedAt: new Date().toISOString(), appliedBy: ctx.username,
  });
  const failedReset = new Set<string>();
  for (let i = 0; i < updates.length; i += 200) {
    const chunk = updates.slice(i, i + 200);
    const res = await ctx.client.compositeUpdate("QuoteLineItem", chunk, false);
    res.forEach((r, j) => {
      const line = pending.get(chunk[j].Id)!;
      const { Id: _id, ...fields } = chunk[j];
      void _id;
      if (salesforceLines.has(line.lineId)) {
        if (!r.success) { failedReset.add(line.lineId); results.push({ lineId: line.lineId, productName: line.productName, outcome: "failed", detail: `Couldn't reset Sales Price to List Price: ${r.errors?.[0]?.message ?? "rejected"}` }); }
        return;
      }
      if (r.success) {
        results.push({ lineId: line.lineId, productName: line.productName, outcome: "written", detail: Object.entries(fields).map(([k, v]) => `${k} = ${v}`).join(", ") });
        record(line, fields as Record<string, number>);
      } else results.push({ lineId: line.lineId, productName: line.productName, outcome: "failed", detail: r.errors?.[0]?.message ?? "Salesforce rejected the update." });
    });
  }

  // Salesforce-priced lines: one reprice of the quote (Place Sales Transaction, pricingPref Force), confirmed by LastPricedDate.
  let salesforcePricing: { ok: boolean; message: string } | null = null;
  const toPrice = [...salesforceLines.values()].filter(l => !failedReset.has(l.lineId));
  if (toPrice.length) {
    const api = rampApiFor(ctx.client, await latestApiVersion(ctx.client));
    const rep = await repriceQuote(api, quoteId);
    salesforcePricing = { ok: rep.ok, message: rep.ok || rep.waiting ? rep.message : await withDiagnosis(api, rep.message) };
  }

  const after = await evaluateQuote(ctx, quoteId);
  // Bundle components: the bundle's own pricing (a component discount, or "included in the bundle price") applies AFTER the
  // attribute price, so a different Net Unit Price there is expected, not a failure. Read from the org.
  const components = toPrice.length
    ? new Map((await ctx.client.query<Row>(`SELECT AssociatedQuoteLineId, ProductRelatedComponent.DoesBundlePriceIncludeChild FROM QuoteLineRelationship WHERE MainQuoteLine.QuoteId = '${soqlEscape(quoteId)}'`).then(r => r.records).catch(() => [] as Row[]))
      .map(r => [String(r.AssociatedQuoteLineId).slice(0, 15), (r.ProductRelatedComponent as Row | undefined)?.DoesBundlePriceIncludeChild === true]))
    : new Map<string, boolean>();
  for (const line of toPrice) {
    const now = after.lines.find(l => l.lineId === line.lineId);
    const expected = line.breakdown!.finalUnitPrice;
    const matches = !!now && now.netUnitPrice !== null && Math.abs(now.netUnitPrice - expected) < 0.005;
    if (matches) {
      results.push({ lineId: line.lineId, productName: line.productName, outcome: "written", detail: `Salesforce priced the line at ${now!.netUnitPrice} (List Price ${line.listPrice} plus the attribute adjustment). Open the price in Salesforce to see it in Calculation Details.` });
      record(line, {});
    } else if (now?.netUnitPrice !== null && now?.netUnitPrice !== undefined && components.has(line.lineId.slice(0, 15)) && salesforcePricing?.ok !== false) {
      const included = components.get(line.lineId.slice(0, 15));
      results.push({ lineId: line.lineId, productName: line.productName, outcome: "written", detail: included
        ? `Bundle component included in the bundle price: Salesforce priced it at ${now.netUnitPrice} (attribute price ${expected} before the bundle).`
        : `Bundle component: Salesforce priced it at ${now.netUnitPrice} — the attribute price ${expected}, then the bundle's own pricing for this component.` });
      record(line, {});
    } else {
      results.push({ lineId: line.lineId, productName: line.productName, outcome: "failed", detail: `Salesforce's Net Unit Price is ${now?.netUnitPrice ?? "empty"}, expected ${expected}. ${salesforcePricing?.message ?? ""}`.trim() });
    }
  }

  if (apps.length) {
    await ctx.store.update(ctx.orgId, d => {
      d.applications.push(...apps);
      const byProc = new Map<string, number>();
      for (const a of apps) byProc.set(a.procedureId, (byProc.get(a.procedureId) ?? 0) + 1);
      for (const [pid, count] of byProc) {
        const p = d.procedures.find(x => x.id === pid);
        p?.audit.push({ at: new Date().toISOString(), by: ctx.username, action: "applied-to-quote", detail: `Priced ${count} line(s) on quote ${pricing.quote.quoteNumber ?? quoteId}.` });
      }
    });
  }

  // App-priced lines on an org where Salesforce owns Net Unit Price: report whether it re-derived the net from Sales Price.
  if (pricing.write.netManagedBySalesforce) {
    for (const r of results) {
      if (r.outcome !== "written" || salesforceLines.has(r.lineId)) continue;
      const line = after.lines.find(l => l.lineId === r.lineId);
      const expected = pending.get(r.lineId)?.breakdown?.finalUnitPrice ?? null;
      if (!line || expected === null) continue;
      r.detail += line.netUnitPrice !== null && Math.abs(line.netUnitPrice - expected) < 0.005
        ? `. Salesforce recalculated Net Unit Price to ${line.netUnitPrice}.`
        : `. Salesforce's Net Unit Price is still ${line.netUnitPrice ?? "empty"} (expected ${expected}); reprice the quote in Salesforce to refresh it.`;
    }
  }
  return { results, pricing: after, salesforcePricing };
}

/* ── Changing a line's attribute ── */

export async function changeLineAttribute(ctx: AbpcContext, quoteId: string, body: Record<string, unknown>): Promise<{ pricing: QuotePricing; message: string }> {
  requireSfId(quoteId, "Quote");
  const lineId = requireSfId(body.lineId, "Quote line");
  const recordId = requireSfId(body.attributeRecordId, "Quote line attribute");
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if (!value) throw new AbpcInputError("Choose a value.");

  const loaded = await loadQuote(ctx, quoteId);
  if (!loaded.pricing.attributeEditing.available) throw new AbpcInputError(loaded.pricing.attributeEditing.reason ?? "Attribute editing isn't available.", 422);
  const line = loaded.pricing.lines.find(l => l.lineId === lineId);
  const attr = line?.attributes.find(a => a.recordId === recordId);
  if (!line || !attr) throw new AbpcInputError("That attribute isn't on this quote line.", 404);

  // Only real values of the product's attribute are accepted.
  const discovered = loaded.attrsByProduct.get((line.productId ?? "").slice(0, 15)) ?? (line.productId ? (await discoverComboAttributes(ctx.client, line.productId)).attributes : []);
  const def = discovered.find(d => d.attributeDefinitionId && attr.definitionId && d.attributeDefinitionId.slice(0, 15) === attr.definitionId.slice(0, 15));
  if (!def) throw new AbpcInputError("This attribute's definition couldn't be found on the product.", 422);
  const canonical = def.values.length ? findValue(value, def) : value;
  if (!canonical) throw new AbpcInputError(`“${value}” isn't a configured value of ${def.label || def.name}. Available: ${def.values.map(v => v.label || v.value).join(", ")}.`);

  const fields: Record<string, unknown> = { [loaded.qliaValueField!]: canonical };
  const af = await fieldSet(ctx.client, "QuoteLineItemAttribute");
  if (af?.field("AttributePicklistValueId")?.updateable && line.productId) {
    const catalog = await resolveProductAttributes(ctx.client, line.productId).catch(() => []);
    const pvId = picklistValueId(catalog, def.attributeDefinitionId ?? attr.definitionId ?? "", canonical);
    if (pvId) fields.AttributePicklistValueId = pvId;
  }
  await ctx.client.updateRecord("QuoteLineItemAttribute", recordId, fields);

  const active = line.procedure ? line.procedure.id : null;
  if (active) {
    await ctx.store.update(ctx.orgId, d => {
      d.procedures.find(p => p.id === active)?.audit.push({ at: new Date().toISOString(), by: ctx.username, action: "quote-attribute-changed", detail: `Quote ${loaded.pricing.quote.quoteNumber ?? quoteId}: ${def.label || def.name} changed from ${attr.value ?? "(none)"} to ${canonical}.` });
    });
  }
  const pricing = await evaluateQuote(ctx, quoteId);
  return { pricing, message: `${def.label || def.name} is now ${canonical}. The price was recalculated. Apply it to save the new price on the line.` };
}
