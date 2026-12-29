/**
 * Reusable Tier Based Pricing, driven from the app: per product, the user's prompt is read into tiers (interpret.ts), the
 * user edits and SAVES them, reviews what will be created, and only when the user clicks Create the app:
 *   1. makes the org's tier schedule (the one the org's default Tier Discount step reads) use the Slab method and be active;
 *   2. replaces the product's tiers in that schedule (one tier row per tier per selling model);
 *   3. refreshes the tier lookup table so Salesforce sees the new rows;
 *   4. creates the ONE Reusable Tier Based Pricing Procedure (its own expression set) if it has no active version yet.
 * The org's default pricing procedure is read for element settings only and never changed, so Salesforce's own quote
 * pricing keeps using it, and its Tier Discount step reads the same schedule.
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
import { resolveTierType } from "@/lib/pricing-rules/tier-based/create/nativeRecords";
import { refreshTierDecisionTable } from "@/lib/pricing-rules/tier-based/create/decisionTableRefresh";
import { TIER_SHARED_API_NAME, TIER_SHARED_LABEL, designTierSharedProcedure, tierLookupOf, tierScheduleIdOf } from "../design";
import { OPEN_UPPER, describeTier, priceFitErrors, readTiers, slabPrice, tierNotes, validateTiers } from "../tiers";
import { productDetails, type ExistingTier, type ProductDetails } from "./interpret";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { tierSharedStore, type TierProduct, type TierSharedData } from "./store";
import { checkConfirmedIds, removeScheduleRows, type RemovePreview, type RemoveRowsResult } from "./removeRows";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;
const todayStart = () => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
const FAR_END = "2099-12-31T00:00:00.000Z";

export interface TierProcedureState {
  apiName: string;
  label: string;
  expressionSetId: string | null;
  activeVersion: { id: string; number: number } | null;
  latestVersion: number | null;
  versions: { number: number; active: boolean }[];
  url: string | null;
}
export interface TierScheduleState { id: string; /** The default procedure points at this schedule, but it isn't in Salesforce (deleted). */ missing: boolean; name: string | null; adjustmentMethod: string | null; isActive: boolean | null; url: string }
export interface TierWorkspace {
  procedure: TierProcedureState;
  schedule: TierScheduleState | null;
  defaultProcedure: string | null;
  /** The org's default currency (for showing prices). */
  currency: string | null;
  products: TierProduct[];
}

export async function tierProcedureState(client: SalesforceClient): Promise<TierProcedureState> {
  const [es] = await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${TIER_SHARED_API_NAME}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  const id = s(es?.Id);
  const versions = id ? await client.query<Row>(`SELECT Id, VersionNumber, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(id)}' ORDER BY VersionNumber DESC`).then(r => r.records).catch(() => [] as Row[]) : [];
  const active = versions.find(v => v.IsActive === true);
  return {
    apiName: TIER_SHARED_API_NAME, label: TIER_SHARED_LABEL, expressionSetId: id,
    activeVersion: active ? { id: String(active.Id), number: Number(active.VersionNumber) } : null,
    latestVersion: versions.length ? Number(versions[0].VersionNumber) : null,
    versions: versions.map(v => ({ number: Number(v.VersionNumber), active: v.IsActive === true })),
    url: id ? buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", id) : null,
  };
}

async function scheduleState(client: SalesforceClient, id: string | null): Promise<TierScheduleState | null> {
  if (!id) return null;
  const rows = await client.query<Row>(`SELECT Id, Name, AdjustmentMethod, IsActive FROM PriceAdjustmentSchedule WHERE Id = '${soqlEscape(id)}' LIMIT 1`).then(x => x.records).catch(() => null);
  // null = couldn't read; [] = the schedule isn't in Salesforce (deleted).
  const r = rows?.[0];
  const missing = rows !== null && !r;
  return { id, missing, name: s(r?.Name), adjustmentMethod: s(r?.AdjustmentMethod), isActive: typeof r?.IsActive === "boolean" ? r.IsActive : null, url: buildSalesforceRecordUrl(client.instanceUrl, "PriceAdjustmentSchedule", id) };
}

/** The org's default procedure, read once per request: element settings, the tier schedule and its lookup table. */
async function orgSetup(client: SalesforceClient): Promise<{ ref: Awaited<ReturnType<typeof reference>>; elements: ReferenceElements; scheduleId: string | null }> {
  const ref = await reference(client);
  const elements = readReference(ref.xml);
  return { ref, elements, scheduleId: tierScheduleIdOf(elements) };
}

