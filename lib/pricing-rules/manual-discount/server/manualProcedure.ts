/**
 * Reusable Manual Discount Pricing Procedure, driven from the app: the user's prompt is read into settings (interpret.ts),
 * the user edits and SAVES them here, previews the steps, and only then the app creates the procedure (or its next
 * version) in Salesforce and activates it. Preview and create always use the saved settings. Its own expression set,
 * separate from every other procedure; the org's default pricing procedure is read for element settings only, never
 * changed, and a name already used by a procedure this card didn't create is refused.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { activateExpressionSetVersion } from "@/lib/pricing-rules/attribute-based/create/activation";
import { priceQuoteWithProcedure } from "@/lib/pricing-rules/bundle-based/create/quotePricingTest";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { outline, readReference, renderProcedure } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { deactivateOlderVersions, reference } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";
import { AbpcInputError, requireSfId, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { MANUAL_API_NAME, designManualDiscountProcedure } from "../design";
import { apiNameFor, describeSettings, readSettings, sameSettings, validateSettings, type ManualDiscountSettings } from "../settings";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { manualStore, type ManualData, type ManualDeployment } from "./store";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;

export interface ManualProcedureState {
  apiName: string;
  label: string;
  expressionSetId: string | null;
  activeVersion: { id: string; number: number } | null;
  latestVersion: number | null;
  versions: { number: number; active: boolean }[];
  url: string | null;
  /** The org's default pricing procedure (the one Salesforce's own quote repricing uses). */
  defaultProcedure: string | null;
}

export interface ManualWorkspace {
  prompt: string;
  settings: ManualDiscountSettings | null;
  updatedAt: string | null;
  deployed: ManualDeployment | null;
  /** The procedure the saved settings point at (or the last one created), as it is in Salesforce. Null when nothing is saved yet. */
  state: ManualProcedureState | null;
}

export interface ManualPreview {
  apiName: string;
  label: string;
  versionNumber: number;
  summary: string;
  reference: { apiName: string; label: string | null; url: string | null };
  settings: ManualDiscountSettings;
  steps: { sequence: string; label: string; element: string; why: string }[];
  notes: string[];
  errors: string[];
  state: ManualProcedureState;
}

