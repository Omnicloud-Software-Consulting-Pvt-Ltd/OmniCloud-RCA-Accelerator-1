/**
 * Publishes a procedure version to Salesforce as native attribute-based adjustment records (plan: ../native.ts), so
 * Salesforce's pricing engine applies the adjustment itself and lists it in the quote line's Calculation Details.
 *
 * Writes, all scoped to the procedure's product and recorded on the procedure so they can be replaced or removed exactly:
 *  1. the product's ProductAttributeDefinition.IsPriceImpacting flags (only the ones the plan lists; previous values kept);
 *  2. AttributeBasedAdjRule + AttributeAdjustmentCondition (one per price-impacting attribute) + AttributeBasedAdjustment
 *     per combination and selling model, on the org's attribute PriceAdjustmentSchedule (the one the default pricing
 *     procedure's "Attribute Discount Entries" step reads; it is used as-is, never created or activated here);
 *  3. a refresh of the attribute adjustment decision table.
 * Never touches adjustments it didn't create: if the product already has other attribute adjustments, publishing is
 * blocked (they belong to the existing Attribute-Based Pricing module or to an admin).
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceObjectHomeUrl, buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { discoverComboAttributes } from "./attributes";
import { conditionValueFields } from "../checkbox";
// Reused, not modified: the Attribute-Based Pricing module's live-proven per-product override of a classification attribute.
import { createProductAttributeDefinitionOverride, resolveProductAttributeDefinitionOverrideFields } from "@/lib/pricing-rules/attribute-based/create/nativeRecords";
import { planNativePublish, type NativeAttributeInput, type NativePlan } from "../native";
import type { AttributeComboProcedure, NativePublication, ProcedureVersion } from "../types";
import { AbpcInputError, type AbpcContext } from "./context";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const inList = (ids: string[]) => ids.map(i => `'${soqlEscape(i)}'`).join(",");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface NativeSchedule { id: string; name: string; isActive: boolean }
export interface SalesforceLink { label: string; name: string; url: string; note: string }

/**
 * Links to the Salesforce records involved. This module never creates a pricing procedure: quotes are priced by the
 * org's DEFAULT pricing procedure (the active PricingRecipe's DefaultPricingProcedureId), whose attribute step reads the
 * published adjustments.
 */
/**
 * EffectiveFrom for new adjustment rows: the start of the PREVIOUS UTC day (the bundle writer's rule). Salesforce prices an order
 * as of Order.EffectiveDate — a date, i.e. midnight — so a row starting at the time it was created (e.g. 08:50 today) isn't
 * effective yet for an order dated today and its adjustment is silently skipped on the order (quotes price as of "now", so the
 * quote looked right). A day back covers every org time zone.
 */
export function adjustmentEffectiveFrom(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString();
}