/** GET: the reusable procedure, the tier schedule, and the products saved in this card (read only). */
export async function tierWorkspace(ctx: AbpcContext): Promise<TierWorkspace> {
  const [d, procedure, setup, currency] = await Promise.all([
    tierSharedStore().load(ctx.orgId), tierProcedureState(ctx.client), orgSetup(ctx.client).catch(() => null),
    resolveQuoteCurrency(ctx.client, null).catch(() => null),
  ]);
  return { procedure, schedule: await scheduleState(ctx.client, setup?.scheduleId ?? null), defaultProcedure: setup?.ref.apiName ?? null, currency, products: d.products };
}

/** GET ?productId=: a product's selling models, list prices and the tiers it already has in the tier schedule (read only). */
export async function tierProductDetails(ctx: AbpcContext, productId: string): Promise<ProductDetails> {
  const setup = await orgSetup(ctx.client);
  return productDetails(ctx, productId, setup.scheduleId);
}

/** POST { productId, prompt, sellingModelIds, tiers }: saves the product's tiers in the app (nothing in Salesforce changes). */
export async function saveTierProduct(ctx: AbpcContext, body: Record<string, unknown>): Promise<TierWorkspace> {
  const productId = requireSfId(body.productId, "Product");
  const tiers = readTiers(body.tiers);
  const errors = validateTiers(tiers);
  if (errors.length) throw new AbpcInputError(errors.join(" "), 422);
  const details = await productDetails(ctx, productId, null);
  const wanted = new Set(Array.isArray(body.sellingModelIds) ? body.sellingModelIds.filter((x): x is string => typeof x === "string") : []);
  const sellingModels = details.sellingModels.filter(m => wanted.has(m.id)).map(({ id, name, type }) => ({ id, name, type }));
  if (!details.sellingModels.length) throw new AbpcInputError(`${details.product.name} has no selling model in Salesforce. Tiers are stored per selling model, so add one to the product first.`, 422);
  if (!sellingModels.length) throw new AbpcInputError("Choose at least one selling model.", 422);
  const prompt = typeof body.prompt === "string" ? body.prompt.slice(0, 4000) : "";
  await tierSharedStore().update(ctx.orgId, d => {
    const now = new Date().toISOString();
    const i = d.products.findIndex(p => p.productId.slice(0, 15) === productId.slice(0, 15));
    const rec: TierProduct = { productId: details.product.id, productName: details.product.name, prompt, sellingModels, tiers, updatedAt: now, created: i >= 0 ? d.products[i].created : null };
    if (i >= 0) d.products[i] = rec; else d.products.unshift(rec);
  });
  return tierWorkspace(ctx);
}

/** The product's tier rows still in effect in the tier schedule (every selling model, whoever created them). */
async function removalPlan(ctx: AbpcContext, productId: string) {
  const setup = await orgSetup(ctx.client);
  if (!setup.scheduleId) throw new AbpcInputError("The org's default pricing procedure has no tier schedule, so there are no tier rows to remove.", 422);
  const [schedule, details] = await Promise.all([scheduleState(ctx.client, setup.scheduleId), productDetails(ctx, productId, setup.scheduleId)]);
  return { setup, schedule, details, rows: details.existingTiers };
}

/** POST { productId }: what Remove would delete from Salesforce (read only). */
export async function previewRemoveTierProduct(ctx: AbpcContext, body: Record<string, unknown>): Promise<RemovePreview> {
  const p = await removalPlan(ctx, requireSfId(body.productId, "Product"));
  const sched = p.schedule?.name ?? "the tier schedule";
  return {
    product: { id: p.details.product.id, name: p.details.product.name }, scheduleName: p.schedule?.name ?? null, rows: p.rows,
    summary: p.rows.length ? [
      `${p.rows.length} tier row(s) for ${p.details.product.name} are deleted from "${sched}" (every selling model). After that, no pricing procedure can give this product tier pricing.`,
      `"${sched}" is switched off for a few seconds while the rows are deleted (Salesforce requires it), then switched on again, and the tier lookup table is refreshed.`,
      `${TIER_SHARED_LABEL} itself stays: other products still use it.`,
      "Quote lines that are already priced keep their old price until the quote is repriced.",
    ] : [`${p.details.product.name} has no tier rows in "${sched}", so nothing in Salesforce changes. It is only taken off this list.`],
  };
}

