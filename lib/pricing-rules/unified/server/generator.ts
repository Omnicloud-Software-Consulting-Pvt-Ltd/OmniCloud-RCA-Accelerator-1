/**
 * Unified Pricing Procedure Generator — server side.
 *   analyze: requirement → AI → checked Requirement → resolved against the org (products, product fields, schedules) →
 *            procedure built in memory → preview. Nothing is written anywhere.
 *   create:  (only after the user confirms) the same build from the reviewed Requirement → Salesforce check-only
 *            validation → deploy (new procedure, version 1, inactive) → retrieve + verify step by step → activate.
 * Everything org-specific (default procedure, context definition, schedules, products, fields) is read from the
 * connected org. The default procedure, pricing recipe, plans and settings are only read, never changed.
 */
import Anthropic from "@anthropic-ai/sdk";
import JSZip from "jszip";
import { CLAUDE_MODEL } from "@/lib/config";
import { soqlEscape, type DescribeField } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { activateExpressionSetVersion } from "@/lib/pricing-rules/attribute-based/create/activation";
import { AbpcInputError, requireSfId, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { priceQuoteWithProcedure } from "@/lib/pricing-rules/bundle-based/create/quotePricingTest";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { discoverDefault, versionXml } from "@/lib/pricing-rules/formula-pricing/server/combinedProcedure";
import { packageXml } from "@/lib/pricing-rules/formula-pricing/selector";
import { SYSTEM_PROMPT, extractJson, userMessage } from "../ai";
import { UNIFIED_MARKER, buildUnifiedProcedure, defaultTechniques, scheduleRefs, verifyUnified, type BuildResult } from "../build";
import { traceProcedure } from "@/lib/pricing/server/pricingTrace";
import { groundAttributeConditions } from "../attributeGrounding";
import { MAX_NATIVE_PRODUCTS, MAX_SCOPE_PRODUCTS, NATIVE_KEYS, NATIVE_TECHNIQUES, describeAttributeRule, describeBands, describeRow, overwriteWarnings, readRequirement, unifiedApiName, withRepDiscounts, type Band, type NativeTechnique, type Operation, type Requirement, type ResolvedScope, type RowKind, type Scope } from "../model";

type Row = Record<string, unknown>;

/** Salesforce object holding each native technique's adjustment rows (Revenue Cloud schema). */
const SCHEDULE_ROWS: Partial<Record<NativeTechnique, string>> = { tier: "PriceAdjustmentTier", volume: "PriceAdjustmentTier", attribute: "AttributeBasedAdjustment", bundle: "BundleBasedAdjustment" };

export interface Readiness { technique: NativeTechnique; label: string; inDefault: boolean; rows: number | null; note: string }

export interface Analysis {
  requirement: Requirement;
  problems: string[];
  apiName: string;
  nameTaken: boolean;
  defaultProcedure: { apiName: string; label: string | null; versionNumber: number; contextDefinition: string };
  scopes: Record<string, ResolvedScope>;
  readiness: Readiness[];
  /** Tier/volume bands and bundle adjustments written into the org's schedules on Create (before the procedure is deployed). */
  nativeRows: NativeRowPlan[];
  build: Omit<BuildResult, "xml">;
  canCreate: boolean;
}

async function askAi(apiKey: string, prompt: string, answers: { question: string; answer: string }[]): Promise<unknown> {
  const res = await new Anthropic({ apiKey }).messages.create({ model: CLAUDE_MODEL, max_tokens: 3000, system: SYSTEM_PROMPT, messages: [{ role: "user", content: userMessage(prompt, answers) }] });
  const block = res.content.find(b => b.type === "text");
  return extractJson(block && "text" in block ? block.text : "");
}

/* ── Resolving scopes against the org ── */

/** A SOQL value for a field, checked against its type (and its picklist values when the picklist is restricted). */
function soqlValue(f: DescribeField, value: string): { value: string } | { error: string } {
  const v = value.trim();
  if (f.type === "boolean") return /^(true|yes)$/i.test(v) ? { value: "true" } : /^(false|no)$/i.test(v) ? { value: "false" } : { error: `"${v}" isn't true or false for ${f.label}.` };
  if (["double", "currency", "percent", "int", "long"].includes(f.type)) return Number.isFinite(Number(v)) ? { value: String(Number(v)) } : { error: `"${v}" isn't a number for ${f.label}.` };
  if (f.type === "picklist" || f.type === "multipicklist") {
    const pv = (f.picklistValues ?? []).find(p => p.active && (p.value.toLowerCase() === v.toLowerCase() || p.label.toLowerCase() === v.toLowerCase()));
    if (pv) return { value: `'${soqlEscape(pv.value)}'` };
    // Unrestricted picklists can hold values that aren't in the picklist definition: use the value as written; the product query then confirms real products have it.
    if (!f.restrictedPicklist) return { value: `'${soqlEscape(v)}'` };
    return { error: `"${v}" isn't a value of ${f.label}. Values: ${(f.picklistValues ?? []).filter(p => p.active).map(p => p.label).slice(0, 15).join(", ") || "none"}.` };
  }
  if (["string", "textarea", "email", "url", "phone", "id", "reference", "combobox"].includes(f.type)) return { value: `'${soqlEscape(v)}'` };
  return { error: `${f.label} (${f.type}) can't be used as a product condition.` };
}

/** Product name → one active product (exact name, else the only partial match), or a problem. */
async function matchProduct(ctx: AbpcContext, name: string): Promise<{ id: string; name: string } | string> {
  const term = name.slice(0, 80);
  const rows = (await ctx.client.query<Row>(`SELECT Id, Name FROM Product2 WHERE IsActive = true AND (Name LIKE '%${soqlEscape(term)}%' OR ProductCode = '${soqlEscape(term)}') ORDER BY Name LIMIT 10`)).records;
  const exact = rows.filter(r => String(r.Name ?? "").toLowerCase() === term.toLowerCase());
  const pick = exact.length === 1 ? exact[0] : rows.length === 1 ? rows[0] : null;
  if (pick) return { id: String(pick.Id), name: String(pick.Name ?? pick.Id) };
  return rows.length ? `"${name}" matches ${rows.length} products (${rows.slice(0, 5).map(r => r.Name).join(", ")}${rows.length > 5 ? ", …" : ""}). Use the exact product name.` : `No active product is called "${name}".`;
}

/**
 * The lines a custom operation applies to, resolved against the org. Conditions: product names (OR), product field
 * conditions — values of the SAME field are OR-ed, different fields are AND-ed, "notEquals" excludes — and excluded
 * products (each an AND-ed "not equal" in the line filter, so they stay excluded without a fixed list).
 */
async function resolveScope(ctx: AbpcContext, op: { scope: Scope }, describe: () => Promise<DescribeField[]>): Promise<ResolvedScope> {
  const s = op.scope;
  const out: ResolvedScope = { products: [], excludedProducts: [], sources: [], sellingModelTypes: s.sellingModelTypes, quantity: s.quantity, problems: [] };
  for (const name of s.excludeProductNames) {
    const m = await matchProduct(ctx, name);
    if (typeof m === "string") out.problems.push(`Excluded product: ${m}`); else if (!out.excludedProducts.some(p => p.id === m.id)) out.excludedProducts.push(m);
  }
  const where: string[] = ["IsActive = true"];
  if (s.productNames.length) {
    const ids: string[] = [];
    for (const name of s.productNames) { const m = await matchProduct(ctx, name); if (typeof m === "string") out.problems.push(m); else ids.push(m.id); }
    if (ids.length) where.push(`Id IN (${ids.map(i => `'${soqlEscape(i)}'`).join(",")})`);
    out.sources.push(`Products: ${s.productNames.join(" or ")}`);
  }
  if (s.productFields.length) {
    const fields = await describe();
    const byField = new Map<string, { f: DescribeField; equals: string[]; not: string[]; shown: string[]; notShown: string[] }>();
    for (const c of s.productFields) {
      const key = c.field.toLowerCase();
      const f = fields.find(x => x.name.toLowerCase() === key) ?? fields.find(x => x.label.toLowerCase() === key);
      if (!f) { out.problems.push(`Products have no field called "${c.field}".`); continue; }
      if (f.filterable === false) { out.problems.push(`The product field ${f.label} can't be filtered on.`); continue; }
      const val = soqlValue(f, c.value);
      if ("error" in val) { out.problems.push(val.error); continue; }
      const g = byField.get(f.name) ?? { f, equals: [], not: [], shown: [], notShown: [] };
      if (c.operator === "notEquals") { g.not.push(val.value); g.notShown.push(c.value); } else { g.equals.push(val.value); g.shown.push(c.value); }
      byField.set(f.name, g);
    }
    // Only "not" conditions (no product names, no "equals"): exclude the products that DO have those values, so every
    // other line — including products added later — still matches (no fixed list of all the other products).
    const onlyNot = !s.productNames.length && [...byField.values()].every(g => !g.equals.length && g.not.length);
    if (onlyNot && byField.size && !out.problems.length) {
      const any = [...byField.values()].map(g => (g.f.type === "multipicklist" ? `${g.f.name} INCLUDES (${g.not.join(",")})` : `${g.f.name} IN (${g.not.join(",")})`));
      const rows = (await ctx.client.query<Row>(`SELECT Id, Name FROM Product2 WHERE IsActive = true AND (${any.join(" OR ")}) ORDER BY Name LIMIT ${MAX_SCOPE_PRODUCTS + 1}`)).records;
      if (rows.length > MAX_SCOPE_PRODUCTS) out.problems.push(`More than ${MAX_SCOPE_PRODUCTS} products would have to be excluded; narrow the condition.`);
      for (const r of rows) if (!out.excludedProducts.some(x => x.id === String(r.Id))) out.excludedProducts.push({ id: String(r.Id), name: String(r.Name ?? r.Id) });
      for (const g of byField.values()) out.sources.push(`${g.f.label} is not ${g.notShown.join(" or ")}`);
      out.sources.push(`Products added later with ${[...byField.values()].map(g => `${g.f.label} ${g.notShown.join("/")}`).join(" or ")} aren't excluded automatically; create the procedure again to include them.`);
      if (out.excludedProducts.length) out.sources.push(`Except ${out.excludedProducts.map(x => x.name).join(", ")}`);
      return out;
    }
    for (const g of byField.values()) {
      const multi = g.f.type === "multipicklist";
      if (g.equals.length) { where.push(multi ? `${g.f.name} INCLUDES (${g.equals.join(",")})` : `${g.f.name} IN (${g.equals.join(",")})`); out.sources.push(`${g.f.label} is ${g.shown.join(" or ")}`); }
      if (g.not.length) { where.push(multi ? `${g.f.name} EXCLUDES (${g.not.join(",")})` : `${g.f.name} NOT IN (${g.not.join(",")})`); out.sources.push(`${g.f.label} is not ${g.notShown.join(" or ")}`); }
    }
  }
  if (out.excludedProducts.length) out.sources.push(`Except ${out.excludedProducts.map(p => p.name).join(", ")}`);
  if (out.problems.length || (!s.productNames.length && !s.productFields.length)) return out;
  const rows = (await ctx.client.query<Row>(`SELECT Id, Name FROM Product2 WHERE ${where.join(" AND ")} ORDER BY Name LIMIT ${MAX_SCOPE_PRODUCTS + 1}`)).records;
  const kept = rows.filter(r => !out.excludedProducts.some(p => p.id === String(r.Id)));
  const what = out.sources.filter(x => !x.startsWith("Except")).join(" and ");
  const mixHint = s.productNames.length && s.productFields.length ? " Named products and product fields must BOTH match; for \"these products or that group\" use two operations." : "";
  if (!kept.length) out.problems.push(`No active product matches ${what}${out.excludedProducts.length ? " after the exclusions" : ""}.${mixHint}`);
  else if (rows.length > MAX_SCOPE_PRODUCTS) out.problems.push(`More than ${MAX_SCOPE_PRODUCTS} products match ${what}; narrow the condition.`);
  else out.products = kept.map(r => ({ id: String(r.Id), name: String(r.Name ?? r.Id) }));
  if (s.productFields.length && out.products.length) out.sources.push(`The matching products are fixed in the procedure as of today (${out.products.length}); products added later need a new procedure.`);
  return out;
}

async function readiness(ctx: AbpcContext, defaultXml: string, wanted: NativeTechnique[]): Promise<Readiness[]> {
  const inDefault = defaultTechniques(defaultXml);
  const refs = scheduleRefs(defaultXml);
  const out: Readiness[] = [];
  for (const t of wanted) {
    const label = NATIVE_TECHNIQUES[t].label;
    if (!inDefault[t].length) { out.push({ technique: t, label, inDefault: false, rows: null, note: "Not in the org's default pricing procedure." }); continue; }
    const obj = SCHEDULE_ROWS[t];
    const ids = [...new Set(refs.filter(r => r.technique === t).map(r => r.scheduleId))];
    if (!obj || !ids.length) { out.push({ technique: t, label, inDefault: true, rows: null, note: t === "manualDiscount" ? "Applies the discount the rep types on each line." : "In the default procedure." }); continue; }
    try {
      const n = (await ctx.client.query(`SELECT COUNT() FROM ${obj} WHERE PriceAdjustmentScheduleId IN (${ids.map(i => `'${soqlEscape(i)}'`).join(",")})`)).totalSize;
      out.push({ technique: t, label, inDefault: true, rows: n, note: n ? `${n} adjustment row${n === 1 ? "" : "s"} in its price adjustment schedule.` : "Its price adjustment schedule has no rows yet, so it won't change any price until rows are added in Salesforce." });
    } catch (e) {
      out.push({ technique: t, label, inDefault: true, rows: null, note: `Its schedule rows couldn't be read (${e instanceof Error ? e.message : "error"}).` });
    }
  }
  return out;
}

/* ── Native rows: tier/volume bands and bundle adjustments the card writes into the org's own schedules ── */

type NativeRowsOp = Extract<Operation, { type: "native" }> & { technique: "tier" | "volume" | "bundle" | "attribute" };
const SM_LABEL: Record<string, string> = { OneTime: "one-time", TermDefined: "term", Evergreen: "evergreen" };

export interface NativeRowPlan {
  opId: string;
  technique: "tier" | "volume" | "bundle" | "attribute";
  title: string;
  /** tier/volume: each product with the selling models the bands are written for, and how many of its rows are replaced. */
  products: { id: string; name: string; sellingModels: { id: string; name: string; listPrice: number | null }[]; replaces: number }[];
  bands: Band[];
  /** bundle: the matched bundle and component adjustments. */
  bundle: {
    id: string; name: string; adjustments: { productId: string; productName: string; parentProductId?: string; parentName?: string; kind: RowKind; value: number }[]; whole: { kind: RowKind; value: number } | null; replaces: number;
    /**
     * Components (this bundle's and its sub-bundles') whose price is still INCLUDED in the bundle price
     * (ProductRelatedComponent.DoesBundlePriceIncludeChild): Salesforce prices those lines at 0, so they need pricing
     * separately before bundle rows can change them. adjusted = this rule has an adjustment for it (then Create is blocked).
     */
    included?: { productId: string; productName: string; parentProductId?: string; parentName?: string; adjusted: boolean }[];
  } | null;
  /**
   * attribute: the product's attribute prices, checked against its real attributes and values. Written on Create through the
   * Attribute Pricing card (save → activate → its Salesforce attribute adjustment records), updating the product's existing
   * card procedure when it has one, so the records are the same as the card makes.
   */
  attribute: { productId: string; productName: string; rules: unknown[]; baseProcedureId: string | null; baseLatestVersion: number | null; name: string; replaces: number } | null;
  summary: string;
  problems: string[];
}

const hasRows = (o: Operation): o is NativeRowsOp => o.type === "native" && !!o.rows && (o.technique === "tier" || o.technique === "volume" || o.technique === "bundle" || (o.technique === "attribute" && !!o.rows.attribute));

/** The Attribute Pricing card's context (its own store), so the records it writes stay editable from that card. */
async function attributeCardCtx(ctx: AbpcContext): Promise<AbpcContext> {
  const { sharedStore } = await import("@/lib/pricing-rules/attribute-shared/server/context");
  return { ...ctx, store: sharedStore() };
}

/** Attribute prices for one product → checked against its attributes (the Attribute Pricing card's own validation). */
async function planAttributeRows(ctx: AbpcContext, op: NativeRowsOp, out: NativeRowPlan, apiName: string): Promise<NativeRowPlan> {
  let rule = op.rows!.attribute!;
  const m = await matchProduct(ctx, rule.productName);
  if (typeof m === "string") { out.problems.push(m); return out; }
  const card = await attributeCardCtx(ctx);
  const { analyze: analyzeAttributes } = await import("@/lib/pricing-rules/attribute-combination/server/service");
  const intentsOf = (rs: typeof rule.rules) => rs.map((r, i) => ({
    id: `u${i + 1}`, logic: "AND", action: "set", sourceText: describeAttributeRule(r),
    conditions: r.conditions.map(c => ({ kind: "attribute", attribute: c.attribute, operator: "eq", values: [c.value] })),
    adjustment: { direction: r.method === "override" ? null : r.direction, method: r.method, value: r.value },
  }));
  let a = await analyzeAttributes(card, { productId: m.id, intents: intentsOf(rule.rules) });
  if (a.stage !== "analyzed") { out.problems.push(a.message); return out; }
  // Attribute words the AI shortened ("Motor" for "Motor Power") → the product's real attribute, only when unambiguous.
  const grounding: string[] = [];
  if (a.resolutions.some(res => res.issues.some(i => i.severity === "error" && i.area === "attribute"))) {
    const attrs = a.attributes.map(x => ({ name: x.name, label: x.label, values: x.values }));
    const rules = rule.rules.map(r => { const g = groundAttributeConditions(r.conditions, attrs); grounding.push(...g.notes); return { ...r, conditions: g.conditions }; });
    if (grounding.length) {
      rule = { ...rule, rules };
      const again = await analyzeAttributes(card, { productId: m.id, intents: intentsOf(rule.rules) });
      if (again.stage !== "analyzed") { out.problems.push(again.message); return out; }
      a = again;
    }
  }
  for (const res of a.resolutions) for (const i of res.issues) if (i.severity === "error") out.problems.push(`${m.name}: ${i.message}`);
  if (out.problems.length) return out;
  // Update the product's active card procedure (its records are replaced); any other attribute records would also apply, so they block.
  const procs = a.existing.procedures;
  const base = procs.find(x => x.status === "Active") ?? null;
  const others = a.existing.native.rows.filter(r => !base || r.ownerProcedureId !== base.id);
  if (others.length) out.problems.push(`${m.name} already has ${others.length} attribute adjustment record(s) ${others.some(r => r.ownerProcedureId) ? "from another Attribute Pricing procedure" : "not made by this app"}; they would also apply. Remove or update them in the Attribute Pricing card first.`);
  const rules = a.requested.map(({ action: _a, ...r }, i) => { void _a; return { ...r, sequence: (i + 1) * 10 }; });
  const name = base?.name ?? `${m.name} Attribute Pricing (${apiName})`.slice(0, 120);
  out.attribute = { productId: m.id, productName: m.name, rules, baseProcedureId: base?.id ?? null, baseLatestVersion: base?.latestVersion ?? null, name, replaces: base ? a.existing.native.rows.filter(r => r.ownerProcedureId === base.id).length : 0 };
  out.summary = rule.rules.map(describeAttributeRule).join("; ") + (grounding.length ? ` — ${[...new Set(grounding)].join(" ")}` : "");
  return out;
}

async function planNativeRows(ctx: AbpcContext, op: NativeRowsOp, scope: ResolvedScope | undefined, apiName: string): Promise<NativeRowPlan> {
  const title = op.name || NATIVE_TECHNIQUES[op.technique].label;
  const out: NativeRowPlan = { opId: op.id, technique: op.technique, title, products: [], bands: op.rows?.bands ?? [], bundle: null, attribute: null, summary: "", problems: [] };
  try {
    if (op.technique === "attribute") return await planAttributeRows(ctx, op, out, apiName);
    if (op.technique === "bundle") {
      const rule = op.rows!.bundle!;
      const m = await matchProduct(ctx, rule.bundleName);
      if (typeof m === "string") { out.problems.push(`Bundle: ${m}`); return out; }
      const { bundleSharedDetails } = await import("@/lib/pricing-rules/bundle-shared/server/bundleShared");
      const d = await bundleSharedDetails(ctx, m.id);
      if (!d.components.length) { out.problems.push(`${d.bundle.name} has no components, so it isn't a bundle.`); return out; }
      const adjustments: NonNullable<NativeRowPlan["bundle"]>["adjustments"] = [];
      for (const c of rule.components) {
        const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
        const hits = d.components.filter(x => same(x.name, c.productName) && (!c.parentName || same(x.parentName ?? d.bundle.name, c.parentName)));
        if (!hits.length) { out.problems.push(`"${c.productName}" isn't a component of ${d.bundle.name}${c.parentName ? ` (in ${c.parentName})` : ""}.`); continue; }
        if (hits.length > 1) { out.problems.push(`"${c.productName}" sits in more than one part of ${d.bundle.name} (${hits.map(h => h.parentName ?? d.bundle.name).join(", ")}); say which sub-bundle.`); continue; }
        const h = hits[0];
        if (h.includedInBundle === true) out.problems.push(`${h.name}'s price is included in the ${h.parentName ?? d.bundle.name} price, so a component adjustment can't change it. Price it separately first: click "Price components separately".`);
        adjustments.push({ productId: h.productId, productName: h.name, ...(h.parentProductId ? { parentProductId: h.parentProductId, parentName: h.parentName } : {}), kind: c.kind, value: c.value });
      }
      const adjustedKey = new Set(adjustments.map(a => `${(a.parentProductId ?? d.bundle.id).slice(0, 15)}|${a.productId.slice(0, 15)}`));
      const included = d.components.filter(x => x.includedInBundle === true).map(x => ({
        productId: x.productId, productName: x.name, ...(x.parentProductId ? { parentProductId: x.parentProductId, parentName: x.parentName } : {}),
        adjusted: adjustedKey.has(`${(x.parentProductId ?? d.bundle.id).slice(0, 15)}|${x.productId.slice(0, 15)}`),
      }));
      out.bundle = { id: d.bundle.id, name: d.bundle.name, adjustments, whole: op.rows!.bundle!.whole, replaces: d.existingRows.length, included };
      out.summary = [...adjustments.map(a => `${a.productName}${a.parentName ? ` (in ${a.parentName})` : ""}: ${describeRow(a)}`), ...(out.bundle.whole ? [`whole bundle: ${describeRow(out.bundle.whole)}`] : [])].join("; ");
      return out;
    }
    if (!scope) { out.problems.push("The products couldn't be resolved."); return out; }
    out.problems.push(...scope.problems);
    if (scope.problems.length) return out;
    if (!scope.products.length) { out.problems.push(`Name the products the ${op.technique} bands are for.`); return out; }
    if (scope.products.length > MAX_NATIVE_PRODUCTS) { out.problems.push(`${scope.products.length} products match; ${NATIVE_TECHNIQUES[op.technique].label.toLowerCase()} rows are written for up to ${MAX_NATIVE_PRODUCTS} products at a time. Narrow the products, or split the rule.`); return out; }
    const mod = op.technique === "tier" ? await import("@/lib/pricing-rules/tier-shared/server/tierShared") : null;
    const vol = op.technique === "volume" ? await import("@/lib/pricing-rules/volume-shared/server/volumeShared") : null;
    for (const p of scope.products) {
      const d = mod ? await mod.tierProductDetails(ctx, p.id) : await vol!.volumeProductDetails(ctx, p.id);
      const models = d.sellingModels.filter(m => !scope.sellingModelTypes.length || scope.sellingModelTypes.includes(m.type as never));
      const which = scope.sellingModelTypes.map(t => SM_LABEL[t] ?? t).join("/");
      if (!models.length) { out.problems.push(`${p.name} has no ${which ? `${which} ` : ""}selling model with a price in the standard price book.`); continue; }
      const ids = new Set(models.map(m => m.id));
      out.products.push({ id: p.id, name: p.name, sellingModels: models.map(m => ({ id: m.id, name: m.name, listPrice: m.listPrice })), replaces: d.existingTiers.filter(t => t.sellingModelId && ids.has(t.sellingModelId)).length });
    }
    out.summary = describeBands(out.bands);
  } catch (e) {
    out.problems.push(`The ${NATIVE_TECHNIQUES[op.technique].label.toLowerCase()} rows couldn't be checked: ${e instanceof Error ? e.message : String(e)}`);
  }
  return out;
}

/** What the reviewer must know about rows written into the org's shared schedules. */
function nativeRowNotes(plans: NativeRowPlan[]): string[] {
  const out: string[] = [];
  for (const pl of plans) {
    if (pl.problems.length) continue;
    const label = NATIVE_TECHNIQUES[pl.technique].label;
    if (pl.attribute) {
      out.push(`${pl.title}: written as ${pl.attribute.productName}'s attribute adjustment records (one per attribute combination), so ${pl.attribute.productName} also gets these prices with the default procedure or any procedure that keeps the attribute-based pricing step. They show in Salesforce on the product's attribute adjustments and in the Attribute Pricing card (${pl.attribute.name}).`);
      if (pl.attribute.replaces) out.push(`${pl.title}: ${pl.attribute.productName}'s ${pl.attribute.replaces} existing attribute adjustment record(s) from ${pl.attribute.name} are REPLACED.`);
      continue;
    }
    out.push(`${pl.title}: written as ${label.toLowerCase()} rows in the org's own schedule, so ${pl.technique === "bundle" ? pl.bundle?.name : pl.products.map(p => p.name).join(", ")} also get${pl.technique === "bundle" || pl.products.length !== 1 ? "" : "s"} these prices when a quote is priced by the default procedure (or any procedure that keeps the ${label.toLowerCase()} step), not only with this procedure.`);
    const last = [...pl.bands].sort((a, b) => b.from - a.from)[0];
    if (pl.technique === "volume" && last) out.push(`${pl.title}: the whole line gets the band its quantity falls in (e.g. quantity ${last.to ?? last.from + 4} → every unit at ${describeRow(last)}).`);
    if (pl.technique === "tier") out.push(`${pl.title}: each unit is priced by the band it falls in (slab): ${[...pl.bands].sort((a, b) => a.from - b.from).map(b => `units ${b.to === null ? `${b.from}+` : `${b.from}–${b.to}`} at ${describeRow(b)}`).join(", ")}.`);
    const sorted = [...pl.bands].sort((a, b) => a.from - b.from);
    if (sorted.length && sorted[0].from > 1) out.push(`${pl.title}: quantity 1–${sorted[0].from - 1} isn't in any band, so it stays at list price.`);
    sorted.forEach((b, i) => { const n = sorted[i + 1]; if (n && b.to !== null && n.from > b.to + 1) out.push(`${pl.title}: quantity ${b.to + 1}–${n.from - 1} isn't in any band, so it stays at list price.`); });
    if (sorted.length && sorted[sorted.length - 1].to !== null) out.push(`${pl.title}: quantity above ${sorted[sorted.length - 1].to} isn't in any band, so it stays at list price.`);
    const replaced = pl.products.filter(p => p.replaces);
    if (replaced.length) out.push(`${pl.title}: existing ${label.toLowerCase()} rows are REPLACED for ${replaced.map(p => `${p.name} (${p.replaces})`).join(", ")}.`);
    if (pl.bundle?.replaces) out.push(`${pl.title}: ${pl.bundle.name} already has ${pl.bundle.replaces} bundle adjustment row(s); rows for the same components are replaced.`);
  }
  return out;
}

export interface NativeRowStep { label: string; ok: boolean; detail: string | null }

/** Writes every planned native row set through the Tier / Volume / Bundle cards' own create (rows only, no extra procedure). Stops at the first failure. */
async function writeNativeRows(ctx: AbpcContext, plans: NativeRowPlan[], apiName: string): Promise<{ ok: boolean; steps: NativeRowStep[]; warnings: string[] }> {
  const steps: NativeRowStep[] = [];
  const warnings: string[] = [];
  const note = (r: { steps: { label: string; status: string; detail: string | null }[] }) => r.steps.filter(s => s.status !== "done").map(s => `${s.label}: ${s.detail ?? s.status}`).join(" ") || null;
  for (const pl of plans) {
    try {
      if (pl.technique === "attribute" && pl.attribute) {
        const at = pl.attribute;
        const card = await attributeCardCtx(ctx);
        const svc = await import("@/lib/pricing-rules/attribute-combination/server/service");
        const { publishNative } = await import("@/lib/pricing-rules/attribute-combination/server/nativePublish");
        const saved = await svc.save(card, { productId: at.productId, rules: at.rules, name: at.name, description: `From the Unified Pricing card (${apiName}): ${pl.summary}`, calculationMode: "sequential", ...(at.baseProcedureId ? { baseProcedureId: at.baseProcedureId, expectedLatestVersion: at.baseLatestVersion } : {}) });
        const act = await svc.activate(card, saved.procedure.id, { version: saved.procedure.latestVersion, replaceActive: true });
        if (!act.activated) { steps.push({ label: `Attribute records for ${at.productName}`, ok: false, detail: act.message ?? "Not activated." }); return { ok: false, steps, warnings }; }
        const pub = await publishNative(card, saved.procedure.id, { confirm: true });
        const dt = pub.publication.decisionTable;
        if (dt && !dt.refreshed && dt.message) warnings.push(`${at.productName}: ${dt.message}`);
        steps.push({ label: `Attribute records for ${at.productName}`, ok: true, detail: `${pub.publication.adjustmentIds.length} attribute adjustment record(s) written (${pub.publication.rowCount} combination(s))${at.replaces ? `, ${at.replaces} replaced` : ""}.` });
        continue;
      }
      if (pl.technique === "bundle" && pl.bundle) {
        const b = await import("@/lib/pricing-rules/bundle-shared/server/bundleShared");
        const body = { bundleId: pl.bundle.id, prompt: `From the Unified Pricing card (${apiName}): ${pl.summary}`, adjustments: pl.bundle.adjustments, bundleLevel: pl.bundle.whole };
        await b.saveBundle(ctx, body);
        const r = await b.createBundle(ctx, { ...body, confirm: true, rowsOnly: true });
        warnings.push(...r.warnings);
        steps.push({ label: `Bundle rows for ${pl.bundle.name}`, ok: r.ok, detail: r.ok ? `${r.created} row(s) written${r.replaced ? `, ${r.replaced} replaced` : ""}.` : r.error ?? note(r) });
        if (!r.ok) return { ok: false, steps, warnings };
        continue;
      }
      const tier = pl.technique === "tier" ? await import("@/lib/pricing-rules/tier-shared/server/tierShared") : null;
      const vol = pl.technique === "volume" ? await import("@/lib/pricing-rules/volume-shared/server/volumeShared") : null;
      for (const p of pl.products) {
        const body = { productId: p.id, prompt: `From the Unified Pricing card (${apiName}): ${pl.summary}`, sellingModelIds: p.sellingModels.map(m => m.id), tiers: pl.bands };
        if (tier) await tier.saveTierProduct(ctx, body); else await vol!.saveVolumeProduct(ctx, body);
        const r = tier ? await tier.createTierProduct(ctx, { ...body, confirm: true, rowsOnly: true }) : await vol!.createVolumeProduct(ctx, { ...body, confirm: true, rowsOnly: true });
        warnings.push(...r.warnings);
        steps.push({ label: `${pl.technique === "tier" ? "Tier" : "Volume"} rows for ${p.name}`, ok: r.ok, detail: r.ok ? `${r.created} row(s) written${r.replaced ? `, ${r.replaced} replaced` : ""}.` : r.error ?? note(r) });
        if (!r.ok) return { ok: false, steps, warnings };
      }
    } catch (e) {
      steps.push({ label: pl.title, ok: false, detail: e instanceof Error ? e.message : String(e) });
      return { ok: false, steps, warnings };
    }
  }
  return { ok: true, steps, warnings };
}

async function nameTaken(ctx: AbpcContext, apiName: string): Promise<boolean> {
  const es = await ctx.client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(apiName)}' LIMIT 1`);
  if (es.records.length) return true;
  const def = await ctx.client.toolingQuery<Row>(`SELECT Id FROM ExpressionSetDefinition WHERE DeveloperName = '${soqlEscape(apiName)}' LIMIT 1`).catch(() => ({ records: [] as Row[] }));
  return def.records.length > 0;
}

