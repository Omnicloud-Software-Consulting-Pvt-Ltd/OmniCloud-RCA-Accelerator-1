/**
 * Designs (../procedure/design.ts), deploys and activates this procedure's OWN Salesforce pricing procedure, and tests
 * it on a quote in memory. The org's default pricing procedure is only read for element interfaces and org-specific
 * Ids; it is never copied or changed, and Salesforce's standard quote repricing keeps using it.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { retrieveVersionScopedExpressionSetDefinitionFiles } from "@/lib/pricing-rules/attribute-based/create/templateExpressionSet";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { activateExpressionSetVersion } from "@/lib/pricing-rules/attribute-based/create/activation";
import { priceQuoteWithProcedure, type PricedQuoteLine } from "@/lib/pricing-rules/bundle-based/create/quotePricingTest";
import { FEATURES, analyzeScenario, designProcedure, outline, procedureApiName, readReference, renderProcedure, type Feature, type ScenarioInput } from "../procedure/design";
import { adjustmentText, expressionText } from "../expression";
import type { AttributeComboProcedure, SalesforceProcedureInfo } from "../types";
import { AbpcInputError, requireSfId, type AbpcContext } from "./context";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;

export interface ProcedurePreview {
  apiName: string;
  label: string;
  versionNumber: number;
  reference: { apiName: string; label: string | null; url: string | null };
  /** What the prompt asks for, with the reason each element was chosen. */
  features: { feature: Feature; title: string; description: string; recommended: boolean; reason: string | null; selected: boolean }[];
  steps: { sequence: string; label: string; element: string; why: string }[];
  constants: { name: string; value: string; description: string }[];
  notes: string[];
  errors: string[];
  current: SalesforceProcedureInfo | null;
  currentUrl: string | null;
}

async function getProcedure(ctx: AbpcContext, id: string): Promise<AttributeComboProcedure> {
  const p = (await ctx.store.load(ctx.orgId)).procedures.find(x => x.id === id);
  if (!p) throw new AbpcInputError("Procedure not found.", 404);
  return p;
}

