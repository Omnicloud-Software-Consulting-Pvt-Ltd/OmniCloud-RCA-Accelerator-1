/**
 * Reusable Bundle Based Pricing, driven from the app: per bundle, the user's prompt is read into component adjustments
 * (interpret.ts), the user edits and SAVES them, reviews what will be created, and only when the user clicks Create the app:
 *   1. creates the ONE Reusable Bundle Based Pricing Procedure (its own expression set) if it has no active version yet;
 *   2. switches the org's bundle schedule (the one the default procedure's "Bundle Based Adjustment Entries" step reads) off —
 *      Salesforce only allows adjustment rows to change on an inactive schedule;
 *   3. replaces the bundle's BundleBasedAdjustment rows (one per component × bundle selling model × component selling model);
 *   4. switches the schedule on again (also when a step fails) and refreshes the bundle lookup table.
 * The org's default pricing procedure is read for element settings only and never changed, so Salesforce's own quote
 * pricing keeps using it, and its Bundle Discount step reads the same schedule.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { activateExpressionSetVersion } from "@/lib/pricing-rules/attribute-based/create/activation";
import { priceQuoteWithProcedure } from "@/lib/pricing-rules/bundle-based/create/quotePricingTest";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { outline, readReference, renderProcedure, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { deactivateOlderVersions, reference } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";
import { AbpcInputError, requireSfId, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { resolveBundleSellingModels } from "@/lib/pricing-rules/bundle-based/create/nativeRecords";
import { refreshTierDecisionTable } from "@/lib/pricing-rules/tier-based/create/decisionTableRefresh";
import { removeScheduleRows } from "@/lib/pricing-rules/tier-shared/server/removeRows";
import { BUNDLE_SHARED_API_NAME, BUNDLE_SHARED_LABEL, bundleElementOf, bundleLookupOf, bundleScheduleIdOf, designBundleSharedProcedure } from "../design";
import { bundleBreakdown, componentKey, componentPrice, describeAdjustment, includedAdjusted, validateAdjustments, type AdjKind, type BundleLevelAdjustment, type ComponentAdjustment } from "../bundle";
import { createVolumeProduct, previewRemoveVolumeProduct, removeVolumeProduct, saveVolumeProduct, volumeProductDetails } from "@/lib/pricing-rules/volume-shared/server/volumeShared";
import { volumeSharedStore } from "@/lib/pricing-rules/volume-shared/server/store";
import { bundleDetails, type BundleDetails, type ExistingBundleRow } from "./interpret";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { savePricesOnQuote } from "@/lib/quotes/pricing/reprice";
import { bundleSharedStore, type BundleRecord, type BundleSharedData } from "./store";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;
/** Rows start at the beginning of yesterday (UTC), so a quote priced today in any timezone matches (same as the Bundle card). */
const startOfYesterday = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 1)).toISOString(); };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface BundleProcedureState { apiName: string; label: string; expressionSetId: string | null; activeVersion: { id: string; number: number } | null; latestVersion: number | null; url: string | null }
export interface BundleScheduleState { id: string; /** The default procedure points at this schedule, but it isn't in Salesforce (deleted). */ missing: boolean; name: string | null; isActive: boolean | null; url: string }
export interface BundleWorkspace { procedure: BundleProcedureState; schedule: BundleScheduleState | null; defaultProcedure: string | null; currency: string | null; bundles: BundleRecord[] }

export async function bundleProcedureState(client: SalesforceClient): Promise<BundleProcedureState> {
  const [es] = await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${BUNDLE_SHARED_API_NAME}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  const id = s(es?.Id);
  const versions = id ? await client.query<Row>(`SELECT Id, VersionNumber, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(id)}' ORDER BY VersionNumber DESC`).then(r => r.records).catch(() => [] as Row[]) : [];
  const active = versions.find(v => v.IsActive === true);
  return {
    apiName: BUNDLE_SHARED_API_NAME, label: BUNDLE_SHARED_LABEL, expressionSetId: id,
    activeVersion: active ? { id: String(active.Id), number: Number(active.VersionNumber) } : null,
    latestVersion: versions.length ? Number(versions[0].VersionNumber) : null,
    url: id ? buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", id) : null,
  };
}

async function scheduleState(client: SalesforceClient, id: string | null): Promise<BundleScheduleState | null> {
  if (!id) return null;
  const rows = await client.query<Row>(`SELECT Id, Name, IsActive FROM PriceAdjustmentSchedule WHERE Id = '${soqlEscape(id)}' LIMIT 1`).then(x => x.records).catch(() => null);
  // null = couldn't read; [] = the schedule isn't in Salesforce (deleted).
  const r = rows?.[0];
  const missing = rows !== null && !r;
  return { id, missing, name: s(r?.Name), isActive: typeof r?.IsActive === "boolean" ? r.IsActive : null, url: buildSalesforceRecordUrl(client.instanceUrl, "PriceAdjustmentSchedule", id) };
}

async function orgSetup(client: SalesforceClient): Promise<{ ref: Awaited<ReturnType<typeof reference>>; elements: ReferenceElements; scheduleId: string | null }> {
  const ref = await reference(client);
  const elements = readReference(ref.xml);
  return { ref, elements, scheduleId: bundleScheduleIdOf(elements) };
}

/** GET: the reusable procedure, the bundle schedule, and the bundles saved in this card (read only). */
export async function bundleWorkspace(ctx: AbpcContext): Promise<BundleWorkspace> {
  const [d, procedure, setup, currency] = await Promise.all([
    bundleSharedStore().load(ctx.orgId), bundleProcedureState(ctx.client), orgSetup(ctx.client).catch(() => null),
    resolveQuoteCurrency(ctx.client, null).catch(() => null),
  ]);
  return { procedure, schedule: await scheduleState(ctx.client, setup?.scheduleId ?? null), defaultProcedure: setup?.ref.apiName ?? null, currency, bundles: d.bundles };
}

/** GET ?bundleId=: the bundle's components and existing adjustment rows (read only). */
export async function bundleSharedDetails(ctx: AbpcContext, bundleId: string): Promise<BundleDetails> {
  const setup = await orgSetup(ctx.client);
  return bundleDetails(ctx, bundleId, setup.scheduleId);
}

/**
 * POST { bundleId, productIds, confirm: true }: prices these components SEPARATELY inside the bundle
 * (ProductRelatedComponent.DoesBundlePriceIncludeChild = false), so a bundle adjustment can change their price.
 * Only this bundle's own component rows are touched; runs only on the user's click.
 */