/**
 * Salesforce applies a bundle adjustment row only under the bundle the quote line starts from (its RootBundle). A rule for a
 * component "inside Kit" is written under Kit, so it is lost when Kit is sold inside another bundle. For every bundle that
 * contains such a sub-bundle (read from the org's own bundle structure, any depth), the same component adjustments are
 * also written under that outer bundle — unless the prompt gives the outer bundle its own rule for the same component (that
 * rule wins), or the outer bundle already has adjustment rows this prompt doesn't cover (those would be replaced, so a
 * note asks for an explicit rule instead).
 */
export async function inheritNestedBundleRows(ctx: AbpcContext, plans: NativeRowPlan[]): Promise<{ added: NativeRowPlan[]; notes: string[] }> {
  const notes: string[] = [];
  const id15 = (x: string) => x.slice(0, 15);
  const key = (productId: string, parentId: string) => `${id15(parentId)}|${id15(productId)}`;
  type Adj = NonNullable<NativeRowPlan["bundle"]>["adjustments"][number];
  const inner = plans.filter(p => p.technique === "bundle" && p.bundle && !p.problems.length && p.bundle.adjustments.length);
  if (!inner.length) return { added: [], notes };
  // Outer bundles of each bundle, following ProductRelatedComponent upwards (active parents only).
  const parentsOf = new Map<string, { id: string; name: string }[]>();
  const ancestors = async (startId: string) => {
    const found = new Map<string, string>();
    let level = [startId];
    for (let depth = 0; depth < 4 && level.length; depth++) {
      const missing = level.filter(x => !parentsOf.has(id15(x)));
      if (missing.length) {
        const rows = (await ctx.client.query<{ ParentProductId: string; ParentProduct?: { Name?: string } | null; ChildProductId: string }>(
          `SELECT ParentProductId, ParentProduct.Name, ChildProductId FROM ProductRelatedComponent WHERE ChildProductId IN (${missing.map(x => `'${soqlEscape(x)}'`).join(",")}) AND ParentProduct.IsActive = true`,
        )).records;
        for (const m of missing) parentsOf.set(id15(m), rows.filter(r => id15(r.ChildProductId) === id15(m)).map(r => ({ id: r.ParentProductId, name: r.ParentProduct?.Name ?? r.ParentProductId })));
      }
      const next: string[] = [];
      for (const x of level) for (const p of parentsOf.get(id15(x)) ?? []) if (id15(p.id) !== id15(startId) && !found.has(id15(p.id))) { found.set(id15(p.id), p.name); next.push(p.id); }
      level = next;
    }
    return [...found.entries()].map(([id, name]) => ({ id, name }));
  };
  const derived = new Map<string, { id: string; name: string; adjustments: Adj[]; from: Set<string> }>();
  for (const pl of inner) {
    const b = pl.bundle!;
    const inherited: Adj[] = b.adjustments.map(a => ({ ...a, parentProductId: a.parentProductId ?? b.id, parentName: a.parentName ?? b.name }));
    for (const outer of await ancestors(b.id)) {
      const explicit = plans.find(p => p.technique === "bundle" && p.bundle && id15(p.bundle.id) === outer.id);
      if (explicit?.bundle) {
        if (explicit.problems.length) continue;
        const have = new Set(explicit.bundle.adjustments.map(a => key(a.productId, a.parentProductId ?? explicit.bundle!.id)));
        const add = inherited.filter(a => !have.has(key(a.productId, a.parentProductId!)));
        if (!add.length) continue;
        explicit.bundle.adjustments.push(...add);
        explicit.summary = [explicit.summary, ...add.map(a => `${a.productName} (in ${a.parentName}): ${describeRow(a)}`)].filter(Boolean).join("; ");
        notes.push(`${b.name} sits inside ${explicit.bundle.name}, so its rule${add.length === 1 ? "" : "s"} (${add.map(a => a.productName).join(", ")}) ${add.length === 1 ? "is" : "are"} also written under ${explicit.bundle.name}: Salesforce applies bundle rows only under the bundle the quote line starts from.`);
        continue;
      }
      const d = derived.get(outer.id) ?? { id: outer.id, name: outer.name, adjustments: [], from: new Set<string>() };
      const have = new Set(d.adjustments.map(a => key(a.productId, a.parentProductId!)));
      d.adjustments.push(...inherited.filter(a => !have.has(key(a.productId, a.parentProductId!))));
      d.from.add(b.name);
      derived.set(outer.id, d);
    }
  }
  const added: NativeRowPlan[] = [];
  if (!derived.size) return { added, notes };
  const { bundleSharedDetails } = await import("@/lib/pricing-rules/bundle-shared/server/bundleShared");
  for (const d of derived.values()) {
    const from = [...d.from].join(", ");
    const details = await bundleSharedDetails(ctx, d.id);
    const ownKeys = new Set(d.adjustments.map(a => key(a.productId, a.parentProductId!)));
    const foreign = details.existingRows.filter(r => !ownKeys.has(key(r.productId, r.parentProductId ?? d.id)));
    if (foreign.length) {
      notes.push(`${from} also sits inside ${d.name}, which already has ${foreign.length} other bundle adjustment row(s). The ${from} rule${d.adjustments.length === 1 ? "" : "s"} won't apply when ${from} is sold inside ${d.name} unless you add ${d.name} to this requirement with the same rule.`);
      continue;
    }
    const problems: string[] = [];
    const adjustments = d.adjustments.filter(a => {
      const c = details.components.find(x => id15(x.productId) === id15(a.productId) && id15(x.parentProductId ?? d.id) === id15(a.parentProductId!));
      if (!c) return false;
      if (c.includedInBundle === true) problems.push(`${c.name}'s price is included in the ${c.parentName ?? d.name} price inside ${d.name}, so the adjustment can't change it there.`);
      return true;
    });
    if (!adjustments.length) continue;
    added.push({
      opId: `inherited-${d.id}`, technique: "bundle", title: `${from} rules inside ${d.name}`, products: [], bands: [],
      bundle: { id: d.id, name: d.name, adjustments, whole: null, replaces: details.existingRows.length }, attribute: null,
      summary: adjustments.map(a => `${a.productName} (in ${a.parentName}): ${describeRow(a)}`).join("; "), problems,
    });
    notes.push(`${from} sits inside ${d.name}, so ${from}'s component rule${adjustments.length === 1 ? " is" : "s are"} also written under ${d.name}: Salesforce applies bundle rows only under the bundle the quote line starts from.`);
  }
  return { added, notes };
}