export interface TierRemoveResult extends RemoveRowsResult { workspace: TierWorkspace }

/** POST { productId, confirm: true, tierIds }: deletes the product's tier rows from Salesforce (the ids the user reviewed),
 *  then takes it off this card's list. Runs only on the user's click. */
export async function removeTierProduct(ctx: AbpcContext, body: Record<string, unknown>): Promise<TierRemoveResult> {
  if (body.confirm !== true) throw new AbpcInputError("Review what will be removed and confirm first.", 400);
  const productId = requireSfId(body.productId, "Product");
  const p = await removalPlan(ctx, productId);
  checkConfirmedIds(body.tierIds, p.rows);
  const r = await removeScheduleRows(ctx.client, {
    scheduleId: p.setup.scheduleId!, scheduleName: p.schedule?.name ?? "the tier schedule", scheduleActive: p.schedule?.isActive ?? null,
    rowIds: p.rows.map(x => x.id), lookup: tierLookupOf(p.setup.elements), rowWord: "Tier",
  });
  if (r.ok) await tierSharedStore().update(ctx.orgId, d => { d.products = d.products.filter(x => x.productId.slice(0, 15) !== productId.slice(0, 15)); });
  return { ...r, workspace: await tierWorkspace(ctx) };
}

const savedProduct = (d: TierSharedData, productId: string) => {
  const p = d.products.find(x => x.productId.slice(0, 15) === productId.slice(0, 15));
  if (!p) throw new AbpcInputError("Save the product's tiers first.", 422);
  return p;
};

export interface TierPlanRow { sellingModel: string; from: number; to: number | null; tierType: string; value: number; label: string }
export interface TierPreview {
  product: { id: string; name: string };
  summary: string[];
  schedule: TierScheduleState | null;
  /** Changes to the tier schedule itself (method and active flag), in plain words. */
  scheduleChanges: string[];
  createRows: TierPlanRow[];
  replaceRows: (ExistingTier & { action: "delete" | "end" })[];
  lookupTable: string | null;
  procedure: { state: TierProcedureState; willCreate: boolean; versionNumber: number; steps: { sequence: string; label: string; element: string; why: string }[]; notes: string[] };
  example: { sellingModel: string; listPrice: number; quantity: number; result: ReturnType<typeof slabPrice> } | null;
  notes: string[];
  errors: string[];
}

async function tierTypeValues(client: SalesforceClient): Promise<string[]> {
  const d = await client.describeObject("PriceAdjustmentTier").catch(() => null);
  return (d?.fields.find(f => f.name === "TierType")?.picklistValues ?? []).filter(v => v.active).map(v => v.value);
}

