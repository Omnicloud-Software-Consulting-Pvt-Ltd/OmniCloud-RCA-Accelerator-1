/**
 * The shared Salesforce pricing procedure: created ONCE (Shared_Attribute_Pricing_Procedure) and reused by every product's
 * procedure in this card. "Create in Salesforce" for a product publishes that product's attribute adjustment records (the
 * same engine as the Combination card) and then links the product's procedure to the shared one, creating it only if the
 * org doesn't have an active version yet. The org's default pricing procedure is read for element settings only, never changed.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { activateExpressionSetVersion } from "@/lib/pricing-rules/attribute-based/create/activation";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { FEATURES, outline, readReference, renderProcedure, type Feature } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { deactivateOlderVersions, reference, type ProcedurePreview } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";
import { attributeSchedule } from "@/lib/pricing-rules/attribute-combination/server/nativePublish";
import { AbpcInputError, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import type { AttributeComboProcedure, SalesforceProcedureInfo } from "@/lib/pricing-rules/attribute-combination/types";
import { SHARED_API_NAME, SHARED_LABEL, designSharedProcedure } from "../design";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;

export interface SharedProcedureState {
  apiName: string;
  label: string;
  expressionSetId: string | null;
  activeVersion: { id: string; number: number } | null;
  latestVersion: number | null;
  url: string | null;
}

/** The reusable procedure as it is in Salesforce right now (read only). */
export async function sharedProcedureState(client: SalesforceClient): Promise<SharedProcedureState> {
  const [es] = await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${SHARED_API_NAME}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  const id = s(es?.Id);
  const versions = id ? await client.query<Row>(`SELECT Id, VersionNumber, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(id)}' ORDER BY VersionNumber DESC`).then(r => r.records).catch(() => [] as Row[]) : [];
  const active = versions.find(v => v.IsActive === true);
  return {
    apiName: SHARED_API_NAME, label: SHARED_LABEL, expressionSetId: id,
    activeVersion: active ? { id: String(active.Id), number: Number(active.VersionNumber) } : null,
    latestVersion: versions.length ? Number(versions[0].VersionNumber) : null,
    url: id ? buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", id) : null,
  };
}

async function build(client: SalesforceClient, versionNumber: number) {
  const [ref, schedule] = await Promise.all([reference(client), attributeSchedule(client)]);
  const design = designSharedProcedure(readReference(ref.xml), schedule?.id ?? null);
  const header = ref.xml.slice(0, ref.xml.indexOf("<versions>"));
  const xml = renderProcedure({
    apiName: SHARED_API_NAME, label: SHARED_LABEL, versionNumber, design,
    description: "One attribute pricing procedure for every product: applies each line's own product's published attribute adjustments. No product filter.",
    startDate: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    contextDefinition: tag(header, "contextDefinitions") ?? "RevSalesTransactionContext",
    usageSubtype: tag(header, "usageSubtype") ?? "RevenueCloud",
    processType: tag(header, "processType") ?? "DefaultPricing",
  });
  return { ref, design, xml };
}

async function getProcedure(ctx: AbpcContext, id: string): Promise<AttributeComboProcedure> {
  const p = (await ctx.store.load(ctx.orgId)).procedures.find(x => x.id === id);
  if (!p) throw new AbpcInputError("Procedure not found.", 404);
  return p;
}

/** Same shape as the Combination card's preview, so the same screen shows it. Read only. */
export async function previewShared(ctx: AbpcContext, id: string): Promise<ProcedurePreview> {
  const proc = await getProcedure(ctx, id);
  const state = await sharedProcedureState(ctx.client);
  const versionNumber = (state.latestVersion ?? 0) + 1;
  const { ref, design } = await build(ctx.client, versionNumber);
  const notes = [
    state.activeVersion
      ? `${SHARED_LABEL} already exists in Salesforce (version ${state.activeVersion.number}, active). Creating in Salesforce reuses it; a new version is only made if you ask for one.`
      : `${SHARED_LABEL} doesn't exist in Salesforce yet. It is created once now and reused for every product after this.`,
    `It has no product filter: it prices ${proc.productName} and every other product from each product's own attribute adjustment records.`,
    ...design.notes,
  ];
  if (!proc.native) notes.push(`${proc.productName}'s attribute adjustments aren't published to Salesforce yet, so the attribute step has nothing to apply for it. Publish them first.`);
  return {
    apiName: SHARED_API_NAME, label: SHARED_LABEL, versionNumber,
    reference: { apiName: ref.apiName, label: ref.label, url: ref.id ? buildSalesforceRecordUrl(ctx.client.instanceUrl, "ExpressionSet", ref.id) : null },
    features: (Object.keys(FEATURES) as Feature[]).map(f => ({ feature: f, title: FEATURES[f].title, description: FEATURES[f].description, recommended: f === "attribute", reason: f === "attribute" ? "Reusable attribute pricing for every product." : null, selected: f === "attribute" })),
    steps: outline(design), constants: design.constants.map(c => ({ name: c.name, value: c.value, description: c.description })),
    notes, errors: design.errors,
    current: proc.salesforceProcedure ?? null,
    currentUrl: state.url,
  };
}