async function plan(ctx: AbpcContext, requirement: Requirement, startDate: string, known?: Awaited<ReturnType<typeof discoverDefault>>) {
  const def = known ?? await discoverDefault(ctx.client);
  const fields: { list: DescribeField[] | null } = { list: null };
  const describe = async () => (fields.list ??= (await ctx.client.describeObject("Product2")).fields);
  const scopes: Record<string, ResolvedScope> = {};
  for (const op of requirement.operations) if (op.type === "custom") scopes[op.id] = await resolveScope(ctx, op, describe);
  // Native band operations: their products are resolved like a custom scope; the scopes passed to the build stay custom-only.
  const nativeScopes: Record<string, ResolvedScope> = {};
  for (const op of requirement.operations) if (hasRows(op) && op.rows?.scope) nativeScopes[op.id] = await resolveScope(ctx, { scope: op.rows.scope }, describe);
  const nativeRows: NativeRowPlan[] = [];
  const apiName = unifiedApiName(requirement.procedureName || "Unified Pricing Procedure");
  for (const op of requirement.operations) if (hasRows(op)) nativeRows.push(await planNativeRows(ctx, op, nativeScopes[op.id], apiName));
  const nested = await inheritNestedBundleRows(ctx, nativeRows);
  nativeRows.push(...nested.added);
  const built = buildUnifiedProcedure({ defaultXml: def.xml, requirement, scopes, apiName, label: requirement.procedureName, description: requirement.summary || requirement.procedureName, startDate });
  const wanted = [...new Set(requirement.operations.filter(o => o.type === "native").map(o => (o as Extract<Operation, { type: "native" }>).technique))];
  const ready = (await readiness(ctx, def.xml, wanted)).map(r => nativeRows.some(n => n.technique === r.technique && !n.problems.length) && r.inDefault
    ? { ...r, note: `${r.rows ? `${r.rows} row${r.rows === 1 ? "" : "s"} already in its schedule. ` : ""}This procedure's own ${r.technique} rows are written on Create (see "Pricing rows written on Create").` } : r);
  return { def, scopes, nativeScopes, nativeRows, apiName, built, ready, nestedNotes: nested.notes };
}