async function salesforceLinks(client: SalesforceClient, proc: AttributeComboProcedure, schedule: NativeSchedule | null): Promise<SalesforceLink[]> {
  const links: SalesforceLink[] = [];
  const own = proc.salesforceProcedure;
  if (own?.expressionSetId) links.push({ label: "This procedure's pricing procedure", name: `${own.label} (v${own.versionNumber}${own.active ? ", active" : ""})`, url: buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", own.expressionSetId), note: `Created by this app with ${own.steps.length} steps: ${own.steps.map(x => x.label).join(" → ")}.` });
  const [recipe] = await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1").then(r => r.records).catch(() => [] as Row[]);
  const defId = s(recipe?.DefaultPricingProcedureId);
  if (defId) {
    const [def] = await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(defId)}'`).then(r => r.records).catch(() => [] as Row[]);
    const apiName = s(def?.DeveloperName);
    const [es] = apiName ? await client.query<Row>(`SELECT Id, Name FROM ExpressionSet WHERE ApiName = '${soqlEscape(apiName)}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]) : [];
    if (es) links.push({ label: "Org default pricing procedure", name: String(es.Name), url: buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", String(es.Id)), note: "Salesforce's standard quote pricing uses this one. Not created or changed by this app; it is only the reference for each step's configuration." });
  }
  if (schedule) links.push({ label: "Price adjustment schedule", name: schedule.name, url: buildSalesforceRecordUrl(client.instanceUrl, "PriceAdjustmentSchedule", schedule.id), note: "The schedule the pricing procedure's attribute step reads. Used as is." });
  links.push({ label: "Product", name: proc.productName, url: buildSalesforceRecordUrl(client.instanceUrl, "Product2", proc.productId), note: "Its attributes' price-impacting flags are set by publishing." });
  if (proc.native?.ruleIds.length) {
    links.push({ label: "Attribute adjustment rules", name: `${proc.native.ruleIds.length} rule(s) created by this procedure`, url: buildSalesforceObjectHomeUrl(client.instanceUrl, "AttributeBasedAdjRule"), note: `Named "${proc.name.replace(/[^\w ]+/g, "").trim().slice(0, 50)} v${proc.native.version} #1" and up. Each holds one attribute combination and its adjustment.` });
    links.push({ label: "First published rule", name: "Rule #1", url: buildSalesforceRecordUrl(client.instanceUrl, "AttributeBasedAdjRule", proc.native.ruleIds[0]), note: "Open one rule to see its conditions and adjustment." });
  }
  return links;
}
export interface NativePreview {
  procedureId: string;
  version: number;
  plan: NativePlan;
  schedule: NativeSchedule | null;
  sellingModels: { id: string | null; name: string | null }[];
  /** Salesforce records the publish would create. */
  recordCount: number;
  /** Attribute adjustments on this product that this procedure didn't create. */
  otherAdjustments: number;
  published: NativePublication | null;
  blockers: string[];
  links: SalesforceLink[];
  /**
   * Attributes the product only INHERITS from its Product Classification whose price-impacting flag must change for this
   * publish. The shared classification is never changed; copyInheritedAttributes() gives the product its own copy instead.
   */
  inherited: { name: string; definitionId: string; wantPriceImpacting: boolean }[];
  /** Other products that use the same classification (they keep using the classification's settings). */
  classificationProducts: string[];
}

export async function attributeSchedule(client: SalesforceClient): Promise<NativeSchedule | null> {
  const rows = await client.query<Row>("SELECT Id, Name, IsActive FROM PriceAdjustmentSchedule WHERE ScheduleType = 'Attribute' ORDER BY CreatedDate LIMIT 50").then(r => r.records).catch(() => [] as Row[]);
  if (!rows.length) return null;
  if (rows.length === 1) return { id: String(rows[0].Id), name: String(rows[0].Name), isActive: rows[0].IsActive === true };
  // Several: the one existing attribute adjustments use most is the one the pricing procedure reads.
  const usage = await client.query<Row>("SELECT PriceAdjustmentScheduleId sid, COUNT(Id) c FROM AttributeBasedAdjustment GROUP BY PriceAdjustmentScheduleId").then(r => r.records).catch(() => [] as Row[]);
  const best = usage.sort((a, b) => (n(b.c) ?? 0) - (n(a.c) ?? 0)).map(u => rows.find(r => r.Id === u.sid)).find(Boolean)
    ?? rows.find(r => /standard attribute/i.test(String(r.Name))) ?? rows[0];
  return { id: String(best!.Id), name: String(best!.Name), isActive: best!.IsActive === true };
}

async function productInputs(client: SalesforceClient, productId: string): Promise<NativeAttributeInput[]> {
  const [{ attributes }, pads] = await Promise.all([
    discoverComboAttributes(client, productId),
    client.queryAll<Row>(`SELECT Id, AttributeDefinitionId, IsPriceImpacting FROM ProductAttributeDefinition WHERE Product2Id = '${soqlEscape(productId)}'`),
  ]);
  const padByDef = new Map(pads.map(p => [String(p.AttributeDefinitionId).slice(0, 15), p]));
  return attributes.map(a => {
    const pad = a.attributeDefinitionId ? padByDef.get(a.attributeDefinitionId.slice(0, 15)) : undefined;
    return {
      name: a.name,
      definitionId: a.attributeDefinitionId ?? null,
      productAttributeDefinitionId: pad ? String(pad.Id) : null,
      isPriceImpacting: pad ? pad.IsPriceImpacting === true : a.isPriceImpacting === true,
      values: a.values.map(v => v.value),
    };
  });
}

function versionToPublish(proc: AttributeComboProcedure): ProcedureVersion {
  if (proc.status !== "Active" || proc.activeVersion === null) throw new AbpcInputError("Activate the procedure first. Only the active version can be published to Salesforce.", 422);
  const v = proc.versions.find(x => x.version === proc.activeVersion);
  if (!v) throw new AbpcInputError("The active version wasn't found.", 404);
  return v;
}

async function getProcedure(ctx: AbpcContext, id: string): Promise<AttributeComboProcedure> {
  const p = (await ctx.store.load(ctx.orgId)).procedures.find(x => x.id === id);
  if (!p) throw new AbpcInputError("Procedure not found.", 404);
  return p;
}

export async function previewNative(ctx: AbpcContext, id: string): Promise<NativePreview> {
  const { client } = ctx;
  const proc = await getProcedure(ctx, id);
  const version = versionToPublish(proc);
  const pid = proc.productId;
  const [attributes, pbe, psm, schedule, abas] = await Promise.all([
    productInputs(client, pid),
    client.query<Row>(`SELECT UnitPrice FROM PricebookEntry WHERE Product2Id = '${soqlEscape(pid)}' AND IsActive = true AND Pricebook2.IsStandard = true LIMIT 1`).then(r => r.records).catch(() => [] as Row[]),
    client.query<Row>(`SELECT ProductSellingModelId, ProductSellingModel.Name FROM ProductSellingModelOption WHERE Product2Id = '${soqlEscape(pid)}'`).then(r => r.records).catch(() => [] as Row[]),
    attributeSchedule(client),
    client.queryAll<Row>(`SELECT Id FROM AttributeBasedAdjustment WHERE ProductId = '${soqlEscape(pid)}'`).catch(() => [] as Row[]),
  ]);
  const plan = planNativePublish({ version, attributes, referenceListPrice: n(pbe[0]?.UnitPrice) });
  const sellingModels = psm.length ? [...new Map(psm.map(r => [String(r.ProductSellingModelId), { id: String(r.ProductSellingModelId), name: s((r.ProductSellingModel as Row | null)?.Name) }])).values()] : [{ id: null, name: null }];
  const ours = new Set((proc.native?.adjustmentIds ?? []).map(x => x.slice(0, 15)));
  const otherAdjustments = abas.filter(a => !ours.has(String(a.Id).slice(0, 15))).length;

  const blockers = [...plan.blockers];
  if (!schedule) blockers.push("This org has no attribute Price Adjustment Schedule, which the pricing procedure's attribute step reads. An admin needs to set up attribute-based pricing first.");
  if (otherAdjustments) blockers.push(`${proc.productName} already has ${otherAdjustments} attribute adjustment(s) in Salesforce that this procedure didn't create (for example from the Attribute-Based Pricing module). They aren't changed or removed, and publishing alongside them would conflict, so publishing is blocked.`);
  const conditionsPerRow = plan.rows[0]?.selections.length ?? 0;
  const used = usedDefinitionIds(version);
  const inherited = attributes
    .filter(a => a.definitionId && !a.productAttributeDefinitionId && a.isPriceImpacting !== used.has(a.definitionId.slice(0, 15)))
    .map(a => ({ name: a.name, definitionId: a.definitionId!, wantPriceImpacting: used.has(a.definitionId!.slice(0, 15)) }));
  const classificationProducts = inherited.length ? await siblingProducts(client, pid) : [];
  return {
    procedureId: proc.id, version: version.version, plan, schedule, sellingModels,
    recordCount: plan.rows.length * (1 + conditionsPerRow + sellingModels.length),
    otherAdjustments, published: proc.native ?? null, blockers,
    links: await salesforceLinks(client, proc, schedule),
    inherited, classificationProducts,
  };
}

function usedDefinitionIds(version: ProcedureVersion): Set<string> {
  const ids = new Set<string>();
  for (const r of version.rules) for (const c of r.conditions) if (c.kind === "attribute" && c.attributeDefinitionId) ids.add(c.attributeDefinitionId.slice(0, 15));
  return ids;
}

async function siblingProducts(client: SalesforceClient, productId: string): Promise<string[]> {
  const [p] = await client.query<Row>(`SELECT BasedOnId FROM Product2 WHERE Id = '${soqlEscape(productId)}'`).then(r => r.records).catch(() => [] as Row[]);
  if (!s(p?.BasedOnId)) return [];
  const rows = await client.queryAll<Row>(`SELECT Name FROM Product2 WHERE BasedOnId = '${soqlEscape(String(p.BasedOnId))}' AND Id != '${soqlEscape(productId)}' LIMIT 50`).catch(() => [] as Row[]);
  return rows.map(r => String(r.Name));
}

/**
 * Gives the product its OWN copy (a product-level ProductAttributeDefinition linked to the ProductClassificationAttr it
 * overrides — Salesforce's supported per-product override, the same shape Laptop already has on p16) of each inherited
 * attribute whose price-impacting flag the publish must change, with the flag set as the publish needs. Every other setting
 * (required, hidden, read-only, status, default value, category, order) is copied from the classification. The shared
 * classification and the other products using it are not changed. All-or-nothing: copies made before a failure are removed.
 */
export async function copyInheritedAttributes(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<{ created: { name: string; id: string }[]; preview: NativePreview }> {
  if (body.confirm !== true) throw new AbpcInputError("Confirm before giving the product its own copy of these attributes.", 400);
  const { client } = ctx;
  const proc = await getProcedure(ctx, id);
  const preview = await previewNative(ctx, id);
  if (!preview.inherited.length) return { created: [], preview };
  const [p] = await client.query<Row>(`SELECT BasedOnId FROM Product2 WHERE Id = '${soqlEscape(proc.productId)}'`).then(r => r.records);
  if (!s(p?.BasedOnId)) throw new AbpcInputError(`${proc.productName} has no product classification to copy the attributes from.`, 422);
  const defIds = preview.inherited.map(a => a.definitionId);
  const pcas = await client.queryAll<Row>(`SELECT Id, AttributeDefinitionId, IsRequired, IsHidden, IsReadOnly, Status, Sequence, DefaultValue, AttributeCategoryId, HelpText, Description FROM ProductClassificationAttr WHERE ProductClassificationId = '${soqlEscape(String(p.BasedOnId))}' AND AttributeDefinitionId IN (${inList(defIds)})`);
  const resolved = await resolveProductAttributeDefinitionOverrideFields(client);
  if (!resolved.fields) throw new AbpcInputError(`This org can't create product-level attribute overrides (missing ${resolved.missing.join(", ")}).`, 422);
  const existing = await client.queryAll<Row>(`SELECT Sequence FROM ProductAttributeDefinition WHERE Product2Id = '${soqlEscape(proc.productId)}'`).catch(() => [] as Row[]);
  let seq = Math.max(0, ...existing.map(r => n(r.Sequence) ?? 0));
  const createable = new Set(resolved.fields.padDescribe.fields.filter(f => f.createable).map(f => f.name));
  const created: { name: string; id: string }[] = [];
  try {
    for (const a of preview.inherited) {
      const pca = pcas.find(r => String(r.AttributeDefinitionId).slice(0, 15) === a.definitionId.slice(0, 15));
      if (!pca) throw new Error(`"${a.name}" wasn't found on the product classification.`);
      const copy: Row = {
        IsPriceImpacting: a.wantPriceImpacting,
        IsRequired: pca.IsRequired === true, IsHidden: pca.IsHidden === true, IsReadOnly: pca.IsReadOnly === true,
        Status: s(pca.Status) ?? "Active",
        // Salesforce rejects a Sequence below 1 on this object (p16).
        Sequence: (n(pca.Sequence) ?? 0) >= 1 ? n(pca.Sequence) : ++seq,
        ...(s(pca.DefaultValue) ? { DefaultValue: pca.DefaultValue } : {}),
        ...(s(pca.AttributeCategoryId) ? { AttributeCategoryId: pca.AttributeCategoryId } : {}),
        ...(s(pca.HelpText) ? { HelpText: pca.HelpText } : {}),
        ...(s(pca.Description) ? { Description: pca.Description } : {}),
      };
      for (const k of Object.keys(copy)) if (!createable.has(k)) delete copy[k];
      const newId = await createProductAttributeDefinitionOverride(client, resolved.fields, {
        productId: proc.productId, attributeDefinitionId: a.definitionId, productClassificationAttrId: String(pca.Id), extraFields: copy, stepName: "copy-inherited-attribute",
      });
      created.push({ name: a.name, id: newId });
    }
  } catch (e) {
    if (created.length) await deleteAll(client, created.map(c => c.id)).catch(() => []);
    throw new AbpcInputError(`Couldn't give ${proc.productName} its own copy of the attributes: ${e instanceof Error ? e.message : String(e)}. Nothing was kept.`, 422);
  }
  await ctx.store.update(ctx.orgId, d => {
    const x = d.procedures.find(y => y.id === id);
    if (x) x.audit.push({ at: new Date().toISOString(), by: ctx.username, action: "published-native", detail: `Gave ${proc.productName} its own copy of ${created.map(c => c.name).join(", ")} (product-level attribute definitions linked to the classification), price-impacting as the publish needs. The classification itself was not changed.` });
  });
  return { created, preview: await previewNative(ctx, id) };
}

/* ── Writing ── */

async function createAll(client: SalesforceClient, sobject: string, records: Row[]): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < records.length; i += 200) {
    const res = await client.compositeCreate(sobject, records.slice(i, i + 200), true);
    // With all-or-none, every record after the real failure only says "rolled back": report the record that caused it.
    const failed = res.filter(r => !r.success);
    const bad = failed.find(r => !r.errors?.every(e => e.statusCode === "ALL_OR_NONE_OPERATION_ROLLED_BACK")) ?? failed[0];
    if (bad) throw new Error(`${sobject}: ${bad.errors?.map(e => `${e.statusCode}: ${e.message}`).join("; ") || "rejected"}`);
    ids.push(...res.map(r => r.id!));
  }
  return ids;
}

async function deleteAll(client: SalesforceClient, ids: string[]): Promise<string[]> {
  const problems: string[] = [];
  for (const r of await client.compositeDelete(ids, false)) {
    if (!r.success && !r.errors?.some(e => e.statusCode === "ENTITY_IS_DELETED" || e.statusCode === "INVALID_CROSS_REFERENCE_KEY")) problems.push(r.errors?.map(e => e.message).join("; ") ?? "delete failed");
  }
  return problems;
}

async function setFlags(client: SalesforceClient, changes: { productAttributeDefinitionId: string; value: boolean }[]): Promise<void> {
  if (!changes.length) return;
  // Salesforce rejects saving a ProductAttributeDefinition whose Sequence is below 1 ("The sequence number 0 … is invalid",
  // seen on p16). Such records get the next free display-order number; nothing else about them changes.
  const rows = await client.queryAll<Row>(`SELECT Id, Product2Id, Sequence FROM ProductAttributeDefinition WHERE Id IN (${inList(changes.map(c => c.productAttributeDefinitionId))})`).catch(() => [] as Row[]);
  const seqFix = new Map<string, number>();
  const needFix = rows.filter(r => (n(r.Sequence) ?? 0) < 1);
  if (needFix.length) {
    const products = [...new Set(needFix.map(r => String(r.Product2Id)))];
    const all = await client.queryAll<Row>(`SELECT Product2Id, Sequence FROM ProductAttributeDefinition WHERE Product2Id IN (${inList(products)})`).catch(() => [] as Row[]);
    const next = new Map(products.map(p => [p, Math.max(0, ...all.filter(r => r.Product2Id === p).map(r => n(r.Sequence) ?? 0))]));
    for (const r of needFix) { const p = String(r.Product2Id); next.set(p, next.get(p)! + 1); seqFix.set(String(r.Id).slice(0, 15), next.get(p)!); }
  }
  const res = await client.compositeUpdate("ProductAttributeDefinition", changes.map(c => {
    const seq = seqFix.get(c.productAttributeDefinitionId.slice(0, 15));
    return { Id: c.productAttributeDefinitionId, IsPriceImpacting: c.value, ...(seq ? { Sequence: seq } : {}) };
  }), true);
  const bad = res.find(r => !r.success);
  if (bad) throw new Error(`Price-impacting flag: ${bad.errors?.map(e => e.message).join("; ") || "rejected"}`);
}

/**
 * Removes the records a previous publish created: adjustments, then rules. AttributeAdjustmentCondition isn't deletable
 * through the API ("insufficient access rights", p16); deleting its rule removes it (cascade delete), which is checked.
 */
async function removePublished(client: SalesforceClient, pub: Pick<NativePublication, "adjustmentIds" | "conditionIds" | "ruleIds">): Promise<string[]> {
  const problems = [...await deleteAll(client, pub.adjustmentIds), ...await deleteAll(client, pub.ruleIds)];
  if (pub.conditionIds.length) {
    const left = await client.queryAll<Row>(`SELECT Id FROM AttributeAdjustmentCondition WHERE Id IN (${inList(pub.conditionIds)})`).catch(() => [] as Row[]);
    if (left.length) problems.push(`${left.length} attribute condition(s) are still in Salesforce after their rules were deleted.`);
  }
  return problems;
}

async function refreshAttributeTable(client: SalesforceClient): Promise<NativePublication["decisionTable"]> {
  const [t] = await client.query<Row>("SELECT Id, DeveloperName, LastSyncDate, RefreshStatus FROM DecisionTable WHERE SourceObject = 'AttributeBasedAdjustment' AND Status = 'Active' LIMIT 1").then(r => r.records).catch(() => [] as Row[]);
  if (!t) return { name: null, refreshed: false, message: "No active attribute adjustment decision table was found to refresh. Refresh it in Setup → Decision Tables." };
  const name = String(t.DeveloperName);
  const before = s(t.LastSyncDate);
  try {
    const body = await client.request<unknown>("/actions/standard/refreshDecisionTable", { method: "POST", body: JSON.stringify({ inputs: [{ DecisionTableApiName: name, isDecisionTableIncremental: false }] }) });
    const r0 = Array.isArray(body) ? (body[0] as { isSuccess?: boolean; errors?: { message?: string }[] }) : null;
    if (r0?.isSuccess === false) return { name, refreshed: false, message: `Salesforce refused the refresh: ${r0.errors?.map(e => e.message).join("; ")}` };
  } catch (e) {
    return { name, refreshed: false, message: `Refresh request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const [x] = await client.query<Row>(`SELECT LastSyncDate, RefreshStatus FROM DecisionTable WHERE Id = '${soqlEscape(String(t.Id))}'`).then(r => r.records).catch(() => [] as Row[]);
    if (x && /^completed$/i.test(String(x.RefreshStatus ?? "")) && s(x.LastSyncDate) !== before) return { name, refreshed: true, message: null };
    if (x && /fail/i.test(String(x.RefreshStatus ?? ""))) return { name, refreshed: false, message: `The refresh ended with status ${x.RefreshStatus}.` };
  }
  return { name, refreshed: false, message: "The refresh is still running in Salesforce. Wait a minute before repricing." };
}

export async function publishNative(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<{ publication: NativePublication; preview: NativePreview; procedure: AttributeComboProcedure }> {
  const { client } = ctx;
  const preview = await previewNative(ctx, id);
  if (preview.blockers.length) throw new AbpcInputError(preview.blockers.join(" "), 422);
  if (body.confirm !== true) throw new AbpcInputError("Review the plan and confirm before publishing.", 400);
  if (typeof body.expectedRows === "number" && body.expectedRows !== preview.plan.rows.length) throw new AbpcInputError("The plan changed since you reviewed it. Review it again.", 409);
  const proc = await getProcedure(ctx, id);
  const schedule = preview.schedule!;
  const { plan } = preview;

  // 1. Replace this procedure's previous publication, if any.
  const prev = proc.native ?? null;
  if (prev) {
    const problems = await removePublished(client, prev);
    if (problems.length) throw new AbpcInputError(`Couldn't remove the previously published records: ${problems.join("; ")}`, 502);
  }

  // Previous values of flags, keeping the original value from the first publish so unpublishing restores the product.
  const original = new Map((prev?.flagChanges ?? []).map(f => [f.productAttributeDefinitionId, f]));
  const flagChanges = plan.flagChanges.map(f => ({ productAttributeDefinitionId: f.productAttributeDefinitionId!, attributeName: f.attributeName, from: !f.to, to: f.to }));
  const merged = [...original.values()].map(o => ({ ...o, to: flagChanges.find(f => f.productAttributeDefinitionId === o.productAttributeDefinitionId)?.to ?? o.to }));
  for (const f of flagChanges) if (!original.has(f.productAttributeDefinitionId)) merged.push(f);

  const created = { rules: [] as string[], conditions: [] as string[], adjustments: [] as string[] };
  let flagsChanged = false;
  try {
    // 2. Flags first: Salesforce validates conditions against the product's price-impacting attributes.
    await setFlags(client, flagChanges.map(f => ({ productAttributeDefinitionId: f.productAttributeDefinitionId, value: f.to })));
    flagsChanged = flagChanges.length > 0;

    // 3. One rule per combination, its conditions, then one adjustment per selling model.
    const stem = proc.name.replace(/[^\w ]+/g, "").trim().slice(0, 50) || "Attribute Combination";
    created.rules = await createAll(client, "AttributeBasedAdjRule", plan.rows.map((_, i) => ({ Name: `${stem} v${preview.version} #${i + 1}` })));
    // The condition's value goes in the field matching the attribute's data type (checkbox → BooleanValue).
    const defIds = [...new Set(plan.rows.flatMap(r => r.selections.map(s => s.definitionId)))];
    const typeByDef = new Map((await client.query<Row>(`SELECT Id, DataType FROM AttributeDefinition WHERE Id IN (${defIds.map(x => `'${soqlEscape(x)}'`).join(",")})`)).records
      .map(r => [String(r.Id).slice(0, 15), typeof r.DataType === "string" ? r.DataType : null]));
    created.conditions = await createAll(client, "AttributeAdjustmentCondition", plan.rows.flatMap((row, i) => row.selections.map(sel => ({
      AttributeBasedAdjRuleId: created.rules[i], AttributeDefinitionId: sel.definitionId, ProductId: proc.productId, Operator: "equals",
      ...conditionValueFields(typeByDef.get(sel.definitionId.slice(0, 15)), sel.value),
    }))));
    const effectiveFrom = adjustmentEffectiveFrom();
    created.adjustments = await createAll(client, "AttributeBasedAdjustment", plan.rows.flatMap((row, i) => preview.sellingModels.map(sm => ({
      PriceAdjustmentScheduleId: schedule.id, AttributeBasedAdjRuleId: created.rules[i], ProductId: proc.productId,
      AdjustmentType: row.adjustmentType, AdjustmentValue: row.adjustmentValue, EffectiveFrom: effectiveFrom,
      ...(sm.id ? { ProductSellingModelId: sm.id } : {}),
    }))));
  } catch (e) {
    // Roll back this run's records and flags, so a failed publish leaves Salesforce as it was (minus the old publication).
    await removePublished(client, { adjustmentIds: created.adjustments, conditionIds: created.conditions, ruleIds: created.rules }).catch(() => []);
    if (flagsChanged) await setFlags(client, flagChanges.map(f => ({ productAttributeDefinitionId: f.productAttributeDefinitionId, value: f.from }))).catch(() => undefined);
    if (prev) await ctx.store.update(ctx.orgId, d => { const p = d.procedures.find(x => x.id === id); if (p) { p.native = null; p.audit.push({ at: new Date().toISOString(), by: ctx.username, action: "unpublished-native", detail: "Previous Salesforce records removed while republishing; the new publish failed and was rolled back." }); } });
    throw new AbpcInputError(`Publishing failed and was rolled back: ${e instanceof Error ? e.message : String(e)}`, 502);
  }

  // 4. Salesforce computes each adjustment's condition hash; check it did, then refresh the lookup table.
  const hashed = await client.queryAll<Row>(`SELECT Id, AttributeAdjConditionsHash FROM AttributeBasedAdjustment WHERE Id IN (${inList(created.adjustments)})`).catch(() => [] as Row[]);
  const missingHash = hashed.filter(r => !s(r.AttributeAdjConditionsHash)).length;
  const decisionTable = await refreshAttributeTable(client);
  if (missingHash) decisionTable.message = [decisionTable.message, `${missingHash} adjustment(s) have no condition hash yet, so Salesforce may not match them.`].filter(Boolean).join(" ");

  const publication: NativePublication = {
    version: preview.version, publishedAt: new Date().toISOString(), publishedBy: ctx.username, productId: proc.productId, scheduleId: schedule.id,
    sellingModelIds: preview.sellingModels.map(m => m.id), ruleIds: created.rules, conditionIds: created.conditions, adjustmentIds: created.adjustments,
    rowCount: plan.rows.length, flagChanges: merged, decisionTable,
  };
  const procedure = await ctx.store.update(ctx.orgId, d => {
    const p = d.procedures.find(x => x.id === id)!;
    p.native = publication;
    p.updatedAt = publication.publishedAt;
    p.audit.push({ at: publication.publishedAt, by: ctx.username, action: "published-native", detail: `Published v${preview.version} to Salesforce: ${plan.rows.length} attribute adjustment row(s), ${created.adjustments.length} adjustment record(s)${flagChanges.length ? `; price-impacting ${flagChanges.map(f => `${f.attributeName} ${f.to ? "on" : "off"}`).join(", ")}` : ""}. Lookup table ${decisionTable.refreshed ? "refreshed" : "not refreshed"}.` });
    return structuredClone(p);
  });
  return { publication, preview: await previewNative(ctx, id), procedure };
}

export async function unpublishNative(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<{ procedure: AttributeComboProcedure; message: string }> {
  const proc = await getProcedure(ctx, id);
  const pub = proc.native;
  if (!pub) throw new AbpcInputError("This procedure isn't published to Salesforce.", 422);
  if (body.confirm !== true) throw new AbpcInputError("Confirm before removing the Salesforce records.", 400);
  const problems = await removePublished(ctx.client, pub);
  if (problems.length) throw new AbpcInputError(`Some records couldn't be removed: ${problems.join("; ")}`, 502);
  const restore = body.restoreFlags !== false ? pub.flagChanges : [];
  await setFlags(ctx.client, restore.map(f => ({ productAttributeDefinitionId: f.productAttributeDefinitionId, value: f.from })));
  const decisionTable = await refreshAttributeTable(ctx.client);
  const message = `Removed ${pub.adjustmentIds.length} adjustment, ${pub.conditionIds.length} condition and ${pub.ruleIds.length} rule record(s)${restore.length ? `, restored price-impacting flags (${restore.map(f => `${f.attributeName} ${f.from ? "on" : "off"}`).join(", ")})` : ""}. Lookup table ${decisionTable.refreshed ? "refreshed" : `not refreshed${decisionTable.message ? `: ${decisionTable.message}` : ""}`}.`;
  const procedure = await ctx.store.update(ctx.orgId, d => {
    const p = d.procedures.find(x => x.id === id)!;
    p.native = null;
    p.updatedAt = new Date().toISOString();
    p.audit.push({ at: p.updatedAt, by: ctx.username, action: "unpublished-native", detail: message });
    return structuredClone(p);
  });
  return { procedure, message };
}