async function defaultProcedureName(client: SalesforceClient): Promise<string | null> {
  try {
    const [recipe] = (await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1")).records;
    const defId = s(recipe?.DefaultPricingProcedureId);
    if (defId) return s((await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(defId)}'`)).records[0]?.DeveloperName);
  } catch { /* not readable: shown as unknown */ }
  return null;
}

/** A manual discount procedure as it is in Salesforce right now (read only). */
export async function manualProcedureState(client: SalesforceClient, apiName: string, label: string): Promise<ManualProcedureState> {
  const [es] = await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(apiName)}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  const id = s(es?.Id);
  const versions = id ? await client.query<Row>(`SELECT Id, VersionNumber, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(id)}' ORDER BY VersionNumber DESC`).then(r => r.records).catch(() => [] as Row[]) : [];
  const active = versions.find(v => v.IsActive === true);
  return {
    apiName, label, expressionSetId: id,
    activeVersion: active ? { id: String(active.Id), number: Number(active.VersionNumber) } : null,
    latestVersion: versions.length ? Number(versions[0].VersionNumber) : null,
    versions: versions.map(v => ({ number: Number(v.VersionNumber), active: v.IsActive === true })),
    url: id ? buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", id) : null,
    defaultProcedure: await defaultProcedureName(client),
  };
}

const target = (d: ManualData) => d.settings ? { apiName: apiNameFor(d.settings.procedureName), label: d.settings.procedureName } : d.deployed ? { apiName: d.deployed.apiName, label: d.deployed.label } : null;

/** GET: the saved prompt/settings and the procedure they point at in Salesforce (read only). */
export async function manualWorkspace(ctx: AbpcContext): Promise<ManualWorkspace> {
  const d = await manualStore().load(ctx.orgId);
  const t = target(d);
  return { prompt: d.prompt, settings: d.settings, updatedAt: d.updatedAt, deployed: d.deployed, state: t ? await manualProcedureState(ctx.client, t.apiName, t.label) : null };
}

/** POST { prompt, settings }: saves the settings in the app (nothing in Salesforce changes). */
export async function saveSettings(ctx: AbpcContext, body: Record<string, unknown>): Promise<ManualWorkspace> {
  const settings = readSettings(body.settings);
  const errors = validateSettings(settings);
  if (errors.length) throw new AbpcInputError(errors.join(" "), 422);
  const prompt = typeof body.prompt === "string" ? body.prompt.slice(0, 4000) : null;
  await manualStore().update(ctx.orgId, d => {
    d.settings = settings;
    if (prompt !== null) d.prompt = prompt;
    d.updatedAt = new Date().toISOString();
  });
  return manualWorkspace(ctx);
}

/** Refuses a name that belongs to a procedure this card didn't create (or to the org's default procedure). */
async function checkName(d: ManualData, apiName: string, state: ManualProcedureState): Promise<string[]> {
  const errors: string[] = [];
  if (state.defaultProcedure && state.defaultProcedure.toLowerCase() === apiName.toLowerCase()) errors.push(`"${apiName}" is the org's default pricing procedure. Choose another name.`);
  else if (state.expressionSetId && apiName !== MANUAL_API_NAME && !d.ownedApiNames.includes(apiName)) errors.push(`A pricing procedure called "${apiName}" already exists in Salesforce and wasn't created by this card. Choose another name so it isn't overwritten.`);
  return errors;
}

async function build(client: SalesforceClient, settings: ManualDiscountSettings, versionNumber: number) {
  const ref = await reference(client);
  const apiName = apiNameFor(settings.procedureName);
  const design = designManualDiscountProcedure(readReference(ref.xml), settings, settings.procedureName);
  const header = ref.xml.slice(0, ref.xml.indexOf("<versions>"));
  const xml = renderProcedure({
    apiName, label: settings.procedureName, versionNumber, design,
    description: describeSettings(settings).slice(0, 255),
    startDate: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    contextDefinition: tag(header, "contextDefinitions") ?? "RevSalesTransactionContext",
    usageSubtype: tag(header, "usageSubtype") ?? "RevenueCloud",
    processType: tag(header, "processType") ?? "DefaultPricing",
  });
  return { ref, apiName, design, xml };
}

async function savedSettings(ctx: AbpcContext): Promise<{ d: ManualData; settings: ManualDiscountSettings }> {
  const d = await manualStore().load(ctx.orgId);
  if (!d.settings) throw new AbpcInputError("Save the settings first (type a prompt, check the settings and click Save).", 422);
  return { d, settings: d.settings };
}

/** POST: the steps the SAVED settings would create (read only). */
export async function previewManual(ctx: AbpcContext): Promise<ManualPreview> {
  const { d, settings } = await savedSettings(ctx);
  const apiName = apiNameFor(settings.procedureName);
  const state = await manualProcedureState(ctx.client, apiName, settings.procedureName);
  const versionNumber = (state.latestVersion ?? 0) + 1;
  const { ref, design } = await build(ctx.client, settings, versionNumber);
  const nameErrors = await checkName(d, apiName, state);
  const notes = [
    state.activeVersion
      ? `"${settings.procedureName}" already exists in Salesforce (version ${state.activeVersion.number}, active). Creating now makes version ${versionNumber} and switches the older one off.`
      : state.expressionSetId
        ? `"${settings.procedureName}" exists in Salesforce with no active version. Creating now makes version ${versionNumber} and activates it.`
        : `"${settings.procedureName}" doesn't exist in Salesforce yet. It is created as its own expression set (version 1) and activated.`,
    ...design.notes,
    `Element settings are copied from the org's default pricing procedure (${ref.apiName}), which isn't changed.`,
  ];
  return {
    apiName, label: settings.procedureName, versionNumber, summary: describeSettings(settings), settings,
    reference: { apiName: ref.apiName, label: ref.label, url: ref.id ? buildSalesforceRecordUrl(ctx.client.instanceUrl, "ExpressionSet", ref.id) : null },
    steps: outline(design), notes, errors: [...validateSettings(settings), ...nameErrors, ...design.errors], state,
  };
}

/**
 * POST { confirm: true, settings }: creates the procedure (or its next version) from the SAVED settings in Salesforce and
 * activates it; older versions are switched off. `settings` must match what is saved, so what was previewed is what is built.
 */
export async function deployManual(ctx: AbpcContext, body: Record<string, unknown>): Promise<{ state: ManualProcedureState; versionNumber: number; active: boolean; created: boolean; warnings: string[] }> {
  if (body.confirm !== true) throw new AbpcInputError("Review the steps and confirm before creating the procedure in Salesforce.", 400);
  const { d, settings } = await savedSettings(ctx);
  if (!body.settings || !sameSettings(readSettings(body.settings), settings)) throw new AbpcInputError("The settings changed since they were saved. Save them and review the steps again.", 409);
  const settingErrors = validateSettings(settings);
  if (settingErrors.length) throw new AbpcInputError(settingErrors.join(" "), 422);

  const client = ctx.client;
  const apiName = apiNameFor(settings.procedureName);
  const before = await manualProcedureState(client, apiName, settings.procedureName);
  const nameErrors = await checkName(d, apiName, before);
  if (nameErrors.length) throw new AbpcInputError(nameErrors.join(" "), 409);
  const versionNumber = (before.latestVersion ?? 0) + 1;
  const { design, xml } = await build(client, settings, versionNumber);
  if (design.errors.length) throw new AbpcInputError(design.errors.join(" "), 422);

  const zip = new JSZip();
  zip.file("package.xml", `<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${apiName}</members><name>ExpressionSetDefinition</name></types><version>${(await latestApiVersion(client)).replace(/^v/, "")}</version></Package>`);
  zip.file(`expressionSetDefinition/${apiName}.expressionSetDefinition-meta.xml`, xml);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  if (!started.id) throw new AbpcInputError("Salesforce didn't accept the deployment request.", 502);
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 180_000 });
  if (!status.success) throw new AbpcInputError(`Salesforce rejected the manual discount pricing procedure: ${status.componentFailures?.map(f => f.problem).join("; ") || status.errorMessage || status.status || "unknown error"}`, 422);

  let state = await manualProcedureState(client, apiName, settings.procedureName);
  const [ver] = state.expressionSetId ? await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(state.expressionSetId)}' AND VersionNumber = ${versionNumber} LIMIT 1`).then(r => r.records) : [];
  const versionId = s(ver?.Id);
  const warnings: string[] = [];
  let active = ver?.IsActive === true;
  if (!active && versionId) active = (await activateExpressionSetVersion(client, versionId, [], warnings, state.expressionSetId ?? undefined)).status === "Active";
  if (active && state.expressionSetId && versionId) warnings.push(...await deactivateOlderVersions(client, state.expressionSetId, versionId));
  if (!active) warnings.push("The procedure was created but isn't active. Activate it in Salesforce (Setup → Pricing Procedures).");
  state = await manualProcedureState(client, apiName, settings.procedureName);

  const deployment: ManualDeployment = { apiName, label: settings.procedureName, versionNumber, settings, at: new Date().toISOString(), by: ctx.username ?? ctx.userId };
  await manualStore().update(ctx.orgId, x => {
    x.deployed = deployment;
    x.history = [deployment, ...x.history].slice(0, 50);
    if (!x.ownedApiNames.includes(apiName)) x.ownedApiNames.push(apiName);
  });
  return { state, versionNumber, active, created: !before.expressionSetId, warnings };
}