const startNow = () => new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, ".000Z");

function toAnalysis(requirement: Requirement, problems: string[], p: Awaited<ReturnType<typeof plan>>, taken: boolean): Analysis {
  const { xml: _xml, ...build } = p.built;
  void _xml;
  const rowProblems = p.nativeRows.flatMap(r => r.problems.map(x => `${r.title}: ${x}`));
  const all = [...problems, ...rowProblems, ...build.errors, ...(taken ? [`A pricing procedure called ${p.apiName} already exists in Salesforce. Choose another name.`] : [])];
  const extra = [...overwriteWarnings(requirement.operations, { ...p.nativeScopes, ...p.scopes }), ...p.nestedNotes, ...nativeRowNotes(p.nativeRows)].filter(n => !requirement.notes.includes(n));
  const withNotes = extra.length ? { ...requirement, notes: [...requirement.notes, ...extra] } : requirement;
  return {
    requirement: withNotes, problems: all, apiName: p.apiName, nameTaken: taken,
    defaultProcedure: { apiName: p.def.apiName, label: p.def.label, versionNumber: p.def.activeVersion.number, contextDefinition: p.def.contextDefinition },
    scopes: p.scopes, readiness: p.ready, nativeRows: p.nativeRows, build,
    canCreate: all.length === 0 && requirement.questions.length === 0,
  };
}