/** The org's default pricing procedure, read only for element interfaces and org-specific Ids. */
export async function reference(client: SalesforceClient): Promise<{ apiName: string; label: string | null; id: string | null; xml: string }> {
  const [recipe] = await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1").then(r => r.records).catch(() => [] as Row[]);
  const defId = s(recipe?.DefaultPricingProcedureId);
  if (!defId) throw new AbpcInputError("This org has no active pricing recipe with a default pricing procedure to read element settings from.", 422);
  const [def] = await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(defId)}'`).then(r => r.records);
  const apiName = s(def?.DeveloperName);
  if (!apiName) throw new AbpcInputError("The default pricing procedure couldn't be read.", 502);
  const { files } = await retrieveVersionScopedExpressionSetDefinitionFiles(client, [apiName]);
  const xml = files[0]?.content;
  if (!xml) throw new AbpcInputError(`The default pricing procedure ${apiName} couldn't be retrieved.`, 502);
  const [es] = await client.query<Row>(`SELECT Id, Name FROM ExpressionSet WHERE ApiName = '${soqlEscape(apiName)}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  return { apiName, label: s(es?.Name), id: s(es?.Id), xml };
}

/** Only one version of this app's own procedure stays active: every other active version of it is switched off. */
export async function deactivateOlderVersions(client: SalesforceClient, expressionSetId: string, keepVersionId: string): Promise<string[]> {
  const others = await client.query<Row>(`SELECT Id, VersionNumber FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(expressionSetId)}' AND IsActive = true AND Id != '${soqlEscape(keepVersionId)}'`).then(r => r.records).catch(() => [] as Row[]);
  const warnings: string[] = [];
  for (const o of others) {
    try { await client.updateRecord("ExpressionSetVersion", String(o.Id), { IsActive: false }); }
    catch (e) { warnings.push(`Version ${o.VersionNumber} is still active and couldn't be switched off: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return warnings;
}

async function nextVersionNumber(client: SalesforceClient, apiName: string): Promise<number> {
  const rows = await client.query<Row>(`SELECT VersionNumber FROM ExpressionSetVersion WHERE ExpressionSet.ApiName = '${soqlEscape(apiName)}' ORDER BY VersionNumber DESC LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  const n = Number(rows[0]?.VersionNumber);
  return Number.isFinite(n) && n > 0 ? n + 1 : 1;
}

async function build(ctx: AbpcContext, proc: AttributeComboProcedure, body: Record<string, unknown>) {
  if (proc.status !== "Active" || proc.activeVersion === null) throw new AbpcInputError("Activate the procedure first.", 422);
  const version = proc.versions.find(v => v.version === proc.activeVersion)!;
  const psm = await ctx.client.query<Row>(`SELECT ProductSellingModel.SellingModelType FROM ProductSellingModelOption WHERE Product2Id = '${soqlEscape(proc.productId)}'`).then(r => r.records).catch(() => [] as Row[]);
  const sellingModelTypes = [...new Set(psm.map(r => s((r.ProductSellingModel as Row | null)?.SellingModelType)).filter((x): x is string => !!x))];
  const scenario: ScenarioInput = {
    procedureName: proc.name,
    product: { id: proc.productId, name: proc.productName },
    sellingModelTypes: sellingModelTypes.length ? sellingModelTypes : ["OneTime"],
    text: [proc.description, ...version.rules.map(r => r.sourceText ?? "")].join(" "),
    ruleLabels: version.rules.map(r => `${expressionText(r.logic, r.conditions)} → ${adjustmentText(r.adjustment)}`),
    hasAttributeRules: version.rules.some(r => r.conditions.some(c => c.kind === "attribute")),
  };
  const analysis = analyzeScenario(scenario);
  const features = Array.isArray(body.features) ? body.features.filter((f): f is Feature => typeof f === "string" && f in FEATURES) : analysis.features;
  const ref = await reference(ctx.client);
  const design = designProcedure({ scenario, features, reference: readReference(ref.xml), attributeScheduleId: proc.native?.scheduleId ?? null });
  const apiName = proc.salesforceProcedure?.apiName ?? procedureApiName(proc.name);
  const versionNumber = await nextVersionNumber(ctx.client, apiName);
  const label = `${proc.name} Pricing Procedure`.slice(0, 70);
  const notes = [...analysis.notes, ...design.notes];
  if (features.includes("attribute") && !proc.native) notes.push("This procedure's attribute adjustments aren't published to Salesforce yet, so the Attribute Based Adjustment step finds nothing to apply. Publish them first (section above).");
  if (features.some(f => f === "volume" || f === "tier")) notes.push("Volume and tier steps use the org's existing volume/tier schedules; this module doesn't create volume or tier bands.");
  const header = ref.xml.slice(0, ref.xml.indexOf("<versions>"));
  const xml = renderProcedure({
    apiName, label, versionNumber, design,
    description: `${proc.name} for ${proc.productName} (procedure v${version.version}). Steps: ${features.map(f => FEATURES[f].title).join(", ") || "list price only"}.`,
    startDate: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    contextDefinition: tag(header, "contextDefinitions") ?? "RevSalesTransactionContext",
    usageSubtype: tag(header, "usageSubtype") ?? "RevenueCloud",
    processType: tag(header, "processType") ?? "DefaultPricing",
  });
  const preview: ProcedurePreview = {
    apiName, label, versionNumber,
    reference: { apiName: ref.apiName, label: ref.label, url: ref.id ? buildSalesforceRecordUrl(ctx.client.instanceUrl, "ExpressionSet", ref.id) : null },
    features: (Object.keys(FEATURES) as Feature[]).map(f => ({ feature: f, title: FEATURES[f].title, description: FEATURES[f].description, recommended: analysis.features.includes(f), reason: analysis.reasons[f] ?? null, selected: features.includes(f) })),
    steps: outline(design), constants: design.constants.map(c => ({ name: c.name, value: c.value, description: c.description })),
    notes, errors: design.errors,
    current: proc.salesforceProcedure ?? null,
    currentUrl: proc.salesforceProcedure?.expressionSetId ? buildSalesforceRecordUrl(ctx.client.instanceUrl, "ExpressionSet", proc.salesforceProcedure.expressionSetId) : null,
  };
  return { preview, xml, version };
}

export async function previewSalesforceProcedure(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<ProcedurePreview> {
  return (await build(ctx, await getProcedure(ctx, id), body)).preview;
}

export async function deploySalesforceProcedure(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<{ procedure: AttributeComboProcedure; info: SalesforceProcedureInfo; url: string | null; warnings: string[] }> {
  const { client } = ctx;
  const proc = await getProcedure(ctx, id);
  const { preview, xml, version } = await build(ctx, proc, body);
  if (preview.errors.length) throw new AbpcInputError(preview.errors.join(" "), 422);
  if (body.confirm !== true) throw new AbpcInputError("Review the steps and confirm before creating the procedure in Salesforce.", 400);

  const zip = new JSZip();
  zip.file("package.xml", `<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${preview.apiName}</members><name>ExpressionSetDefinition</name></types><version>${(await latestApiVersion(client)).replace(/^v/, "")}</version></Package>`);
  zip.file(`expressionSetDefinition/${preview.apiName}.expressionSetDefinition-meta.xml`, xml);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  if (!started.id) throw new AbpcInputError("Salesforce didn't accept the deployment request.", 502);
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 180_000 });
  if (!status.success) throw new AbpcInputError(`Salesforce rejected the pricing procedure: ${status.componentFailures?.map(f => f.problem).join("; ") || status.errorMessage || status.status || "unknown error"}`, 422);

  const [es] = await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(preview.apiName)}' LIMIT 1`).then(r => r.records);
  const expressionSetId = s(es?.Id);
  const [ver] = expressionSetId ? await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(expressionSetId)}' AND VersionNumber = ${preview.versionNumber} LIMIT 1`).then(r => r.records) : [];
  const versionId = s(ver?.Id);
  const warnings: string[] = [];
  let active = ver?.IsActive === true;
  if (!active && versionId) active = (await activateExpressionSetVersion(client, versionId, [], warnings, expressionSetId ?? undefined)).status === "Active";
  if (active && expressionSetId && versionId) warnings.push(...await deactivateOlderVersions(client, expressionSetId, versionId));

  const info: SalesforceProcedureInfo = {
    apiName: preview.apiName, label: preview.label, expressionSetId, versionId, versionNumber: preview.versionNumber, active,
    steps: preview.steps.map(x => ({ sequence: Number.parseFloat(x.sequence), label: x.label, kind: x.element, elements: [x.element] })),
    referenceApiName: preview.reference.apiName, deployedAt: new Date().toISOString(), deployedBy: ctx.username, fromVersion: version.version,
  };
  const procedure = await ctx.store.update(ctx.orgId, d => {
    const p = d.procedures.find(x => x.id === id)!;
    p.salesforceProcedure = info;
    p.updatedAt = info.deployedAt;
    p.audit.push({ at: info.deployedAt, by: ctx.username, action: "procedure-deployed", detail: `Created Salesforce pricing procedure ${preview.apiName} v${preview.versionNumber} (${active ? "active" : "not active"}): ${preview.steps.filter(x => !x.sequence.includes(".")).map(x => x.label).join(" → ")}.` });
    return structuredClone(p);
  });
  return { procedure, info, url: expressionSetId ? buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", expressionSetId) : null, warnings };
}

export interface ProcedureTestLine { quoteLineId: string; productName: string; listPrice: number | null; netUnitPrice: number | null; netTotalPrice: number | null; steps: { sequence: number | null; name: string | null; elementType: string | null; adjustments: Record<string, unknown>[]; output: unknown }[] }

/** Prices a quote in memory with this procedure's Salesforce pricing procedure. The quote's saved prices don't change. */
export async function testSalesforceProcedure(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<{ success: boolean; error: string | null; note: string; lines: ProcedureTestLine[] }> {
  const proc = await getProcedure(ctx, id);
  const sp = proc.salesforceProcedure;
  if (!sp) throw new AbpcInputError("Create the Salesforce pricing procedure first.", 422);
  const quoteId = requireSfId(body.quoteId, "Quote");
  const r = await priceQuoteWithProcedure(ctx.client, { quoteId, procedureApiName: sp.apiName });
  const lines = r.lines.map((l: PricedQuoteLine) => ({
    quoteLineId: l.quoteLineId, productName: l.productName, listPrice: l.listPrice, netUnitPrice: l.netUnitPrice, netTotalPrice: l.netTotalPrice,
    steps: l.waterfall.map(w => ({ sequence: w.sequence, name: w.name, elementType: w.elementType, adjustments: w.adjustments, output: w.outputs?.NetUnitPrice ?? w.outputs?.ListPrice ?? null })),
  }));
  return { success: r.success, error: r.error ?? null, note: r.note, lines };
}