export interface ManualTestLine {
  quoteLineId: string;
  productName: string;
  quantity: number | null;
  listPrice: number | null;
  discountPercent: number | null;
  discountAmount: number | null;
  netUnitPrice: number | null;
  netTotalPrice: number | null;
}

/** POST { quoteId }: prices a quote in memory with the procedure last created from this card (nothing on the quote is saved). */
export async function testManual(ctx: AbpcContext, body: Record<string, unknown>): Promise<{ success: boolean; error: string | null; note: string; currency: string | null; lines: ManualTestLine[] }> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const d = await manualStore().load(ctx.orgId);
  if (!d.deployed) throw new AbpcInputError("Create the procedure from this card first.", 422);
  const state = await manualProcedureState(ctx.client, d.deployed.apiName, d.deployed.label);
  if (!state.activeVersion) throw new AbpcInputError("The procedure has no active version in Salesforce. Create a new version or activate one.", 422);
  const r = await priceQuoteWithProcedure(ctx.client, { quoteId, procedureApiName: d.deployed.apiName });
  // The discount typed on each line (DiscountAmount isn't on every org: read it only if it exists).
  let rows: Row[] = [];
  for (const fields of ["Id, Quantity, Discount, DiscountAmount", "Id, Quantity, Discount"]) {
    try { rows = (await ctx.client.query<Row>(`SELECT ${fields} FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`)).records; break; } catch { /* try fewer fields */ }
  }
  const byId = new Map(rows.map(x => [String(x.Id), x]));
  const lines = r.lines.map(l => {
    const q = byId.get(l.quoteLineId);
    return { quoteLineId: l.quoteLineId, productName: l.productName, quantity: n(q?.Quantity), listPrice: l.listPrice, discountPercent: n(q?.Discount), discountAmount: n(q?.DiscountAmount), netUnitPrice: l.netUnitPrice, netTotalPrice: l.netTotalPrice };
  });
  return { success: r.success, error: r.error ?? null, note: r.note, currency: await quoteCurrency(ctx.client, quoteId), lines };
}

/** The quote's currency, else the org's (single-currency orgs have no currency field: the org's locale decides). */
const quoteCurrency = (client: SalesforceClient, quoteId: string) => resolveQuoteCurrency(client, quoteId).catch(() => null);