async function plan(ctx: AbpcContext, productId: string) {
  const d = await tierSharedStore().load(ctx.orgId);
  const saved = savedProduct(d, productId);
  const setup = await orgSetup(ctx.client);
  const [schedule, details, procedure, types] = await Promise.all([
    scheduleState(ctx.client, setup.scheduleId), productDetails(ctx, saved.productId, setup.scheduleId), tierProcedureState(ctx.client), tierTypeValues(ctx.client),
  ]);
  const errors = [...validateTiers(saved.tiers)];
  if (!setup.scheduleId || !schedule) errors.push("The org's default pricing procedure has no tier schedule, so there's nowhere to put the tiers.");
  if (schedule?.missing) errors.push(`The tier schedule the org's default pricing procedure uses ("Standard Tier Based Adjustment", ${schedule.id}) was deleted in Salesforce, so no tier pricing can work on any product. Restore it from the Recycle Bin in Salesforce (it keeps the same Id, so both pricing procedures work again), then review again.`);
  const models = saved.sellingModels.filter(m => details.sellingModels.some(x => x.id === m.id));
  if (models.length < saved.sellingModels.length) errors.push("A saved selling model is no longer on the product. Choose the selling models again and save.");
  if (!models.length) errors.push("No selling model is chosen for the tiers.");
  const createRows: TierPlanRow[] = models.flatMap(m => [...saved.tiers].sort((a, b) => a.from - b.from).map(t => ({
    sellingModel: m.name, from: t.from, to: t.to, tierType: resolveTierType(t.kind, types), value: t.value, label: describeTier(t),
  })));
  const chosen = new Set(models.map(m => m.id));
  const ours = new Set(d.products.flatMap(p => p.created?.tierIds ?? []).map(id => id.slice(0, 15)));
  const today = todayStart();
  const replaceRows = details.existingTiers.filter(t => t.sellingModelId && chosen.has(t.sellingModelId)).map(t => ({
    ...t, action: (ours.has(t.id.slice(0, 15)) || (t.effectiveFrom !== null && Date.parse(t.effectiveFrom.replace(/\+0000$/, "Z")) >= Date.parse(today)) ? "delete" : "end") as "delete" | "end",
  }));
  const foreignSameDay = replaceRows.filter(t => t.action === "delete" && !ours.has(t.id.slice(0, 15)));
  if (foreignSameDay.length) errors.push(`${foreignSameDay.length} existing tier row(s) for this product start today and weren't created by this card, so the app won't remove them. Remove them in Salesforce (Price Adjustment Schedule → Tiers) and review again.`);
  const scheduleChanges: string[] = [];
  if (schedule && schedule.adjustmentMethod !== "Slab") scheduleChanges.push(`Set "${schedule.name ?? schedule.id}" Adjustment Method from ${schedule.adjustmentMethod ?? "empty"} to Slab, so each unit is priced by the tier it falls in. This applies to every product's tiers in this schedule.`);
  if (schedule) scheduleChanges.push(schedule.isActive ? `"${schedule.name ?? schedule.id}" is switched off for a few seconds while the tiers are written (Salesforce only allows tier changes on an inactive schedule), then switched on again.` : `"${schedule.name ?? schedule.id}" is switched on after the tiers are written.`);
  const design = designTierSharedProcedure(setup.elements);
  errors.push(...design.errors);
  const priced = details.sellingModels.find(m => chosen.has(m.id) && (m.listPrice ?? 0) > 0);
  const sorted = [...saved.tiers].sort((a, b) => a.from - b.from);
  const lastFrom = sorted.length ? sorted[sorted.length - 1].from : 1;
  const exampleQty = Math.max(lastFrom + 4, 5);
  const zero = details.sellingModels.filter(m => chosen.has(m.id) && (m.listPrice ?? 0) <= 0);
  errors.push(...priceFitErrors(saved.tiers, details.sellingModels.filter(m => chosen.has(m.id)), details.sellingModels.find(m => m.currency)?.currency === "INR" ? "₹" : ""));
  const notes = [
    ...tierNotes(saved.tiers),
    ...(zero.length ? [`${zero.map(m => m.name).join(", ")} has no list price above 0 in the standard price book, so %/amount tiers change nothing on those lines.`] : []),
    "Salesforce's own quote pricing (the org's default procedure) reads this same tier schedule, so quote lines get the tier price when Salesforce prices the quote. Lines already on a quote change when the quote is repriced.",
  ];
  return {
    d, saved, setup, schedule, details, procedure, design, createRows, replaceRows, scheduleChanges, errors, notes,
    example: priced ? { sellingModel: priced.name, listPrice: priced.listPrice!, quantity: exampleQty, result: slabPrice(priced.listPrice!, exampleQty, saved.tiers) } : null,
  };
}

/** POST { productId }: what Create would do for the SAVED tiers (read only). */
export async function previewTierProduct(ctx: AbpcContext, body: Record<string, unknown>): Promise<TierPreview> {
  const p = await plan(ctx, requireSfId(body.productId, "Product"));
  const willCreate = !p.procedure.activeVersion;
  const versionNumber = (p.procedure.latestVersion ?? 0) + 1;
  const lookup = tierLookupOf(p.setup.elements);
  return {
    product: { id: p.saved.productId, name: p.saved.productName },
    summary: [
      `${p.createRows.length} tier row(s) for ${p.saved.productName} (${p.saved.sellingModels.map(m => m.name).join(", ")}) go into the tier schedule.`,
      p.replaceRows.length ? `${p.replaceRows.length} existing tier row(s) for this product are replaced.` : "The product has no tiers in the schedule yet.",
      willCreate ? `${TIER_SHARED_LABEL} is created and activated (version ${versionNumber}).` : `${TIER_SHARED_LABEL} already exists (version ${p.procedure.activeVersion!.number}, active) and is reused. No procedure change.`,
    ],
    schedule: p.schedule, scheduleChanges: p.scheduleChanges, createRows: p.createRows, replaceRows: p.replaceRows,
    lookupTable: lookup.name ?? lookup.apiName,
    procedure: { state: p.procedure, willCreate, versionNumber, steps: outline(p.design), notes: p.design.notes },
    example: p.example, notes: p.notes, errors: p.errors,
  };
}