/** POST { prompt, answers? } → AI reads the requirement; or { requirement } → re-check an edited requirement. Read only. */
export async function analyze(ctx: AbpcContext, body: Record<string, unknown>): Promise<Analysis & { source: "ai" | "edited" }> {
  let raw: unknown;
  let source: "ai" | "edited";
  if (body.requirement && typeof body.requirement === "object") { raw = body.requirement; source = "edited"; }
  else {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) throw new AbpcInputError("Describe the pricing requirement.");
    if (prompt.length > 8000) throw new AbpcInputError("The requirement is too long (up to 8,000 characters).");
    if (!ctx.aiKey) throw new AbpcInputError("This card needs the app's AI key. Add it on the Setup page, then try again.", 503);
    const answers = (Array.isArray(body.answers) ? body.answers : []).map(a => (a && typeof a === "object" ? a : {}) as Record<string, unknown>).map(a => ({ question: String(a.question ?? "").slice(0, 300), answer: String(a.answer ?? "").slice(0, 1000) }));
    try { raw = await askAi(ctx.aiKey, prompt, answers); } catch (e) { throw new AbpcInputError(`The AI couldn't read the requirement: ${e instanceof Error ? e.message : "unknown error"}`, 502); }
    source = "ai";
  }
  const read = readRequirement(raw);
  const def = await discoverDefault(ctx.client);
  // An AI reading keeps the rep's manual discount (the AI sometimes drops it); an edited plan is taken as reviewed.
  const requirement = source === "ai" ? withRepDiscounts(read.requirement, defaultTechniques(def.xml).manualDiscount.length > 0) : read.requirement;
  const p = await plan(ctx, requirement, startNow(), def);
  return { ...toAnalysis(requirement, read.problems, p, await nameTaken(ctx, p.apiName)), source };
}