/** Deploys a new version of the reusable procedure and activates it (older versions switched off). */
async function deployShared(client: SalesforceClient, versionNumber: number): Promise<{ versionId: string | null; expressionSetId: string | null; active: boolean; warnings: string[]; steps: SalesforceProcedureInfo["steps"]; referenceApiName: string }> {
  const { ref, design, xml } = await build(client, versionNumber);
  if (design.errors.length) throw new AbpcInputError(design.errors.join(" "), 422);
  const zip = new JSZip();
  zip.file("package.xml", `<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${SHARED_API_NAME}</members><name>ExpressionSetDefinition</name></types><version>${(await latestApiVersion(client)).replace(/^v/, "")}</version></Package>`);
  zip.file(`expressionSetDefinition/${SHARED_API_NAME}.expressionSetDefinition-meta.xml`, xml);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  if (!started.id) throw new AbpcInputError("Salesforce didn't accept the deployment request.", 502);
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 180_000 });
  if (!status.success) throw new AbpcInputError(`Salesforce rejected the reusable pricing procedure: ${status.componentFailures?.map(f => f.problem).join("; ") || status.errorMessage || status.status || "unknown error"}`, 422);
  const state = await sharedProcedureState(client);
  const [ver] = state.expressionSetId ? await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(state.expressionSetId)}' AND VersionNumber = ${versionNumber} LIMIT 1`).then(r => r.records) : [];
  const versionId = s(ver?.Id);
  const warnings: string[] = [];
  let active = ver?.IsActive === true;
  if (!active && versionId) active = (await activateExpressionSetVersion(client, versionId, [], warnings, state.expressionSetId ?? undefined)).status === "Active";
  if (active && state.expressionSetId && versionId) warnings.push(...await deactivateOlderVersions(client, state.expressionSetId, versionId));
  const steps = outline(design).filter(x => !x.sequence.includes(".")).map(x => ({ sequence: Number(x.sequence), label: x.label, kind: x.element, elements: [x.element] }));
  return { versionId, expressionSetId: state.expressionSetId, active, warnings, steps, referenceApiName: ref.apiName };
}

/**
 * "Create & Activate Pricing Procedure in Salesforce" for a product in this card: the product's attribute records must be
 * published first; then the reusable procedure is reused if active (created on first use, or a new version when
 * `newVersion: true`), and the product's procedure is linked to it.
 */
export async function linkSharedProcedure(ctx: AbpcContext, id: string, body: Record<string, unknown>): Promise<{ procedure: AttributeComboProcedure; info: SalesforceProcedureInfo; url: string | null; warnings: string[]; created: boolean }> {
  if (body.confirm !== true) throw new AbpcInputError("Review the steps and confirm before creating the procedure in Salesforce.", 400);
  const proc = await getProcedure(ctx, id);
  if (proc.status !== "Active" || proc.activeVersion === null) throw new AbpcInputError("Activate the procedure first.", 422);
  if (!proc.native) throw new AbpcInputError(`Publish ${proc.productName}'s attribute adjustments first: the reusable procedure applies them.`, 422);

  let state = await sharedProcedureState(ctx.client);
  const warnings: string[] = [];
  let created = false;
  let steps: SalesforceProcedureInfo["steps"];
  let referenceApiName: string;
  if (state.activeVersion && body.newVersion !== true) {
    // Reused as it is: no deploy, nothing in Salesforce changes.
    const { design, ref } = await build(ctx.client, state.activeVersion.number);
    steps = outline(design).filter(x => !x.sequence.includes(".")).map(x => ({ sequence: Number(x.sequence), label: x.label, kind: x.element, elements: [x.element] }));
    referenceApiName = ref.apiName;
  } else {
    const d = await deployShared(ctx.client, (state.latestVersion ?? 0) + 1);
    warnings.push(...d.warnings);
    steps = d.steps; referenceApiName = d.referenceApiName;
    created = true;
    state = await sharedProcedureState(ctx.client);
    if (!state.activeVersion) warnings.push("The reusable procedure was created but isn't active. Activate it in Salesforce (Setup → Pricing Procedures).");
  }

  const info: SalesforceProcedureInfo = {
    apiName: SHARED_API_NAME, label: SHARED_LABEL, expressionSetId: state.expressionSetId, versionId: state.activeVersion?.id ?? null,
    versionNumber: state.activeVersion?.number ?? state.latestVersion ?? 1, active: !!state.activeVersion,
    steps, referenceApiName, deployedAt: new Date().toISOString(), deployedBy: ctx.username, fromVersion: proc.activeVersion,
  };
  const procedure = await ctx.store.update(ctx.orgId, d => {
    const p = d.procedures.find(x => x.id === id)!;
    p.salesforceProcedure = info;
    p.updatedAt = info.deployedAt;
    p.audit.push({ at: info.deployedAt, by: ctx.username, action: "procedure-deployed", detail: created ? `Created ${SHARED_LABEL} v${info.versionNumber} in Salesforce (no product filter) and linked this procedure to it.` : `Linked to the existing ${SHARED_LABEL} v${info.versionNumber}; nothing was deployed.` });
    return structuredClone(p);
  });
  return { procedure, info, url: state.url, warnings, created };
}