export interface TierCreateStep { label: string; status: "done" | "warning" | "failed"; detail: string | null }
export interface TierCreateResult { ok: boolean; error: string | null; steps: TierCreateStep[]; workspace: TierWorkspace; created: number; replaced: number; procedureCreated: boolean; procedureVersion: number | null; warnings: string[] }

/** Creates the procedure (if needed) first, so a failure there leaves the product's tiers untouched. */
async function ensureProcedure(ctx: AbpcContext, elements: ReferenceElements, refXml: string, warnings: string[]): Promise<{ created: boolean; version: number | null }> {
  const client = ctx.client;
  const before = await tierProcedureState(client);
  if (before.activeVersion) return { created: false, version: before.activeVersion.number };
  const versionNumber = (before.latestVersion ?? 0) + 1;
  const design = designTierSharedProcedure(elements);
  if (design.errors.length) throw new AbpcInputError(design.errors.join(" "), 422);
  const header = refXml.slice(0, refXml.indexOf("<versions>"));
  const xml = renderProcedure({
    apiName: TIER_SHARED_API_NAME, label: TIER_SHARED_LABEL, versionNumber, design,
    description: "One tier (slab) pricing procedure for every product: each unit is priced by its quantity tier, read from the org's tier schedule for the line's own product and selling model. No product filter.",
    startDate: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    contextDefinition: tag(header, "contextDefinitions") ?? "RevSalesTransactionContext",
    usageSubtype: tag(header, "usageSubtype") ?? "RevenueCloud",
    processType: tag(header, "processType") ?? "DefaultPricing",
  });
  const zip = new JSZip();
  zip.file("package.xml", `<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${TIER_SHARED_API_NAME}</members><name>ExpressionSetDefinition</name></types><version>${(await latestApiVersion(client)).replace(/^v/, "")}</version></Package>`);
  zip.file(`expressionSetDefinition/${TIER_SHARED_API_NAME}.expressionSetDefinition-meta.xml`, xml);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  if (!started.id) throw new AbpcInputError("Salesforce didn't accept the deployment request.", 502);
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 180_000 });
  if (!status.success) throw new AbpcInputError(`Salesforce rejected the tier pricing procedure: ${status.componentFailures?.map(f => f.problem).join("; ") || status.errorMessage || status.status || "unknown error"}. Nothing else was changed.`, 422);
  const state = await tierProcedureState(client);
  const [ver] = state.expressionSetId ? await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(state.expressionSetId)}' AND VersionNumber = ${versionNumber} LIMIT 1`).then(r => r.records) : [];
  const versionId = s(ver?.Id);
  let active = ver?.IsActive === true;
  if (!active && versionId) active = (await activateExpressionSetVersion(client, versionId, [], warnings, state.expressionSetId ?? undefined)).status === "Active";
  if (active && state.expressionSetId && versionId) warnings.push(...await deactivateOlderVersions(client, state.expressionSetId, versionId));
  if (!active) warnings.push(`${TIER_SHARED_LABEL} was created but isn't active. Activate it in Salesforce (Setup → Pricing Procedures).`);
  return { created: true, version: versionNumber };
}

/** POST { productId, confirm: true, tiers }: creates the SAVED tiers in Salesforce (and the procedure if missing). Runs only on the user's click.
 *  Salesforce doesn't allow tier rows to be added, changed or removed while their schedule is active, so the schedule is
 *  switched off, the tiers are replaced, and it is switched on again — also when a step fails, so pricing never stays off. */