export interface CreateResult {
  analysis: Analysis;
  validated: boolean;
  deployed: boolean;
  verified: boolean;
  active: boolean;
  apiName: string;
  versionId: string | null;
  url: string | null;
  /** Tier/volume/bundle rows written into the org's schedules (in order; stops at the first failure). */
  rowSteps: NativeRowStep[];
  errors: string[];
  warnings: string[];
}

/** POST { confirm: true, requirement, prompt? }: creates the ONE procedure in Salesforce. Runs only when the user clicks Create.
 *  Records the trace (prompt → requirement → products → rows → procedure → plan/recipe references) whatever the outcome. */
export async function create(ctx: AbpcContext, body: Record<string, unknown>): Promise<CreateResult> {
  const result = await createProcedure(ctx, body);
  const references = await pricingReferences(ctx.client).catch(() => null);
  await traceProcedure(ctx.orgId, result.apiName, {
    createdAt: new Date().toISOString(), createdBy: ctx.userId,
    prompt: typeof body.prompt === "string" ? body.prompt : null,
    requirement: { summary: result.analysis.requirement.summary, operations: result.analysis.requirement.operations, notes: result.analysis.requirement.notes },
    products: [...new Set([
      ...Object.values(result.analysis.scopes).flatMap(s => s.products.map(p => p.name)),
      ...result.analysis.nativeRows.flatMap(n => [...n.products.map(p => p.name), ...(n.bundle ? [n.bundle.name, ...n.bundle.adjustments.map(x => x.productName)] : []), ...(n.attribute ? [n.attribute.productName] : [])]),
    ])],
    procedure: { versionId: result.versionId, url: result.url, validated: result.validated, deployed: result.deployed, verified: result.verified, active: result.active },
    steps: [...result.rowSteps, ...result.errors.map(e => ({ label: "Error", ok: false, detail: e }))],
    references,
  });
  return result;
}

/** Which procedure the org's active recipe defaults to, and what each active quote plan option routes to (read from the org). */
async function pricingReferences(client: AbpcContext["client"]): Promise<{ recipeDefault: string | null; planRoutes: string[] }> {
  const [recipe] = (await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1")).records;
  const defId = typeof recipe?.DefaultPricingProcedureId === "string" ? recipe.DefaultPricingProcedureId : null;
  const [es] = defId ? (await client.query<Row>(`SELECT ApiName FROM ExpressionSet WHERE ExpressionSetDefinitionId = '${soqlEscape(defId)}' LIMIT 1`)).records : [];
  const opts = (await client.query<Row>("SELECT ExpressionSetApiName, ProcedurePlanSection.ProcedurePlanVersion.ProcedurePlanDefinition.DeveloperName FROM ProcedurePlanOption WHERE ProcedurePlanSection.ProcedurePlanVersion.IsActive = true").catch(() => ({ records: [] as Row[] }))).records;
  return {
    recipeDefault: typeof es?.ApiName === "string" ? es.ApiName : null,
    planRoutes: opts.map(o => `${String((((o.ProcedurePlanSection as Row | undefined)?.ProcedurePlanVersion as Row | undefined)?.ProcedurePlanDefinition as Row | undefined)?.DeveloperName ?? "plan")} → ${String(o.ExpressionSetApiName ?? "?")}`),
  };
}

async function createProcedure(ctx: AbpcContext, body: Record<string, unknown>): Promise<CreateResult> {
  if (body.confirm !== true) throw new AbpcInputError("Review the preview and confirm before creating anything in Salesforce.");
  const { requirement, problems } = readRequirement(body.requirement);
  if (requirement.questions.length) throw new AbpcInputError("Answer the open questions (or remove them) before creating the procedure.");
  const p = await plan(ctx, requirement, startNow());
  const analysis = toAnalysis(requirement, problems, p, await nameTaken(ctx, p.apiName));
  const result: CreateResult = { analysis, validated: false, deployed: false, verified: false, active: false, apiName: p.apiName, versionId: null, url: null, rowSteps: [], errors: [], warnings: [...p.built.warnings] };
  if (!analysis.canCreate) return { ...result, errors: analysis.problems };

  const client = ctx.client;
  const zip = new JSZip();
  zip.file("package.xml", packageXml({ ExpressionSetDefinition: [p.apiName] }, await latestApiVersion(client)));
  zip.file(`expressionSetDefinition/${p.apiName}.expressionSetDefinition-meta.xml`, p.built.xml);
  const pkg = await zip.generateAsync({ type: "base64" });
  const failures = (st: Awaited<ReturnType<typeof pollDeployStatus>>) => (st.componentFailures.length ? st.componentFailures.map(f => f.problem) : [st.errorMessage || st.status]).filter(Boolean) as string[];

  const check = await metadataDeploy(client, pkg, { checkOnly: true });
  const checked = check.id ? await pollDeployStatus(client, check.id, { timeoutMs: 600_000 }) : null;
  if (!checked?.success) return { ...result, errors: checked ? failures(checked).map(f => `Salesforce validation: ${f}`) : ["Salesforce didn't accept the validation request."] };
  result.validated = true;

  // The procedure passed Salesforce's check: write the tier/volume/bundle rows it reads, then deploy it. A failure here
  // stops before the procedure exists (rows already written for earlier products stay; the steps say which).
  if (p.nativeRows.length) {
    const w = await writeNativeRows(ctx, p.nativeRows, p.apiName);
    result.rowSteps = w.steps;
    result.warnings.push(...w.warnings);
    if (!w.ok) return { ...result, errors: ["The pricing rows couldn't all be written, so the procedure was NOT created:", ...w.steps.filter(s => !s.ok).map(s => `${s.label}: ${s.detail ?? "failed"}`)] };
  }

  const started = await metadataDeploy(client, pkg);
  if (!started.id) return { ...result, errors: ["Salesforce didn't accept the deployment request."] };
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 600_000 });
  if (!status.success) return { ...result, errors: failures(status).map(f => `Salesforce deployment: ${f}`) };
  result.deployed = true;

  const [es] = (await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(p.apiName)}' LIMIT 1`)).records;
  const [ver] = es ? (await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(es.Id))}' AND VersionNumber = 1 LIMIT 1`)).records : [];
  result.versionId = ver?.Id ? String(ver.Id) : null;
  if (es) result.url = buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", String(es.Id));
  if (!es || !result.versionId) return { ...result, errors: [`${p.apiName} wasn't found after the deployment.`] };

  const saved = await versionXml(client, p.apiName, 1);
  const verification = saved ? verifyUnified(p.def.xml, saved, p.built) : { ok: false, problems: ["The deployed procedure couldn't be retrieved for checking."] };
  if (!verification.ok) return { ...result, errors: [`Created but NOT activated — it didn't pass the checks:`, ...verification.problems] };
  result.verified = true;

  const warnings: string[] = [];
  result.active = ver?.IsActive === true || (await activateExpressionSetVersion(client, result.versionId, [], warnings, String(es.Id))).status === "Active";
  result.warnings.push(...warnings);
  if (!result.active) result.errors.push("The procedure was created and checked but Salesforce didn't activate it. Activate it in Salesforce.", ...warnings);
  return result;
}