export async function priceComponentsSeparately(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleDetails> {
  if (body.confirm !== true) throw new AbpcInputError("Confirm before changing how the components are priced.", 400);
  const bundleId = requireSfId(body.bundleId, "Bundle");
  // Components are named by product + the bundle they sit in directly (a sub-bundle for nested bundles); a plain productIds
  // list means components directly in this bundle.
  const asKey = (productId: string, parentId: string) => `${parentId.slice(0, 15)}|${productId.slice(0, 15)}`;
  const wanted = new Set<string>([
    ...(Array.isArray(body.productIds) ? body.productIds.filter((x): x is string => typeof x === "string").map(x => asKey(x, bundleId)) : []),
    ...(Array.isArray(body.components) ? body.components.flatMap(c => { const o = (c ?? {}) as Record<string, unknown>; return typeof o.productId === "string" ? [asKey(o.productId, typeof o.parentProductId === "string" && o.parentProductId ? o.parentProductId : bundleId)] : []; }) : []),
  ]);
  if (!wanted.size) throw new AbpcInputError("Choose at least one component.");
  // Only this bundle and its own sub-bundles are touched.
  const details = await bundleDetails(ctx, bundleId, null);
  const parents = [bundleId, ...details.components.filter(c => c.isBundle).map(c => c.productId)].map(x => `'${soqlEscape(x)}'`).join(",");
  const rows = (await ctx.client.query<{ Id: string; ParentProductId: string; ChildProductId: string; DoesBundlePriceIncludeChild: boolean | null }>(
    `SELECT Id, ParentProductId, ChildProductId, DoesBundlePriceIncludeChild FROM ProductRelatedComponent WHERE ParentProductId IN (${parents}) AND ChildProductId != null`,
  )).records.filter(r => wanted.has(asKey(r.ChildProductId, r.ParentProductId)) && r.DoesBundlePriceIncludeChild !== false);
  for (const r of rows) await ctx.client.updateRecord("ProductRelatedComponent", r.Id, { DoesBundlePriceIncludeChild: false });
  return bundleSharedDetails(ctx, bundleId);
}

function readAdjustments(raw: unknown): ComponentAdjustment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(a => {
    const o = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
    const kind = (["Percentage", "Amount", "Override"] as const).find(k => k === o.kind);
    const value = Number(o.value);
    if (typeof o.productId !== "string" || typeof o.productName !== "string" || !kind || !Number.isFinite(value)) return [];
    const parent = typeof o.parentProductId === "string" && /^[a-zA-Z0-9]{15,18}$/.test(o.parentProductId) ? o.parentProductId : null;
    return [{ productId: o.productId, productName: o.productName.slice(0, 255), kind, value, ...(parent ? { parentProductId: parent, parentName: typeof o.parentName === "string" ? o.parentName.slice(0, 255) : undefined } : {}) }];
  });
}
function readBundleLevel(raw: unknown): BundleLevelAdjustment | null {
  const o = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  const kind = (["Percentage", "Amount", "Override"] as const).find(k => k === o?.kind);
  const value = Number(o?.value);
  return kind && Number.isFinite(value) ? { kind, value } : null;
}
const sameAdjustments = (a: ComponentAdjustment[], b: ComponentAdjustment[]) => {
  const key = (x: ComponentAdjustment[]) => JSON.stringify(x.map(z => [componentKey(z), z.kind, z.value]).sort((p, q) => String(p[0]).localeCompare(String(q[0]))));
  return key(a) === key(b);
};
const sameLevel = (a: BundleLevelAdjustment | null | undefined, b: BundleLevelAdjustment | null | undefined) => (a?.kind ?? null) === (b?.kind ?? null) && (a?.value ?? null) === (b?.value ?? null);
/** The whole-bundle rule is one volume band "1 and above" on the bundle product. */
const levelTiers = (b: BundleLevelAdjustment) => [{ from: 1, to: null, kind: b.kind, value: b.value }];