export async function createTierProduct(ctx: AbpcContext, body: Record<string, unknown>): Promise<TierCreateResult> {
  if (body.confirm !== true) throw new AbpcInputError("Review what will be created and confirm first.", 400);
  const productId = requireSfId(body.productId, "Product");
  const p = await plan(ctx, productId);
  const sent = readTiers(body.tiers);
  if (JSON.stringify(sent) !== JSON.stringify([...p.saved.tiers].sort((a, b) => a.from - b.from))) throw new AbpcInputError("The tiers changed since they were saved. Save them and review again.", 409);
  if (p.errors.length) throw new AbpcInputError(p.errors.join(" "), 422);
  const client = ctx.client;
  const warnings: string[] = [];
  const steps: TierCreateStep[] = [];
  const step = (label: string, status: TierCreateStep["status"], detail?: string) => steps.push({ label, status, detail: detail ?? null });
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const scheduleId = p.setup.scheduleId!;
  const scheduleName = p.schedule?.name ?? "the tier schedule";
  let proc: { created: boolean; version: number | null } = { created: false, version: null };
  const tierIds: string[] = [];
  const toDelete = p.replaceRows.filter(t => t.action === "delete").map(t => t.id);
  const toEnd = p.replaceRows.filter(t => t.action === "end").map(t => ({ Id: t.id, EffectiveTo: todayStart() }));
  let switchedOff = false;
  let error: string | null = null;

  try {
    // 1. The reusable procedure (only if it has no active version yet).
    // rowsOnly: the Unified Pricing card writes only the rows; its own procedure reads them, so no reusable procedure is created.
    if (body.rowsOnly !== true) {
      proc = await ensureProcedure(ctx, p.setup.elements, p.setup.ref.xml, warnings);
      step(TIER_SHARED_LABEL, "done", proc.created ? `Version ${proc.version} created and activated.` : `Version ${proc.version} already active, reused.`);
    }

    // 2. Switch the schedule off (read fresh: an earlier attempt may have switched it on).
    const now = await scheduleState(client, scheduleId);
    if (now?.isActive) {
      try {
        await client.updateRecord("PriceAdjustmentSchedule", scheduleId, { IsActive: false });
        switchedOff = true;
        step(`Switch off "${scheduleName}"`, "done", "Tier rows can only be changed while the schedule is off.");
      } catch (e) { throw new Error(`"${scheduleName}" couldn't be switched off, which Salesforce needs before tiers change: ${msg(e)}`); }
    }

    // 3. Slab: each unit priced by the tier it falls in.
    if (now && now.adjustmentMethod !== "Slab") {
      try { await client.updateRecord("PriceAdjustmentSchedule", scheduleId, { AdjustmentMethod: "Slab" }); step("Adjustment Method → Slab", "done"); }
      catch (e) {
        step("Adjustment Method → Slab", "warning", msg(e));
        warnings.push(`Salesforce didn't let the app set "${scheduleName}" to Slab (${msg(e)}). Set it in Salesforce, or each line is priced at the single tier its whole quantity falls in.`);
      }
    }

    // 4. Replace the product's tiers for the chosen selling models.
    if (toEnd.length) {
      const r = await client.compositeUpdate("PriceAdjustmentTier", toEnd, true);
      if (r.some(x => !x.success)) throw new Error(`The product's old tiers couldn't be ended: ${r.find(x => !x.success)?.errors?.[0]?.message ?? "rejected"}. No new tiers were created.`);
      step(`End ${toEnd.length} old tier row(s)`, "done");
    }
    if (toDelete.length) {
      const r = await client.compositeDelete(toDelete, true);
      if (r.some(x => !x.success)) throw new Error(`The product's earlier tiers from this card couldn't be removed: ${r.find(x => !x.success)?.errors?.[0]?.message ?? "rejected"}. No new tiers were created.`);
      step(`Remove ${toDelete.length} earlier tier row(s) from this card`, "done");
    }
    const types = await tierTypeValues(client);
    const rows = p.saved.sellingModels.flatMap(m => [...p.saved.tiers].sort((a, b) => a.from - b.from).map(t => ({
      PriceAdjustmentScheduleId: scheduleId, Product2Id: p.saved.productId, ProductSellingModelId: m.id,
      LowerBound: t.from, UpperBound: t.to ?? OPEN_UPPER, TierType: resolveTierType(t.kind, types), TierValue: t.value,
      EffectiveFrom: todayStart(), EffectiveTo: FAR_END,
    })));
    for (let i = 0; i < rows.length; i += 200) {
      const r = await client.compositeCreate("PriceAdjustmentTier", rows.slice(i, i + 200), true);
      const bad = r.find(x => !x.success);
      if (bad) throw new Error(`Salesforce rejected the tiers: ${bad.errors?.[0]?.message ?? "unknown error"}.${toEnd.length || toDelete.length ? " The old tiers were already replaced, so create again after fixing this." : ""}`);
      tierIds.push(...r.map(x => String(x.id)));
    }
    step(`Create ${tierIds.length} tier row(s) for ${p.saved.productName}`, "done");
  } catch (e) {
    error = msg(e);
    step("Stopped", "failed", error);
  }

  // 5. Switch the schedule on: always after switching it off (so pricing never stays off), and after a successful first create.
  if (switchedOff || (!error && p.schedule?.isActive === false)) {
    try { await client.updateRecord("PriceAdjustmentSchedule", scheduleId, { IsActive: true }); step(`Switch on "${scheduleName}"`, "done"); }
    catch (e) {
      step(`Switch on "${scheduleName}"`, "failed", msg(e));
      warnings.push(`"${scheduleName}" couldn't be switched back on (${msg(e)}). Activate it in Salesforce now, or no product gets tier prices.`);
    }
  }

  // 6. Salesforce reads tiers through a lookup table that must be refreshed to see new rows.
  if (!error) {
    const lookup = tierLookupOf(p.setup.elements);
    const refresh = await refreshTierDecisionTable(client, lookup);
    step(`Refresh the "${lookup.name ?? "tier"}" lookup table`, refresh.warning ? "warning" : "done", refresh.warning);
    if (refresh.warning) warnings.push(refresh.warning);
    await tierSharedStore().update(ctx.orgId, d => {
      const at = new Date().toISOString();
      const rec = d.products.find(x => x.productId === p.saved.productId);
      if (rec) rec.created = { at, by: ctx.username ?? ctx.userId, scheduleId, tierIds, endedTierIds: toEnd.map(x => x.Id), tiers: p.saved.tiers, sellingModelIds: p.saved.sellingModels.map(m => m.id) };
      if (proc.created && proc.version !== null) d.procedureVersions.push({ versionNumber: proc.version, at, by: ctx.username ?? ctx.userId });
    });
  }
  return { ok: !error, error, steps, workspace: await tierWorkspace(ctx), created: tierIds.length, replaced: error ? 0 : toEnd.length + toDelete.length, procedureCreated: proc.created, procedureVersion: proc.version, warnings };
}