/** The techniques this card can generate (for the screen). */
export const TECHNIQUES = NATIVE_KEYS.map(k => ({ key: k, label: NATIVE_TECHNIQUES[k].label }));

export interface UnifiedTestLine { quoteLineId: string; productName: string; quantity: number | null; listPrice: number | null; discountPercent: number | null; netUnitPrice: number | null; netTotalPrice: number | null }
export interface UnifiedTestResult { success: boolean; error: string | null; note: string; currency: string | null; apiName: string; lines: UnifiedTestLine[] }

/**
 * POST { quoteId, apiName }: prices the quote in memory with a procedure made by this card (active version with the
 * unified marker). Nothing on the quote is saved and the quote's own pricing procedure is unchanged.
 */
export async function testOnQuote(ctx: AbpcContext, body: Record<string, unknown>): Promise<UnifiedTestResult> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const apiName = typeof body.apiName === "string" ? body.apiName.trim() : "";
  if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(apiName)) throw new AbpcInputError("Choose a procedure created from this card.", 422);
  const versions = (await ctx.client.query<Row>(`SELECT Id, IsActive, Description FROM ExpressionSetVersion WHERE ExpressionSet.ApiName = '${soqlEscape(apiName)}'`)).records;
  if (!versions.length || !versions.some(v => String(v.Description ?? "").startsWith(UNIFIED_MARKER))) throw new AbpcInputError(`${apiName} wasn't created from this card.`, 422);
  if (!versions.some(v => v.IsActive === true)) throw new AbpcInputError(`${apiName} has no active version in Salesforce.`, 422);
  const r = await priceQuoteWithProcedure(ctx.client, { quoteId, procedureApiName: apiName });
  const rows = (await ctx.client.query<Row>(`SELECT Id, Quantity, Discount FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`)).records;
  const byId = new Map(rows.map(x => [String(x.Id), x]));
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const lines = r.lines.map(l => {
    const q = byId.get(l.quoteLineId);
    return { quoteLineId: l.quoteLineId, productName: l.productName, quantity: num(q?.Quantity), listPrice: l.listPrice, discountPercent: num(q?.Discount), netUnitPrice: l.netUnitPrice, netTotalPrice: l.netTotalPrice };
  });
  const currency = await resolveQuoteCurrency(ctx.client, quoteId).catch(() => null);
  return { success: r.success, error: r.error ?? null, note: r.note, currency, apiName, lines };
}

/* ── Use on a real quote (saved prices) ── */

export interface UnifiedSavedLine { quoteLineId: string; productName: string | null; quantity: number | null; listPrice: number | null; discountPercent: number | null; netUnitPrice: number | null; netTotalPrice: number | null; adjustments: { type: string | null; source: string | null; value: number | null; amount: number | null }[] }
export interface UnifiedSavedResult { quoteId: string; quoteNumber: string | null; procedure: string | null; currency: string | null; saved: { ok: boolean; message: string; calculationStatus: string | null; lastPricedDate: string | null }; grandTotal: number | null; lines: UnifiedSavedLine[]; steps: string[] }

/** The org's default pricing procedure's API name (active pricing recipe), without retrieving its metadata. */
async function defaultProcedureName(ctx: AbpcContext): Promise<string> {
  const [recipe] = (await ctx.client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1")).records;
  const id = typeof recipe?.DefaultPricingProcedureId === "string" ? recipe.DefaultPricingProcedureId : "";
  if (!id) throw new Error("This org has no active pricing recipe with a default pricing procedure.");
  const name = (await ctx.client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(id)}'`)).records[0]?.DeveloperName;
  if (typeof name !== "string" || !name) throw new Error("The default pricing procedure couldn't be read.");
  return name;
}

async function requireUnified(ctx: AbpcContext, apiName: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(apiName)) throw new AbpcInputError("Choose a procedure created from this card.", 422);
  const versions = (await ctx.client.query<Row>(`SELECT Id, IsActive, Description FROM ExpressionSetVersion WHERE ExpressionSet.ApiName = '${soqlEscape(apiName)}'`)).records;
  if (!versions.length || !versions.some(v => String(v.Description ?? "").startsWith(UNIFIED_MARKER))) throw new AbpcInputError(`${apiName} wasn't created from this card.`, 422);
  if (!versions.some(v => v.IsActive === true)) throw new AbpcInputError(`${apiName} has no active version in Salesforce.`, 422);
}