/** POST { bundleId, prompt, adjustments }: saves the bundle's component adjustments in the app (nothing in Salesforce changes). */
export async function saveBundle(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleWorkspace> {
  const bundleId = requireSfId(body.bundleId, "Bundle");
  const adjustments = readAdjustments(body.adjustments);
  const bundleLevel = readBundleLevel(body.bundleLevel);
  const errors = validateAdjustments(adjustments, bundleLevel);
  if (errors.length) throw new AbpcInputError(errors.join(" "), 422);
  const details = await bundleDetails(ctx, bundleId, null);
  const keys = new Set(details.components.map(componentKey));
  const foreign = adjustments.filter(a => !keys.has(componentKey(a)));
  if (foreign.length) throw new AbpcInputError(`${foreign.map(a => a.productName).join(", ")} isn't a component of ${details.bundle.name}${foreign.some(a => a.parentName) ? " (or of the sub-bundle named)" : ""}.`, 422);
  const prompt = typeof body.prompt === "string" ? body.prompt.slice(0, 4000) : "";
  await bundleSharedStore().update(ctx.orgId, d => {
    const i = d.bundles.findIndex(b => b.bundleId.slice(0, 15) === bundleId.slice(0, 15));
    const rec: BundleRecord = { bundleId: details.bundle.id, bundleName: details.bundle.name, prompt, adjustments, bundleLevel, updatedAt: new Date().toISOString(), created: i >= 0 ? d.bundles[i].created : null };
    if (i >= 0) d.bundles[i] = rec; else d.bundles.unshift(rec);
  });
  return bundleWorkspace(ctx);
}

/** A bundle adjustment row Remove deletes (any start/end date: removed rows can never apply again). */
export interface BundleRemoveRow { id: string; productName: string; parentName: string | null; adjustmentType: string | null; value: number | null; effectiveFrom: string | null; effectiveTo: string | null }
/** What Remove would delete from Salesforce, for the user to confirm (read only). */
export interface BundleRemovePreview {
  bundle: { id: string; name: string };
  scheduleName: string | null;
  /** Every BundleBasedAdjustment row with this bundle as the root bundle. */
  rows: BundleRemoveRow[];
  /** The whole-bundle adjustment: the volume band this card made on the bundle product. */
  volumeRows: { id: string; label: string }[];
  summary: string[];
}
export interface BundleRemoveResult { ok: boolean; error: string | null; steps: BundleCreateStep[]; removed: number; warnings: string[]; workspace: BundleWorkspace }

async function removalPlan(ctx: AbpcContext, bundleId: string) {
  const d = await bundleSharedStore().load(ctx.orgId);
  const saved = d.bundles.find(b => b.bundleId.slice(0, 15) === bundleId.slice(0, 15)) ?? null;
  const setup = await orgSetup(ctx.client);
  const schedule = await scheduleState(ctx.client, setup.scheduleId);
  const [p] = await ctx.client.query<Row>(`SELECT Id, Name FROM Product2 WHERE Id = '${soqlEscape(bundleId)}' LIMIT 1`).then(r => r.records);
  if (!p && !saved) throw new AbpcInputError("That bundle wasn't found in Salesforce.", 404);
  const name = s(p?.Name) ?? saved?.bundleName ?? bundleId;
  const rows: BundleRemoveRow[] = setup.scheduleId && schedule && !schedule.missing
    ? (await ctx.client.queryAll<Row>(`SELECT Id, Product.Name, ProductId, ParentProductId, ParentProduct.Name, AdjustmentType, AdjustmentValue, EffectiveFrom, EffectiveTo FROM BundleBasedAdjustment WHERE PriceAdjustmentScheduleId = '${soqlEscape(setup.scheduleId)}' AND RootBundleId = '${soqlEscape(bundleId)}'`)).map(r => ({
      id: String(r.Id), productName: String(r.ProductId).slice(0, 15) === bundleId.slice(0, 15) ? `${s((r.Product as Row | undefined)?.Name) ?? r.ProductId} (whole bundle)` : s((r.Product as Row | undefined)?.Name) ?? String(r.ProductId),
      parentName: s(r.ParentProductId) && String(r.ParentProductId).slice(0, 15) !== bundleId.slice(0, 15) ? s((r.ParentProduct as Row | undefined)?.Name) : null,
      adjustmentType: s(r.AdjustmentType), value: n(r.AdjustmentValue), effectiveFrom: s(r.EffectiveFrom), effectiveTo: s(r.EffectiveTo),
    }))
    : [];
  // The whole-bundle adjustment is the volume band this card made on the bundle product; volume pricing set up elsewhere (the
  // Reusable Volume card, Salesforce) is never touched by the bundle card. (A whole-bundle row saved in the bundle schedule
  // between 2026-12-08 and 2026-12-09 is in "rows" above, since its root bundle is this bundle.)
  const madeBand = !!saved?.created?.bundleLevel && saved.created.bundleLevelStore !== "bundle";
  const volumeRows = madeBand ? (await previewRemoveVolumeProduct(ctx, { productId: bundleId }).catch(() => null))?.rows ?? [] : [];
  return { saved, setup, schedule, name, rows, volumeRows };
}

/** POST { bundleId }: what Remove would delete from Salesforce (read only). */
export async function previewRemoveBundle(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleRemovePreview> {
  const bundleId = requireSfId(body.bundleId, "Bundle");
  const p = await removalPlan(ctx, bundleId);
  const sched = p.schedule?.name ?? "the bundle schedule";
  const nothing = !p.rows.length && !p.volumeRows.length;
  return {
    bundle: { id: bundleId, name: p.name }, scheduleName: p.schedule?.name ?? null, rows: p.rows,
    volumeRows: p.volumeRows.map(r => ({ id: r.id, label: `${r.sellingModelName ?? "—"}: quantity ${r.from ?? 1} and above, ${r.tierType ?? ""} ${r.value ?? ""}`.trim() })),
    summary: nothing ? [`${p.name} has no bundle adjustments in Salesforce, so nothing in Salesforce changes. It is only taken off this list.`] : [
      ...(p.rows.length ? [`${p.rows.length} bundle adjustment row(s) with ${p.name} as the bundle are deleted from "${sched}". After that, no pricing procedure can adjust its components.`,
        `"${sched}" is switched off for a few seconds while the rows are deleted (Salesforce requires it), then switched on again, and the bundle lookup table is refreshed.`] : []),
      ...(p.volumeRows.length ? [`The whole-bundle adjustment (${p.volumeRows.length} volume band row(s) on ${p.name}, made by this card) is deleted from the volume schedule, and the volume lookup table is refreshed. ${p.name} goes back to its list price.`] : []),
      `${BUNDLE_SHARED_LABEL} itself stays: other bundles still use it.`,
      "Quote lines that are already priced keep their old price until the quote is repriced.",
    ],
  };
}

/** POST { bundleId, confirm: true, rowIds, volumeRowIds }: deletes the bundle's adjustment rows (and its whole-bundle volume
 *  rows) from Salesforce — exactly the ids the user reviewed — then takes it off this card's list. Runs only on the user's click. */
export async function removeBundle(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleRemoveResult> {
  if (body.confirm !== true) throw new AbpcInputError("Review what will be removed and confirm first.", 400);
  const bundleId = requireSfId(body.bundleId, "Bundle");
  const p = await removalPlan(ctx, bundleId);
  const same = (sent: unknown, ids: string[]) => {
    const want = new Set(Array.isArray(sent) ? sent.filter((x): x is string => typeof x === "string").map(x => x.slice(0, 15)) : []);
    return want.size === ids.length && ids.every(x => want.has(x.slice(0, 15)));
  };
  if (!same(body.rowIds, p.rows.map(r => r.id)) || !same(body.volumeRowIds, p.volumeRows.map(r => r.id))) {
    throw new AbpcInputError("The bundle's adjustments in Salesforce changed since you reviewed them. Click Remove again to see the current rows.", 409);
  }
  const steps: BundleCreateStep[] = [];
  const warnings: string[] = [];
  let error: string | null = null;
  let removed = 0;
  const fixWord = (x: string) => x.replace(/Tier Adjustment Decision Table/g, "Bundle lookup table");
  if (p.rows.length) {
    const r = await removeScheduleRows(ctx.client, {
      scheduleId: p.setup.scheduleId!, scheduleName: p.schedule?.name ?? "the bundle schedule", scheduleActive: p.schedule?.isActive ?? null,
      rowIds: p.rows.map(x => x.id), lookup: bundleLookupOf(bundleElementOf(p.setup.ref.xml)), rowWord: "Bundle adjustment",
    });
    steps.push(...r.steps.map(x => ({ ...x, label: fixWord(x.label), detail: x.detail ? fixWord(x.detail) : null })));
    warnings.push(...r.warnings.map(fixWord));
    removed += r.removed;
    if (!r.ok) error = r.error;
  }
  if (!error && p.volumeRows.length) {
    try {
      const r = await removeVolumeProduct(ctx, { productId: bundleId, confirm: true, tierIds: p.volumeRows.map(x => x.id) });
      steps.push(...r.steps.map(x => ({ ...x, label: `Whole bundle — ${x.label}` })));
      warnings.push(...r.warnings);
      removed += r.removed;
      if (!r.ok) error = `The whole-bundle adjustment couldn't be removed: ${r.error ?? "not completed"}`;
    } catch (e) { error = `The whole-bundle adjustment couldn't be removed: ${msg(e)}`; steps.push({ label: "Whole bundle", status: "failed", detail: error }); }
  }
  if (!error) await bundleSharedStore().update(ctx.orgId, d => { d.bundles = d.bundles.filter(b => b.bundleId.slice(0, 15) !== bundleId.slice(0, 15)); });
  return { ok: !error, error, steps, removed, warnings, workspace: await bundleWorkspace(ctx) };
}

const savedBundle = (d: BundleSharedData, bundleId: string) => {
  const b = d.bundles.find(x => x.bundleId.slice(0, 15) === bundleId.slice(0, 15));
  if (!b) throw new AbpcInputError("Save the bundle's adjustments first.", 422);
  return b;
};

export interface BundlePlanRow { component: string; /** The bundle the component sits in directly (a sub-bundle for nested bundles). */ parent: string; bundleSellingModel: string; componentSellingModel: string; adjustmentType: string; value: number; label: string }
/** What happens to the whole-bundle adjustment: a volume band "quantity 1 and above" on the bundle product, in the volume schedule
 *  the org's default procedure reads (the only standard step that prices the bundle line itself). */
export interface BundleLevelPlan { action: "set" | "remove" | "keep"; adjustment: BundleLevelAdjustment | null; label: string; listPrice: number | null; newPrice: number | null; sellingModels: string[]; replaces: number; notes: string[] }
export interface BundlePreview {
  bundle: { id: string; name: string };
  summary: string[];
  schedule: BundleScheduleState | null;
  scheduleChanges: string[];
  createRows: BundlePlanRow[];
  replaceRows: (ExistingBundleRow & { action: "delete" | "end" })[];
  lookupTable: string | null;
  procedure: { state: BundleProcedureState; willCreate: boolean; versionNumber: number; steps: { sequence: string; label: string; element: string; why: string }[]; notes: string[] };
  example: ReturnType<typeof bundleBreakdown> | null;
  /** The adjustment on the bundle line itself. */
  bundleLevel: BundleLevelPlan;
  notes: string[];
  errors: string[];
}

async function adjustmentTypeValues(client: SalesforceClient): Promise<string[]> {
  const d = await client.describeObject("BundleBasedAdjustment").catch(() => null);
  return (d?.fields.find(f => f.name === "AdjustmentType")?.picklistValues ?? []).filter(v => v.active).map(v => v.value);
}
const typeFor = (kind: AdjKind, values: string[]) => values.find(v => v.toLowerCase() === kind.toLowerCase()) ?? null;

async function sellingModelNames(client: SalesforceClient, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await client.query<Row>(`SELECT Id, Name FROM ProductSellingModel WHERE Id IN (${[...new Set(ids)].map(x => `'${soqlEscape(x)}'`).join(",")})`).then(r => r.records).catch(() => [] as Row[]);
  return new Map(rows.map(r => [String(r.Id), String(r.Name ?? r.Id)]));
}

/**
 * The whole-bundle adjustment is a volume band "1 and above" on the bundle product (verified on p18 2026-12-09: Salesforce's
 * standard procedure gives no parent/root to the top bundle line, so no Bundle Based Adjustment row can price it; the volume
 * step does). Rows it may replace: none, or exactly the band this card made. A whole-bundle adjustment saved between
 * 2026-12-08 and 2026-12-09 as a Bundle Based Adjustment row on the bundle (bundleLevelStore "bundle") is in this card's
 * own rowIds, so plan() deletes it on the next Create.
 */
async function bundleLevelPlan(ctx: AbpcContext, saved: BundleRecord, listPrice: number | null, errors: string[]): Promise<BundleLevelPlan> {
  const want = saved.bundleLevel ?? null;
  // The band this card made earlier (a whole-bundle adjustment stored in the bundle schedule isn't a band).
  const had = saved.created?.bundleLevelStore === "bundle" ? null : saved.created?.bundleLevel ?? null;
  const notes: string[] = [];
  if (!want && !had) return { action: "keep", adjustment: null, label: "No whole-bundle adjustment.", listPrice, newPrice: listPrice, sellingModels: [], replaces: 0, notes };
  const vol = await volumeProductDetails(ctx, saved.bundleId).catch(e => { errors.push(`The bundle's volume pricing couldn't be read: ${msg(e)}`); return null; });
  const volRec = (await volumeSharedStore().load(ctx.orgId)).products.find(x => x.productId.slice(0, 15) === saved.bundleId.slice(0, 15));
  const oursOnly = !!had && !!volRec && JSON.stringify(volRec.tiers) === JSON.stringify(levelTiers(had));
  const existing = vol?.existingTiers.length ?? 0;
  if (existing && !oursOnly) errors.push(`${saved.bundleName} already has ${existing} volume band row(s) that weren't created by this card (Reusable Volume card, or Salesforce). A whole-bundle adjustment would replace them, so the app won't. Remove them in the Reusable Volume card, or set the whole-bundle adjustment to None.`);
  if (want && vol && !vol.sellingModels.length) errors.push(`${saved.bundleName} has no selling model, so a whole-bundle adjustment can't be keyed. Add one to the bundle first.`);
  const newPrice = want && listPrice !== null ? componentPrice(listPrice, want) : listPrice;
  const models = vol?.sellingModels.map(m => m.name) ?? [];
  if (!want) return { action: "remove", adjustment: null, label: `The whole-bundle adjustment (${describeAdjustment(had!)}) is removed: its volume band on ${saved.bundleName} is deleted, and the bundle goes back to its list price.`, listPrice, newPrice: listPrice, sellingModels: [], replaces: existing, notes };
  if (sameLevel(want, had) && oursOnly && existing) return { action: "keep", adjustment: want, label: `Whole bundle: ${describeAdjustment(want)} (already in Salesforce, unchanged).`, listPrice, newPrice, sellingModels: models, replaces: 0, notes };
  return { action: "set", adjustment: want, label: `Whole bundle: ${describeAdjustment(want)} — a volume band "quantity 1 and above" on ${saved.bundleName}.`, listPrice, newPrice, sellingModels: models, replaces: existing, notes };
}

async function plan(ctx: AbpcContext, bundleId: string) {
  const d = await bundleSharedStore().load(ctx.orgId);
  const saved = savedBundle(d, bundleId);
  const setup = await orgSetup(ctx.client);
  const [schedule, details, procedure, types] = await Promise.all([
    scheduleState(ctx.client, setup.scheduleId), bundleDetails(ctx, saved.bundleId, setup.scheduleId), bundleProcedureState(ctx.client), adjustmentTypeValues(ctx.client),
  ]);
  const errors = [...validateAdjustments(saved.adjustments, saved.bundleLevel ?? null)];
  const childWork = saved.adjustments.length > 0 || (saved.created?.rowIds.length ?? 0) > 0;
  if (childWork && (!setup.scheduleId || !schedule)) errors.push("The org's default pricing procedure has no bundle schedule, so there's nowhere to put the adjustments.");
  if (childWork && schedule?.missing) errors.push(`The bundle schedule the org's default pricing procedure uses ("Standard Bundle Based Adjustment", ${schedule.id}) was deleted in Salesforce, so no bundle pricing can work on any product. Restore it from the Recycle Bin in Salesforce (it keeps the same Id, so both pricing procedures work again), then review again.`);
  const keys = new Set(details.components.map(componentKey));
  const gone = saved.adjustments.filter(a => !keys.has(componentKey(a)));
  if (gone.length) errors.push(`${gone.map(a => a.productName).join(", ")} is no longer a component of ${details.bundle.name}. Edit and save again.`);
  for (const a of saved.adjustments) if (!typeFor(a.kind, types)) errors.push(`This org's bundle adjustments have no "${a.kind}" type (available: ${types.join(", ") || "none"}).`);

  // Keys: component selling model × parent selling model × root selling model. For a component directly in the bundle the
  // parent IS the root; for a sub-bundle's component the parent is the sub-bundle (with its own selling models).
  type Keyed = { a: ComponentAdjustment; parentId: string; parentPsm: string; childPsm: string; rootPsm: string };
  let keyed: Keyed[] = [];
  const psmIds: string[] = [];
  try {
    const top = saved.adjustments.filter(a => !a.parentProductId);
    const root = await resolveBundleSellingModels(ctx.client, saved.bundleId, top.map(a => a.productId));
    psmIds.push(...root.parentSellingModelIds, ...[...root.componentSellingModelIds.values()].flat());
    keyed = top.flatMap(a => root.parentSellingModelIds.flatMap(rootPsm => (root.componentSellingModelIds.get(a.productId) ?? []).map(childPsm => ({ a, parentId: saved.bundleId, parentPsm: rootPsm, childPsm, rootPsm }))));
    const byParent = new Map<string, ComponentAdjustment[]>();
    for (const a of saved.adjustments.filter(x => x.parentProductId)) byParent.set(a.parentProductId!, [...(byParent.get(a.parentProductId!) ?? []), a]);
    for (const [parentId, adjs] of byParent) {
      const sub = await resolveBundleSellingModels(ctx.client, parentId, adjs.map(a => a.productId));
      psmIds.push(...sub.parentSellingModelIds, ...[...sub.componentSellingModelIds.values()].flat());
      keyed.push(...adjs.flatMap(a => sub.parentSellingModelIds.flatMap(parentPsm => root.parentSellingModelIds.flatMap(rootPsm => (sub.componentSellingModelIds.get(a.productId) ?? []).map(childPsm => ({ a, parentId, parentPsm, childPsm, rootPsm }))))));
    }
  } catch (e) { errors.push(msg(e)); }
  const names = await sellingModelNames(ctx.client, [...new Set(psmIds)]);
  const createRows: BundlePlanRow[] = keyed.map(k => ({
    component: k.a.productName, parent: k.a.parentName ?? details.bundle.name,
    bundleSellingModel: names.get(k.parentPsm) ?? k.parentPsm, componentSellingModel: names.get(k.childPsm) ?? k.childPsm,
    adjustmentType: typeFor(k.a.kind, types) ?? k.a.kind, value: k.a.value, label: describeAdjustment(k.a, details.currency ? `${details.currency} ` : ""),
  }));

  // Existing rows under this root: rows of the components being set (same parent + product), plus rows this card created before.
  // Duplicates are never added: a matching row is ended (older) or deleted (ours / started since yesterday) before the new one.
  const ours = new Set(d.bundles.flatMap(b => b.created?.rowIds ?? []).map(x => x.slice(0, 15)));
  const rowKey = (r: ExistingBundleRow) => componentKey({ productId: r.productId, parentProductId: r.parentProductId && r.parentProductId.slice(0, 15) !== saved.bundleId.slice(0, 15) ? r.parentProductId : null });
  const touched = new Set(saved.adjustments.map(componentKey));
  const yesterday = Date.parse(startOfYesterday());
  const replaceRows = details.existingRows.filter(r => touched.has(rowKey(r)) || ours.has(r.id.slice(0, 15))).map(r => ({
    ...r, action: (ours.has(r.id.slice(0, 15)) || (r.effectiveFrom !== null && Date.parse(r.effectiveFrom.replace(/\+0000$/, "Z")) >= yesterday) ? "delete" : "end") as "delete" | "end",
  }));
  const foreignRecent = replaceRows.filter(r => r.action === "delete" && !ours.has(r.id.slice(0, 15)));
  if (foreignRecent.length) errors.push(`${foreignRecent.length} existing adjustment row(s) for ${details.bundle.name} (${[...new Set(foreignRecent.map(r => r.productName ?? r.productId))].join(", ")}) started in the last day and weren't created by this card, so the app won't remove them. Remove them in Salesforce (Price Adjustment Schedule → Bundle Based Adjustments) and review again.`);

  const level = await bundleLevelPlan(ctx, saved, details.bundle.listPrice, errors);
  const scheduleChanges = schedule && (keyed.length || replaceRows.length) ? [schedule.isActive
    ? `"${schedule.name ?? schedule.id}" is switched off for a few seconds while the rows are written (Salesforce only allows adjustment changes on an inactive schedule), then switched on again.`
    : `"${schedule.name ?? schedule.id}" is switched on after the rows are written.`] : [];
  const design = designBundleSharedProcedure(setup.elements, setup.ref.xml);
  // The design is only built when the shared procedure has to be created; an active one is reused as it is.
  if (!procedure.activeVersion) errors.push(...design.errors);
  const untouched = details.components.filter(c => !saved.adjustments.some(a => componentKey(a) === componentKey(c)));
  const included = includedAdjusted(details.components, saved.adjustments);
  const notes = [
    ...(included.length ? [`${included.map(c => c.name).join(", ")} ${included.length === 1 ? "is" : "are"} "included in the bundle price": Salesforce prices ${included.length === 1 ? "that line" : "those lines"} at 0 and charges only the bundle's own price, so ${included.length === 1 ? "its adjustment has" : "their adjustments have"} no effect on the quote. Price ${included.length === 1 ? "it" : "them"} separately first.`] : []),
    ...(untouched.length && saved.adjustments.length ? [`${untouched.map(c => c.name).join(", ")} ${untouched.length === 1 ? "has" : "have"} no adjustment, so ${untouched.length === 1 ? "it keeps its" : "they keep their"} list price inside ${details.bundle.name}.`] : []),
    ...(level.adjustment ? [`The whole-bundle adjustment is a volume band "quantity 1 and above" on ${details.bundle.name}, in the volume schedule. Salesforce's standard pricing procedure gives the top bundle line no parent or root bundle, so no Bundle Based Adjustment row can price it; its Volume Discount Entries step does. On the quote it shows as "Volume Discount Entries" on the ${details.bundle.name} line, and it is never spread over the components.`] : []),
    ...(saved.adjustments.length ? [`Component adjustments are Bundle Based Adjustment rows in "${schedule?.name ?? "the bundle schedule"}". They change the price of components that are priced separately inside the bundle. They never reduce the bundle's own price: a component "included in the bundle price" is priced at 0 by Salesforce even when its row matches.`] : []),
    ...level.notes,
    `Component adjustments apply when ${details.bundle.name} is the top-level bundle on the quote. If it's sold inside another bundle, Salesforce looks for rows with that other bundle as the root.`,
    bundleElementOf(setup.ref.xml)
      ? "Salesforce's own quote pricing (the org's default procedure) reads these same schedules, so quote lines get the adjusted prices when Salesforce prices the quote. Lines already on a quote change when the quote is repriced."
      : `The org's default pricing procedure (${setup.ref.label ?? setup.ref.apiName}) has no Bundle Discount step, so Salesforce quote pricing won't apply these component rows (and won't price included components at 0) until the default procedure has one, for example the standard Revenue Management default procedure (Setup → Revenue Settings).`,
  ];
  return { d, saved, setup, schedule, details, procedure, design, keyed, createRows, replaceRows, scheduleChanges, errors, notes, types, level };
}

/** POST { bundleId }: what Create would do for the SAVED adjustments (read only). */
export async function previewBundle(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundlePreview> {
  const p = await plan(ctx, requireSfId(body.bundleId, "Bundle"));
  const willCreate = !p.procedure.activeVersion;
  const versionNumber = (p.procedure.latestVersion ?? 0) + 1;
  const lookup = bundleLookupOf(bundleElementOf(p.setup.ref.xml));
  return {
    bundle: { id: p.saved.bundleId, name: p.saved.bundleName },
    summary: [
      ...(p.saved.adjustments.length ? [`${p.createRows.length} adjustment row(s) for ${p.saved.adjustments.length} component(s) of ${p.saved.bundleName} go into the bundle schedule.`] : []),
      ...(p.level.action !== "keep" ? [p.level.label] : []),
      p.replaceRows.length ? `${p.replaceRows.length} existing adjustment row(s) for this bundle are replaced.` : "The bundle has no adjustments in the schedule yet.",
      willCreate ? `${BUNDLE_SHARED_LABEL} is created and activated (version ${versionNumber}).` : `${BUNDLE_SHARED_LABEL} already exists (version ${p.procedure.activeVersion!.number}, active) and is reused. No procedure change.`,
    ],
    schedule: p.schedule, scheduleChanges: p.scheduleChanges, createRows: p.createRows, replaceRows: p.replaceRows,
    lookupTable: lookup.name ?? lookup.apiName,
    procedure: { state: p.procedure, willCreate, versionNumber, steps: outline(p.design), notes: p.design.notes },
    example: bundleBreakdown(p.details.components, p.saved.adjustments), bundleLevel: p.level, notes: p.notes, errors: p.errors,
  };
}

export interface BundleCreateStep { label: string; status: "done" | "warning" | "failed"; detail: string | null }
export interface BundleCreateResult { ok: boolean; error: string | null; steps: BundleCreateStep[]; workspace: BundleWorkspace; created: number; replaced: number; procedureCreated: boolean; procedureVersion: number | null; warnings: string[] }

async function ensureProcedure(ctx: AbpcContext, elements: ReferenceElements, refXml: string, warnings: string[]): Promise<{ created: boolean; version: number | null }> {
  const client = ctx.client;
  const before = await bundleProcedureState(client);
  if (before.activeVersion) return { created: false, version: before.activeVersion.number };
  const versionNumber = (before.latestVersion ?? 0) + 1;
  const design = designBundleSharedProcedure(elements, refXml);
  if (design.errors.length) throw new Error(design.errors.join(" "));
  const header = refXml.slice(0, refXml.indexOf("<versions>"));
  const xml = renderProcedure({
    apiName: BUNDLE_SHARED_API_NAME, label: BUNDLE_SHARED_LABEL, versionNumber, design,
    description: "One bundle pricing procedure for every bundle: each component line gets the adjustment for its product inside its parent and root bundle, read from the org's bundle schedule. No product filter.",
    startDate: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    contextDefinition: tag(header, "contextDefinitions") ?? "RevSalesTransactionContext",
    usageSubtype: tag(header, "usageSubtype") ?? "RevenueCloud",
    processType: tag(header, "processType") ?? "DefaultPricing",
  });
  const zip = new JSZip();
  zip.file("package.xml", `<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${BUNDLE_SHARED_API_NAME}</members><name>ExpressionSetDefinition</name></types><version>${(await latestApiVersion(client)).replace(/^v/, "")}</version></Package>`);
  zip.file(`expressionSetDefinition/${BUNDLE_SHARED_API_NAME}.expressionSetDefinition-meta.xml`, xml);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  if (!started.id) throw new Error("Salesforce didn't accept the deployment request.");
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 180_000 });
  if (!status.success) throw new Error(`Salesforce rejected the bundle pricing procedure: ${status.componentFailures?.map(f => f.problem).join("; ") || status.errorMessage || status.status || "unknown error"}. Nothing else was changed.`);
  const state = await bundleProcedureState(client);
  const [ver] = state.expressionSetId ? await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(state.expressionSetId)}' AND VersionNumber = ${versionNumber} LIMIT 1`).then(r => r.records) : [];
  const versionId = s(ver?.Id);
  let active = ver?.IsActive === true;
  if (!active && versionId) active = (await activateExpressionSetVersion(client, versionId, [], warnings, state.expressionSetId ?? undefined)).status === "Active";
  if (active && state.expressionSetId && versionId) warnings.push(...await deactivateOlderVersions(client, state.expressionSetId, versionId));
  if (!active) warnings.push(`${BUNDLE_SHARED_LABEL} was created but isn't active. Activate it in Salesforce (Setup → Pricing Procedures).`);
  return { created: true, version: versionNumber };
}

/** POST { bundleId, confirm: true, adjustments }: creates the SAVED adjustments in Salesforce (and the procedure if missing). Runs only on the user's click. */
export async function createBundle(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleCreateResult> {
  if (body.confirm !== true) throw new AbpcInputError("Review what will be created and confirm first.", 400);
  const bundleId = requireSfId(body.bundleId, "Bundle");
  const p = await plan(ctx, bundleId);
  if (!sameAdjustments(readAdjustments(body.adjustments), p.saved.adjustments) || !sameLevel(readBundleLevel(body.bundleLevel), p.saved.bundleLevel)) throw new AbpcInputError("The adjustments changed since they were saved. Save them and review again.", 409);
  if (p.errors.length) throw new AbpcInputError(p.errors.join(" "), 422);
  const client = ctx.client;
  const warnings: string[] = [];
  const steps: BundleCreateStep[] = [];
  const step = (label: string, status: BundleCreateStep["status"], detail?: string) => steps.push({ label, status, detail: detail ?? null });
  const scheduleId = p.setup.scheduleId!;
  const scheduleName = p.schedule?.name ?? "the bundle schedule";
  let proc: { created: boolean; version: number | null } = { created: false, version: null };
  const rowIds: string[] = [];
  const toDelete = p.replaceRows.filter(r => r.action === "delete").map(r => r.id);
  const toEnd = p.replaceRows.filter(r => r.action === "end").map(r => ({ Id: r.id, EffectiveTo: startOfYesterday() }));
  let switchedOff = false;
  let error: string | null = null;

  const childWork = p.keyed.length > 0 || toEnd.length > 0 || toDelete.length > 0;
  try {
    if (childWork) await childRows();
  } catch (e) {
    error = msg(e);
    step("Stopped", "failed", error);
  }
  async function childRows() {
    // rowsOnly: the Unified Pricing card writes only the rows; its own procedure reads them, so no reusable procedure is created.
    if (body.rowsOnly !== true) {
      proc = await ensureProcedure(ctx, p.setup.elements, p.setup.ref.xml, warnings);
      step(BUNDLE_SHARED_LABEL, "done", proc.created ? `Version ${proc.version} created and activated.` : `Version ${proc.version} already active, reused.`);
    }

    const now = await scheduleState(client, scheduleId);
    if (now?.isActive) {
      try { await client.updateRecord("PriceAdjustmentSchedule", scheduleId, { IsActive: false }); switchedOff = true; step(`Switch off "${scheduleName}"`, "done", "Adjustment rows can only be changed while the schedule is off."); }
      catch (e) { throw new Error(`"${scheduleName}" couldn't be switched off, which Salesforce needs before adjustments change: ${msg(e)}`); }
    }
    if (toEnd.length) {
      const r = await client.compositeUpdate("BundleBasedAdjustment", toEnd, true);
      if (r.some(x => !x.success)) throw new Error(`The bundle's old adjustments couldn't be ended: ${r.find(x => !x.success)?.errors?.[0]?.message ?? "rejected"}. No new rows were created.`);
      step(`End ${toEnd.length} old adjustment row(s)`, "done");
    }
    if (toDelete.length) {
      const r = await client.compositeDelete(toDelete, true);
      if (r.some(x => !x.success)) throw new Error(`The bundle's earlier rows from this card couldn't be removed: ${r.find(x => !x.success)?.errors?.[0]?.message ?? "rejected"}. No new rows were created.`);
      step(`Remove ${toDelete.length} earlier row(s) from this card`, "done");
    }
    const from = startOfYesterday();
    const rows = p.keyed.map(k => ({
      PriceAdjustmentScheduleId: scheduleId, ProductId: k.a.productId, ParentProductId: k.parentId, RootBundleId: p.saved.bundleId,
      ProductSellingModelId: k.childPsm, ParentProductSellingModelId: k.parentPsm, RootProductSellingModelId: k.rootPsm,
      AdjustmentType: typeFor(k.a.kind, p.types), AdjustmentValue: k.a.value, EffectiveFrom: from,
    }));
    for (let i = 0; i < rows.length; i += 200) {
      const r = await client.compositeCreate("BundleBasedAdjustment", rows.slice(i, i + 200), true);
      // With all-or-none, the valid rows only say "rolled back": report the row that carries the real reason.
      const failed = r.filter(x => !x.success);
      const bad = failed.find(x => !/rolled back because not all records were valid/i.test(x.errors?.[0]?.message ?? "")) ?? failed[0];
      if (bad) throw new Error(`Salesforce rejected the adjustments: ${bad.errors?.[0]?.message ?? "unknown error"}.${toEnd.length || toDelete.length ? " The old rows were already replaced, so create again after fixing this." : ""}`);
      rowIds.push(...r.map(x => String(x.id)));
    }
    if (rowIds.length) step(`Create ${rowIds.length} adjustment row(s) for ${p.saved.bundleName}`, "done");
  }

  if (switchedOff || (childWork && !error && p.schedule?.isActive === false)) {
    try { await client.updateRecord("PriceAdjustmentSchedule", scheduleId, { IsActive: true }); step(`Switch on "${scheduleName}"`, "done"); }
    catch (e) { step(`Switch on "${scheduleName}"`, "failed", msg(e)); warnings.push(`"${scheduleName}" couldn't be switched back on (${msg(e)}). Activate it in Salesforce now, or no bundle gets its adjustments.`); }
  }

  if (!error && childWork) {
    const lookup = bundleLookupOf(bundleElementOf(p.setup.ref.xml));
    const refresh = await refreshTierDecisionTable(client, lookup);
    step(`Refresh the "${lookup.name ?? "bundle"}" lookup table`, refresh.warning ? "warning" : "done", refresh.warning?.replace(/Tier Adjustment Decision Table/g, "Bundle lookup table"));
    if (refresh.warning) warnings.push(refresh.warning.replace(/Tier Adjustment Decision Table/g, "Bundle lookup table"));
  }

  const childOk = !error;
  // The whole-bundle adjustment: one "1 and above" volume band on the bundle product, written (and removed) by the Reusable
  // Volume card's own code, so it shows in that card too and its schedule handling is the same.
  let levelDone: BundleLevelAdjustment | null = p.saved.created?.bundleLevelStore === "bundle" ? null : p.saved.created?.bundleLevel ?? null;
  if (!error && p.level.action === "set" && p.level.adjustment) {
    try {
      const vol = await volumeProductDetails(ctx, p.saved.bundleId);
      const tiers = levelTiers(p.level.adjustment);
      await saveVolumeProduct(ctx, { productId: p.saved.bundleId, prompt: `Whole-bundle adjustment from the Reusable Bundle card: ${describeAdjustment(p.level.adjustment)}`, tiers, sellingModelIds: vol.sellingModels.map(m => m.id) });
      const r = await createVolumeProduct(ctx, { productId: p.saved.bundleId, confirm: true, tiers, rowsOnly: body.rowsOnly === true });
      for (const x of r.steps.filter(x => !/Pricing Procedure/.test(x.label))) step(`Whole bundle — ${x.label}`, x.status, x.detail ?? undefined);
      warnings.push(...r.warnings);
      if (!r.ok) throw new Error(r.error ?? "the volume band wasn't created");
      levelDone = p.level.adjustment;
    } catch (e) { error = `The whole-bundle adjustment couldn't be created: ${msg(e)}`; step("Whole bundle", "failed", error); }
  } else if (!error && p.level.action === "remove") {
    try {
      const pv = await previewRemoveVolumeProduct(ctx, { productId: p.saved.bundleId });
      const r = await removeVolumeProduct(ctx, { productId: p.saved.bundleId, confirm: true, tierIds: pv.rows.map(x => x.id) });
      for (const x of r.steps) step(`Whole bundle — ${x.label}`, x.status, x.detail ?? undefined);
      if (!r.ok) throw new Error(r.error ?? "the volume band wasn't removed");
      levelDone = null;
    } catch (e) { error = `The whole-bundle adjustment couldn't be removed: ${msg(e)}`; step("Whole bundle", "failed", error); }
  }

  // Recorded whenever the component part succeeded, so rows created here are always known as this card's own.
  if (childOk) {
    await bundleSharedStore().update(ctx.orgId, d => {
      const at = new Date().toISOString();
      const rec = d.bundles.find(x => x.bundleId === p.saved.bundleId);
      if (rec) rec.created = { at, by: ctx.username ?? ctx.userId, scheduleId, rowIds: childWork ? rowIds : rec.created?.rowIds ?? [], endedRowIds: toEnd.map(x => x.Id), adjustments: p.saved.adjustments, bundleLevel: levelDone, bundleLevelStore: "volume" };
      if (proc.created && proc.version !== null) d.procedureVersions.push({ versionNumber: proc.version, at, by: ctx.username ?? ctx.userId });
    });
  }
  return { ok: !error, error, steps, workspace: await bundleWorkspace(ctx), created: rowIds.length, replaced: error ? 0 : toEnd.length + toDelete.length, procedureCreated: proc.created, procedureVersion: proc.version, warnings };
}

/** One step of Salesforce's pricing waterfall that changed the line's unit price or applied an adjustment. Every value is what
 *  Salesforce returned for that step (its input price, output price and the adjustment record it matched), never computed here. */
export interface BundleTestStep {
  name: string; elementType: string;
  /** Salesforce's unit price going into the step (its InputUnitPrice), or the previous step's output when it didn't send one. */
  unitPriceBefore: number | null;
  unitPriceAfter: number;
  /** unitPriceAfter − unitPriceBefore. */
  change: number;
  /** The adjustment record Salesforce matched in this step (e.g. Percentage 10.0), or null. */
  adjustmentType: string | null;
  adjustmentValue: string | null;
}
export interface BundleTestLine {
  quoteLineId: string; productName: string; role: "bundle" | "component" | "standalone";
  /** The bundle this line sits in directly (from Salesforce's pricing inputs). */
  parentName: string | null;
  quantity: number | null;
  /** The component's price is included in its bundle's price (Salesforce prices the line at 0). */
  included: boolean | null;
  listPrice: number | null;
  /** Salesforce's waterfall for this line (the org's default procedure — the one quotes use): every step that changed the price. */
  steps: BundleTestStep[];
  /** The Salesforce step that applied this card's adjustment on this line (Volume Discount Entries for the whole bundle, Bundle
   *  Based Adjustment Entries for a component), straight from Salesforce's pricing result; null when none did. */
  applied: BundleTestStep | null;
  /** Salesforce's Bundle Discount step on this line: matched a row or not, and what it changed. */
  bundleStep: { matched: boolean; adjustment: string | null; change: number } | null;
  /** Salesforce's price right after the step that applies this card's adjustment (applied.unitPriceAfter). */
  adjustedBySalesforce: number | null;
  /** Salesforce's final unit price from the waterfall. */
  salesforceUnitPrice: number | null;
  /** The unit price Salesforce saved on the quote line (Place Sales Transaction, the same as Reprice). */
  savedNetUnitPrice: number | null;
  /** What this card's adjustment should give (the app's own arithmetic, shown for comparison only). */
  expectedUnitPrice: number | null;
  expectedNote: string | null;
}
export interface BundleTestResult { success: boolean; error: string | null; note: string; salesforceNote: string | null; procedureApiName: string | null; currency: string | null; lines: BundleTestLine[] }

const roundCents = (x: number) => Math.round(x * 100) / 100;

/**
 * POST { quoteId }: prices the quote with Salesforce and shows what Salesforce returned for every line.
 *   1. Salesforce prices and SAVES the quote (Place Sales Transaction — the same as Reprice on the quote).
 *   2. Salesforce runs the org's default pricing procedure on the quote again in memory and returns its waterfall per line
 *      (list price, then every step that changed the price, with the amount), so the adjustments can be traced.
 * The card's expected price is the app's arithmetic, shown next to Salesforce's values only to compare.
 */
export async function testBundleQuote(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleTestResult> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const setup = await orgSetup(ctx.client);
  const procedureApiName = setup.ref.apiName ?? null;
  if (!procedureApiName) throw new AbpcInputError("The org's default pricing procedure couldn't be found, so the quote can't be priced.", 422);
  const saved = await savePricesOnQuote(ctx.client, quoteId);
  const r = await priceQuoteWithProcedure(ctx.client, { quoteId, procedureApiName });
  const rows = await ctx.client.query<Row>(`SELECT Id, Product2Id, Quantity, NetUnitPrice FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`).then(x => x.records).catch(() => [] as Row[]);
  const byId = new Map(rows.map(x => [String(x.Id).slice(0, 15), x]));
  const names = new Map<string, string>();
  for (const l of r.lines) if (l.productId) names.set(l.productId.slice(0, 15), l.productName);
  const d = await bundleSharedStore().load(ctx.orgId);
  const recOf = (bundleId: string | null) => (bundleId ? d.bundles.find(b => b.created && b.bundleId.slice(0, 15) === bundleId.slice(0, 15)) ?? null : null);
  const id15 = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 15) : null);

  const lines: BundleTestLine[] = r.lines.map(l => {
    const q = byId.get(l.quoteLineId.slice(0, 15));
    const pid = id15(l.productId);
    // Waterfall: list price, then each step's unit price after it; keep the steps that changed it.
    const list = l.listPrice;
    const steps: BundleTestStep[] = [];
    let prev = list;
    let afterBundle: number | null = null, bundleChange = 0;
    let bundleStepRow: BundleTestStep | null = null, volumeStepRow: BundleTestStep | null = null;
    for (const st of l.waterfall) {
      if (st.elementType === "ListPrice") continue;
      const after = n(st.outputs.NetUnitPrice);
      if (after === null) continue;
      const before = n(st.inputs.InputUnitPrice) ?? prev;
      const adj = (st.adjustments ?? [])[0] as Record<string, unknown> | undefined;
      const row: BundleTestStep = {
        name: st.name ?? st.elementType ?? "Step", elementType: st.elementType ?? "",
        unitPriceBefore: before === null ? null : roundCents(before), unitPriceAfter: roundCents(after), change: before === null ? 0 : roundCents(after - before),
        adjustmentType: adj ? s(String(adj.AdjustmentType ?? "")) : null, adjustmentValue: adj ? s(String(adj.AdjustmentValue ?? "")) : null,
      };
      if (Math.abs(row.change) > 0.0001 || row.adjustmentType) steps.push(row);
      if (st.elementType === "BundleDiscount") { afterBundle = after; bundleChange = row.change; bundleStepRow = row; }
      if ((st.elementType === "VolumeDiscount" || st.elementType === "VolumeTierDiscount") && row.adjustmentType && !volumeStepRow) volumeStepRow = row;
      prev = after;
    }
    const inputs = l.bundleDiscount?.inputs ?? {};
    const rootId = id15(inputs.RootBundleId), parentId = id15(inputs.ParentProductId);
    const matchedAdj = l.bundleDiscount?.adjustments?.[0] as Record<string, unknown> | undefined;
    const bundleStep = l.bundleDiscount ? {
      matched: l.bundleDiscount.matched,
      adjustment: matchedAdj ? `${String(matchedAdj.AdjustmentType ?? "")} ${String(matchedAdj.AdjustmentValue ?? "")}`.trim() : null,
      change: bundleChange,
    } : null;

    let expectedUnitPrice: number | null = null, expectedNote: string | null = null, adjustedBySalesforce: number | null = null;
    let applied: BundleTestStep | null = null;
    // A component line, or a sub-bundle line inside the top bundle (it has a parent): priced by the component adjustments.
    if ((l.role === "component" || parentId) && rootId) {
      const rec = recOf(rootId);
      const a = rec?.created?.adjustments.find(x => x.productId.slice(0, 15) === pid && (x.parentProductId ?? rec.bundleId).slice(0, 15) === parentId);
      if (rec && a) {
        expectedNote = `inside ${a.parentName ?? rec.bundleName}: ${describeAdjustment(a)}`;
        if (l.includedInBundlePrice) { expectedUnitPrice = 0; expectedNote += " — included in the bundle price, so Salesforce prices it at 0"; }
        else if (list !== null) expectedUnitPrice = componentPrice(list, a);
        adjustedBySalesforce = l.includedInBundlePrice ? l.netUnitPrice : afterBundle ?? list;
        applied = bundleStepRow;
      }
    } else if (l.role === "bundle") {
      const rec = recOf(l.productId);
      const lvl = rec?.created?.bundleLevel ?? null;
      if (rec && lvl) {
        const asRow = rec.created?.bundleLevelStore === "bundle";
        expectedNote = `whole bundle: ${describeAdjustment(lvl)} (${asRow ? "saved as a Bundle Based Adjustment row on the bundle, which Salesforce doesn't apply to the bundle line — Create again to move it to a volume band" : "volume band, quantity 1 and above"})`;
        if (list !== null) expectedUnitPrice = asRow ? list : componentPrice(list, lvl);
        applied = asRow ? null : volumeStepRow;
        adjustedBySalesforce = applied?.unitPriceAfter ?? list;
      }
    }
    if (!applied) applied = l.role === "bundle" ? volumeStepRow : bundleStepRow && (bundleStepRow.adjustmentType || Math.abs(bundleStepRow.change) > 0.0001) ? bundleStepRow : null;
    return {
      quoteLineId: l.quoteLineId, productName: l.productName, role: l.role, applied,
      parentName: parentId ? names.get(parentId) ?? null : null, quantity: n(q?.Quantity), included: l.includedInBundlePrice,
      listPrice: list, steps, bundleStep, adjustedBySalesforce, salesforceUnitPrice: l.netUnitPrice, savedNetUnitPrice: n(q?.NetUnitPrice),
      expectedUnitPrice, expectedNote,
    };
  });
  const salesforceNote = saved.ok
    ? `Salesforce priced and saved the quote (${saved.message.replace(/\.$/, "")}), then returned the waterfall of the org's default pricing procedure (${procedureApiName}) — the procedure quotes use.`
    : `Salesforce couldn't save the quote's prices (${saved.message}). The waterfall below is still Salesforce's own pricing run.`;
  const currency = await resolveQuoteCurrency(ctx.client, quoteId).catch(() => null);
  return { success: r.success, error: r.error ?? null, note: r.note, salesforceNote, procedureApiName, currency, lines };
}