export interface TierTestLine {
  quoteLineId: string;
  productName: string;
  quantity: number | null;
  listPrice: number | null;
  /** From this card's saved tiers (null when the product has no tiers here). */
  expectedUnitPrice: number | null;
  /** This procedure's result (in memory). */
  netUnitPrice: number | null;
  netTotalPrice: number | null;
  /** What the quote line has saved now (Salesforce's own pricing). */
  savedNetUnitPrice: number | null;
}

/** POST { quoteId }: prices a quote in memory with the reusable procedure (nothing on the quote is saved). */
export async function testTierQuote(ctx: AbpcContext, body: Record<string, unknown>): Promise<{ success: boolean; error: string | null; note: string; currency: string | null; lines: TierTestLine[] }> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const state = await tierProcedureState(ctx.client);
  if (!state.activeVersion) throw new AbpcInputError("Create the procedure first (Create on a product does it).", 422);
  const r = await priceQuoteWithProcedure(ctx.client, { quoteId, procedureApiName: TIER_SHARED_API_NAME });
  const rows = await ctx.client.query<Row>(`SELECT Id, Product2Id, ProductSellingModelId, Quantity, NetUnitPrice FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`).then(x => x.records).catch(() => [] as Row[]);
  const byId = new Map(rows.map(x => [String(x.Id), x]));
  const d = await tierSharedStore().load(ctx.orgId);
  const lines = r.lines.map(l => {
    const q = byId.get(l.quoteLineId);
    const qty = n(q?.Quantity);
    const prod = d.products.find(p => p.created && p.productId.slice(0, 15) === String(q?.Product2Id ?? "").slice(0, 15) && p.created.sellingModelIds.includes(String(q?.ProductSellingModelId ?? "")));
    const expected = prod && l.listPrice !== null && qty ? slabPrice(l.listPrice, qty, prod.created!.tiers).averageUnitPrice : null;
    return { quoteLineId: l.quoteLineId, productName: l.productName, quantity: qty, listPrice: l.listPrice, expectedUnitPrice: expected, netUnitPrice: l.netUnitPrice, netTotalPrice: l.netTotalPrice, savedNetUnitPrice: n(q?.NetUnitPrice) };
  });
  // The quote's currency, else the org's (single-currency orgs have no currency field: the org's locale decides).
  const currency = await resolveQuoteCurrency(ctx.client, quoteId).catch(() => null);
  return { success: r.success, error: r.error ?? null, note: r.note, currency, lines };
}