async function readSavedLines(ctx: AbpcContext, quoteId: string, saved: UnifiedSavedResult["saved"], steps: string[]): Promise<UnifiedSavedResult> {
  const { SELECTOR } = await import("@/lib/pricing-rules/formula-pricing/selector");
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  const [q] = (await ctx.client.query<Row>(`SELECT QuoteNumber, GrandTotal, ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records;
  const rows = (await ctx.client.query<Row>(`SELECT Id, Product2.Name, Quantity, ListPrice, Discount, NetUnitPrice, NetTotalPrice FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}' ORDER BY LineNumber`)).records;
  const adj = rows.length ? (await ctx.client.query<Row>(`SELECT QuoteLineItemId, AdjustmentType, AdjustmentSource, AdjustmentValue, TotalAmount FROM QuoteLinePriceAdjustment WHERE QuoteLineItem.QuoteId = '${soqlEscape(quoteId)}'`).catch(() => ({ records: [] as Row[] }))).records : [];
  return {
    quoteId, quoteNumber: s(q?.QuoteNumber), procedure: s(q?.[SELECTOR.fieldApiName]), currency: await resolveQuoteCurrency(ctx.client, quoteId).catch(() => null), saved, grandTotal: n(q?.GrandTotal), steps,
    lines: rows.map(l => ({
      quoteLineId: String(l.Id), productName: s((l.Product2 as Row | undefined)?.Name), quantity: n(l.Quantity), listPrice: n(l.ListPrice), discountPercent: n(l.Discount), netUnitPrice: n(l.NetUnitPrice), netTotalPrice: n(l.NetTotalPrice),
      adjustments: adj.filter(a => a.QuoteLineItemId === l.Id).map(a => ({ type: s(a.AdjustmentType), source: s(a.AdjustmentSource), value: n(a.AdjustmentValue), amount: n(a.TotalAmount) })),
    })),
  };
}

/**
 * Prices a real quote with a unified procedure and SAVES the prices. Uses the org's existing quote routing (the Quote
 * Pricing Procedure field + the OmniCloud quote pricing plan): this procedure is added as one more plan option (the
 * options already there are kept), the quote's field is set to it, and Salesforce prices and saves the quote. Other
 * quotes keep their pricing. Org-wide settings are never changed here: when routing isn't possible it says why.
 */
export async function saveOnQuote(ctx: AbpcContext, body: Record<string, unknown>): Promise<UnifiedSavedResult> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const apiName = typeof body.apiName === "string" ? body.apiName.trim() : "";
  await requireUnified(ctx, apiName);
  const [{ planState, applyPlan, orgPricingSettings, priceAndSaveQuote }, { selectorState }, { SELECTOR }] = await Promise.all([
    import("@/lib/pricing-rules/formula-pricing/server/quoteRouting"), import("@/lib/pricing-rules/formula-pricing/server/selectorSetup"), import("@/lib/pricing-rules/formula-pricing/selector"),
  ]);
  const steps: string[] = [];
  // One at a time: several Metadata API retrieves at once can fail in Salesforce.
  let settings = await orgPricingSettings(ctx.client);
  // A slow/failed settings retrieve reads as null — retry once, and never report "off" for a value we couldn't read.
  if (settings.orchestration === null && settings.excludeDefault === null) settings = await orgPricingSettings(ctx.client);
  const unread = settings.orchestration === null && settings.excludeDefault === null;
  const sel = await selectorState(ctx.client);
  const plan = await planState(ctx.client);
  const def = { apiName: await defaultProcedureName(ctx) };
  const blockers = unread ? ["Salesforce didn't return the Revenue Settings in time, so the pricing settings couldn't be checked. Try again in a minute."] : [
    ...(settings.orchestration !== true ? ["Procedure Plan Orchestration for Pricing is off (Setup → Revenue Settings)."] : []),
    ...(settings.excludeDefault !== true ? ["\"Exclude Default and Sales Transaction Type Pricing Procedures\" is off, so Salesforce would re-price the quote with the default procedure."] : []),
    ...(!sel.ready ? ["The Quote Pricing Procedure field isn't set up. Set it up once from the Formula Based Pricing card (Use on quotes)."] : []),
  ];
  if (blockers.length) throw new AbpcInputError(`This quote can't be priced with ${apiName} yet: ${blockers.join(" ")}`, 409);
  let routed = plan.options.map(o => o.procedure).filter((p): p is string => !!p && p !== def.apiName);
  // The quote's previous unified procedure leaves the plan when no other quote uses it (the plan only keeps what's in use).
  const [cur] = (await ctx.client.query<Row>(`SELECT ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records;
  const prev = typeof cur?.[SELECTOR.fieldApiName] === "string" ? String(cur[SELECTOR.fieldApiName]) : null;
  if (prev && prev !== apiName && routed.includes(prev)) {
    const prevUnified = (await ctx.client.query<Row>(`SELECT Id FROM ExpressionSetVersion WHERE ExpressionSet.ApiName = '${soqlEscape(prev)}' AND Description LIKE '${soqlEscape(UNIFIED_MARKER)}%' LIMIT 1`)).records.length > 0;
    const others = (await ctx.client.query<Row>(`SELECT Id FROM Quote WHERE ${SELECTOR.fieldApiName} = '${soqlEscape(prev)}' AND Id != '${soqlEscape(quoteId)}' LIMIT 1`)).records.length > 0;
    const keep = prevUnified && !others ? await orgDependsOn(ctx, prev) : null;
    if (keep) steps.push(`${prev} stays in the quote pricing plan: it is ${keep}.`);
    else if (prevUnified && !others) { routed = routed.filter(p => p !== prev); steps.push(`${prev} leaves the quote pricing plan (no other quote uses it).`); }
  }
  if (!plan.version?.active || !routed.includes(apiName) || routed.length !== plan.options.length - 1) {
    const r = await applyPlan(ctx, routed.includes(apiName) ? routed : [...routed, apiName]);
    steps.push(...r.steps);
    if (r.problems.length) throw new Error(`The quote pricing plan couldn't route ${apiName}: ${r.problems.join(" ")}`);
  } else steps.push(`The quote pricing plan already routes ${apiName}.`);
  await ctx.client.updateRecord("Quote", quoteId, { [SELECTOR.fieldApiName]: apiName });
  steps.push(`Set the quote's Pricing Procedure to ${apiName}.`);
  const priced = await priceAndSaveQuote(ctx, quoteId);
  steps.push(priced.saved.ok ? "Salesforce priced and saved the quote." : `Salesforce didn't save the prices: ${priced.saved.message}`);
  if (!priced.saved.ok && priced.diagnosis && priced.diagnosis.category !== "execution") steps.push(...priced.diagnosis.problems.map(p => `${priced.diagnosis!.confirmed ? "Cause" : "Likely cause"}: ${p}`));
  if (priced.reconciliation) steps.push(priced.reconciliation.mismatches.length
    ? `Check: ${priced.reconciliation.mismatches.length} saved value(s) differ from the procedure: ${priced.reconciliation.mismatches.map(m => `${m.scope} ${m.field} saved ${m.saved}, expected ${m.expected}`).join("; ")}`
    : `Check: all ${priced.reconciliation.checked} saved values match the procedure (${priced.reconciliation.notChecked.length} not checked).`);
  return readSavedLines(ctx, quoteId, priced.saved, steps);
}

/** Why the org depends on a procedure (recipe default, or another plan's default route) — then it is never taken out of a plan. */
async function orgDependsOn(ctx: AbpcContext, apiName: string): Promise<string | null> {
  const [{ procedureDependencies }, { pricingSetupApi }] = await Promise.all([import("@/lib/pricing/server/defaultProcedureGuard"), import("@/lib/pricing/server/pricingDiagnosis")]);
  const deps = await procedureDependencies(pricingSetupApi(ctx.client)).catch(() => null);
  if (!deps) return null;
  const why = [...(deps.recipeDefault === apiName ? ["the active pricing recipe's default procedure"] : []), ...deps.planDefaults.filter(d => d.procedure === apiName).map(d => `the default route of procedure plan ${d.plan}`)];
  return why.length ? why.join(" and ") : null;
}

/** Puts a quote back on the org's default pricing and saves it; removes the procedure from the plan when no quote uses it any more. */
export async function restoreQuoteDefault(ctx: AbpcContext, body: Record<string, unknown>): Promise<UnifiedSavedResult> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const [{ planState, applyPlan, priceAndSaveQuote }, { SELECTOR }] = await Promise.all([import("@/lib/pricing-rules/formula-pricing/server/quoteRouting"), import("@/lib/pricing-rules/formula-pricing/selector")]);
  const steps: string[] = [];
  const [q] = (await ctx.client.query<Row>(`SELECT ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records;
  const was = typeof q?.[SELECTOR.fieldApiName] === "string" ? String(q[SELECTOR.fieldApiName]) : null;
  await ctx.client.updateRecord("Quote", quoteId, { [SELECTOR.fieldApiName]: null });
  steps.push("Set the quote back to the org's default pricing.");
  if (was) {
    const unified = (await ctx.client.query<Row>(`SELECT Id FROM ExpressionSetVersion WHERE ExpressionSet.ApiName = '${soqlEscape(was)}' AND Description LIKE '${soqlEscape(UNIFIED_MARKER)}%' LIMIT 1`)).records.length > 0;
    const others = (await ctx.client.query<Row>(`SELECT Id FROM Quote WHERE ${SELECTOR.fieldApiName} = '${soqlEscape(was)}' LIMIT 1`)).records.length;
    if (unified && !others) {
      const plan = await planState(ctx.client);
      const def = { apiName: await defaultProcedureName(ctx) };
      const routed = plan.options.map(o => o.procedure).filter((p): p is string => !!p && p !== def.apiName);
      const keep = routed.includes(was) ? await orgDependsOn(ctx, was) : null;
      if (keep) steps.push(`${was} stays in the quote pricing plan: it is ${keep}.`);
      else if (routed.includes(was)) {
        const r = await applyPlan(ctx, routed.filter(p => p !== was));
        steps.push(...r.steps, `Removed ${was} from the quote pricing plan (no quote uses it now).`);
      }
    }
  }
  const priced = await priceAndSaveQuote(ctx, quoteId);
  steps.push(priced.saved.ok ? "Salesforce priced and saved the quote with the default pricing." : `Salesforce didn't save the prices: ${priced.saved.message}`);
  return readSavedLines(ctx, quoteId, priced.saved, steps);
}

/** The procedures created from this card in the connected org (newest first), with whether each has an active version. */
export async function listUnified(ctx: AbpcContext): Promise<{ procedures: { apiName: string; label: string; active: boolean }[] }> {
  const rows = (await ctx.client.query<Row>(`SELECT ExpressionSet.ApiName, ExpressionSet.Name, IsActive, CreatedDate FROM ExpressionSetVersion WHERE Description LIKE '${soqlEscape(UNIFIED_MARKER)}%' ORDER BY CreatedDate DESC LIMIT 200`)).records;
  const by = new Map<string, { apiName: string; label: string; active: boolean }>();
  for (const r of rows) {
    const es = (r.ExpressionSet ?? {}) as Row;
    const apiName = String(es.ApiName ?? "");
    if (!apiName) continue;
    const cur = by.get(apiName) ?? { apiName, label: String(es.Name ?? apiName), active: false };
    cur.active = cur.active || r.IsActive === true;
    by.set(apiName, cur);
  }
  return { procedures: [...by.values()] };
}
