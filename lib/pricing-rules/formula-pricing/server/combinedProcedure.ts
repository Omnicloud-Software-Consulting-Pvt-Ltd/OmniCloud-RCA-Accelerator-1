/**
 * THE combined formula procedure of the connected org: a copy of the org's CURRENT default pricing procedure + the saved
 * formula groups (see ../combined.ts). Exactly ONE per org (the "canonical" procedure):
 *   - it is discovered, never assumed: the procedure the org's quote pricing plan routes to, else the one the app's
 *     records name, else one carrying the app's marker in its description. Its name is only chosen once, when none exists;
 *   - every create/edit/delete of a formula becomes a NEW VERSION of that same procedure, rebuilt from the default's
 *     active version + every enabled formula (so default steps are never duplicated and no formula group is appended twice);
 *   - before a change: a rollback snapshot (previous active version, its formulas and steps, plan routing, settings);
 *   - the new version is validated by Salesforce (check-only deploy), deployed INACTIVE, retrieved and compared step by
 *     step with the default, and only then activated; older versions are switched off (kept for rollback, never deleted).
 * The default procedure, the pricing recipe, the plan and org settings are only read here.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { activateExpressionSetVersion } from "@/lib/pricing-rules/attribute-based/create/activation";
import { retrieveExpressionSetDefinitionFiles } from "@/lib/pricing-rules/attribute-based/create/templateExpressionSet";
import { deactivateOlderVersions } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";
import { COMBINED_MARKER, buildCombinedProcedure, readSteps, verifyCombined, type CombinedResult } from "../combined";
import { enabledRules, validateRules } from "../design";
import { packageXml } from "../selector";
import { formulaStore, type CombinedDeployment, type FormulaStoreContext, type RollbackSnapshot } from "./store";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;

export interface DefaultProcedureInfo { apiName: string; label: string | null; definitionId: string; expressionSetId: string; activeVersion: { id: string; number: number; lastModified: string }; contextDefinition: string; xml: string }

/** The org's default pricing procedure (active PricingRecipe) with the XML of its ACTIVE version. */
export async function discoverDefault(client: SalesforceClient): Promise<DefaultProcedureInfo> {
  const [recipe] = (await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1")).records;
  const definitionId = s(recipe?.DefaultPricingProcedureId);
  if (!definitionId) throw new Error("This org has no active pricing recipe with a default pricing procedure.");
  const apiName = s((await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(definitionId)}'`)).records[0]?.DeveloperName);
  if (!apiName) throw new Error("The default pricing procedure couldn't be read.");
  const [es] = (await client.query<Row>(`SELECT Id, Name FROM ExpressionSet WHERE ApiName = '${soqlEscape(apiName)}' LIMIT 1`)).records;
  const versions = (await client.query<Row>(`SELECT Id, VersionNumber, IsActive, LastModifiedDate FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(es?.Id))}'`)).records;
  const active = versions.filter(v => v.IsActive === true);
  if (active.length !== 1) throw new Error(`The default pricing procedure ${apiName} has ${active.length} active versions; exactly one is needed to copy it.`);
  const xml = await versionXml(client, apiName, Number(active[0].VersionNumber));
  if (!xml) throw new Error(`Version ${active[0].VersionNumber} (the active one) of the default pricing procedure ${apiName} couldn't be retrieved.`);
  const contextDefinition = tag(xml.slice(0, xml.indexOf("<versions>")), "contextDefinitions");
  if (!contextDefinition) throw new Error(`The default pricing procedure ${apiName} doesn't name a context definition.`);
  return { apiName, label: s(es?.Name), definitionId, expressionSetId: String(es.Id), activeVersion: { id: String(active[0].Id), number: Number(active[0].VersionNumber), lastModified: String(active[0].LastModifiedDate) }, contextDefinition, xml };
}

/**
 * The definition XML with exactly ONE <versions> block: the given version number. Null when Salesforce doesn't return it.
 * (Picking by number — not "the highest" — so an inactive newer version can never be mistaken for the active one.)
 */
export async function versionXml(client: SalesforceClient, apiName: string, versionNumber: number): Promise<string | null> {
  const { files } = await retrieveExpressionSetDefinitionFiles(client, [apiName]);
  const full = files[0]?.content;
  if (!full) return null;
  const blocks = [...full.matchAll(/<versions>[\s\S]*?<\/versions>/g)];
  const pick = blocks.find(b => new RegExp(`<fullName>[^<]*_V${versionNumber}</fullName>`).test(b[0]) || tag(b[0].slice(b[0].lastIndexOf("<versionNumber>")), "versionNumber") === String(versionNumber));
  if (!pick) return blocks.length === 1 && Number(tag(blocks[0][0].slice(blocks[0][0].lastIndexOf("<versionNumber>")), "versionNumber")) === versionNumber ? full : null;
  const first = full.indexOf("<versions>"), last = full.lastIndexOf("</versions>") + "</versions>".length;
  return full.slice(0, first) + pick[0] + full.slice(last);
}

/** Tags available on the line (item) node of a context definition, read from the org. */
export async function itemTags(client: SalesforceClient, contextDefinition: string): Promise<Set<string>> {
  const [cd] = (await client.query<Row>(`SELECT Id FROM ContextDefinition WHERE DeveloperName = '${soqlEscape(contextDefinition)}' LIMIT 1`)).records;
  if (!cd) throw new Error(`Context definition ${contextDefinition} wasn't found.`);
  const def = await client.requestWithDiagnostics(`${client.instanceUrl}/services/data/${await latestApiVersion(client)}/connect/context-definitions/${cd.Id}`, { method: "GET" });
  type CtxNode = { name: string; attributes?: { attributeTags?: { name: string }[] }[]; childNodes?: CtxNode[] };
  const j = def.json as { activeVersionId?: string; contextDefinitionVersionList?: { contextDefinitionVersionId: string; contextNodes: CtxNode[] }[] };
  const v = j.contextDefinitionVersionList?.find(x => x.contextDefinitionVersionId === j.activeVersionId) ?? j.contextDefinitionVersionList?.[0];
  const find = (nodes: CtxNode[] = []): CtxNode | undefined => { for (const n of nodes) { if (n.name === "SalesTransactionItem") return n; const c = find(n.childNodes); if (c) return c; } return undefined; };
  const node = find(v?.contextNodes);
  if (!node) throw new Error(`Context definition ${contextDefinition} has no SalesTransactionItem node.`);
  return new Set((node.attributes ?? []).flatMap(a => (a.attributeTags ?? []).map(t => t.name)));
}

/* ── The canonical procedure ── */

/** A Salesforce-safe API name for a NEW combined procedure (used only when the org has none yet). */
export const combinedApiName = (label: string) => `OmniFormula_${label.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/__+/g, "_")}`.slice(0, 70).replace(/_+$/, "");
export const DEFAULT_COMBINED_LABEL = "Combined Pricing";

/**
 * Pure choice of the canonical procedure among the candidates that EXIST in the org, by evidence strength:
 * routed by the org's quote pricing plan > recorded by the app (most recent first) > carries the app's marker.
 * Any other existing candidate is reported as an extra (never used, never deleted).
 */
export function chooseCanonical(input: { planRouted: string[]; recorded: string[]; marked: string[]; existing: Set<string> }): { apiName: string | null; source: "plan" | "records" | "marker" | null; extras: string[] } {
  const order: [string[], "plan" | "records" | "marker"][] = [[input.planRouted, "plan"], [input.recorded, "records"], [input.marked, "marker"]];
  let apiName: string | null = null, source: "plan" | "records" | "marker" | null = null;
  for (const [list, src] of order) { const hit = list.find(n => input.existing.has(n)); if (hit) { apiName = hit; source = src; break; } }
  const extras = [...new Set([...input.planRouted, ...input.recorded, ...input.marked])].filter(n => n !== apiName && input.existing.has(n));
  return { apiName, source, extras };
}

export interface CanonicalProcedure {
  apiName: string; label: string; expressionSetId: string; url: string;
  source: "plan" | "records" | "marker" | null;
  versions: { id: string; number: number; active: boolean; lastModified: string }[];
  activeVersion: { id: string; number: number } | null;
  /** Other combined formula procedures found in the org: not used by the app (an admin may retire them). */
  extras: string[];
}

export async function canonicalCombined(ctx: FormulaStoreContext): Promise<CanonicalProcedure | null> {
  const client = ctx.client;
  const [saved, dfltName] = await Promise.all([
    formulaStore().load(ctx),
    client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1").then(async r => {
      const id = s(r.records[0]?.DefaultPricingProcedureId);
      return id ? s((await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(id)}'`)).records[0]?.DeveloperName) : null;
    }).catch(() => null),
  ]);
  const { planState } = await import("./quoteRouting");
  const plan = await planState(client).catch(() => null);
  const planRouted = (plan?.options ?? []).map(o => o.procedure).filter((p): p is string => !!p && p !== dfltName);
  const recorded = [...new Set((saved.combined ?? []).map(c => c.apiName))];
  const marked = (await client.query<Row>(`SELECT ApiName FROM ExpressionSet WHERE Description LIKE '${soqlEscape(COMBINED_MARKER)}%'`).catch(() => ({ records: [] as Row[] }))).records.map(r => String(r.ApiName));
  const names = [...new Set([...planRouted, ...recorded, ...marked])];
  const rows = names.length ? (await client.query<Row>(`SELECT Id, ApiName, Name FROM ExpressionSet WHERE ApiName IN (${names.map(n => `'${soqlEscape(n)}'`).join(",")})`)).records : [];
  const pick = chooseCanonical({ planRouted, recorded, marked, existing: new Set(rows.map(r => String(r.ApiName))) });
  if (!pick.apiName) return null;
  const es = rows.find(r => r.ApiName === pick.apiName)!;
  const versions = (await client.query<Row>(`SELECT Id, VersionNumber, IsActive, LastModifiedDate FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(es.Id))}' ORDER BY VersionNumber DESC`)).records
    .map(v => ({ id: String(v.Id), number: Number(v.VersionNumber), active: v.IsActive === true, lastModified: String(v.LastModifiedDate) }));
  const active = versions.find(v => v.active);
  return {
    apiName: pick.apiName, label: String(es.Name ?? pick.apiName), expressionSetId: String(es.Id),
    url: buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", String(es.Id)), source: pick.source,
    versions, activeVersion: active ? { id: active.id, number: active.number } : null, extras: pick.extras,
  };
}

export interface CombinedPlan {
  default: Omit<DefaultProcedureInfo, "xml">;
  apiName: string; label: string; versionNumber: number;
  /** true = a new version of the existing canonical procedure; false = the org has none, it is created (version 1). */
  existing: boolean;
  previousActive: { id: string; number: number } | null;
  extras: string[];
  build: Omit<CombinedResult, "xml">; missingTags: string[]; problems: string[]; xml: string;
}

/** Builds (without deploying) the next version of the canonical procedure from the saved formulas. */
export async function planCombined(ctx: FormulaStoreContext, labelForNew?: string): Promise<CombinedPlan> {
  const saved = await formulaStore().load(ctx);
  const [dflt, canonical] = await Promise.all([discoverDefault(ctx.client), canonicalCombined(ctx)]);
  let apiName: string, label: string, existing: boolean, latest: number;
  if (canonical) {
    ({ apiName, label } = canonical); existing = true; latest = canonical.versions[0]?.number ?? 0;
  } else {
    label = (labelForNew ?? "").trim().slice(0, 60) || DEFAULT_COMBINED_LABEL;
    apiName = combinedApiName(label);
    // A procedure with that name the app has no record of: reuse it as the canonical one (never create a sibling).
    const [es] = (await ctx.client.query<Row>(`SELECT Id, Name FROM ExpressionSet WHERE ApiName = '${soqlEscape(apiName)}' LIMIT 1`)).records;
    existing = !!es;
    if (es) label = String(es.Name ?? label);
    latest = es ? Number((await ctx.client.query<Row>(`SELECT VersionNumber FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(es.Id))}' ORDER BY VersionNumber DESC LIMIT 1`)).records[0]?.VersionNumber ?? 0) : 0;
  }
  const versionNumber = latest + 1;
  const live = enabledRules(saved.rules);
  const build = buildCombinedProcedure({
    defaultXml: dflt.xml, rules: saved.rules, apiName, label, versionNumber, status: "Draft",
    startDate: new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    description: `${COMBINED_MARKER} ${dflt.apiName} v${dflt.activeVersion.number} + ${live.length} formula${live.length === 1 ? "" : "s"}: ${live.map(r => `${r.name} = ${r.formula}`).join("; ")}`,
  });
  const tags = await itemTags(ctx.client, dflt.contextDefinition);
  const missingTags = build.tagsUsed.filter(t => !tags.has(t));
  const productProblems = await checkProducts(ctx.client, live);
  const problems = [...validateRules(saved.rules), ...build.errors, ...productProblems, ...missingTags.map(t => `The formulas use "${t}", which isn't a line tag in ${dflt.contextDefinition}.`)];
  if (saved.foreignOrgId) problems.push("The formula data in this org was written for another Salesforce org; save the formulas again in this org first.");
  const { xml, ...rest } = build;
  const { xml: _d, ...dInfo } = dflt;
  return { default: dInfo, apiName, label, versionNumber, existing, previousActive: canonical?.activeVersion ?? null, extras: canonical?.extras ?? [], build: rest, missingTags, problems, xml };
}

/** Products that still exist and are active (a formula limited to a deleted product would never apply). */
async function checkProducts(client: SalesforceClient, rules: { name: string; products: { id: string; name: string }[] }[]): Promise<string[]> {
  const ids = [...new Set(rules.flatMap(r => r.products.map(p => p.id)))];
  if (!ids.length) return [];
  const rows = await client.query<Row>(`SELECT Id, IsActive FROM Product2 WHERE Id IN (${ids.map(i => `'${soqlEscape(i)}'`).join(",")})`).then(r => r.records);
  const active = new Set(rows.filter(r => r.IsActive === true).map(r => String(r.Id).slice(0, 15)));
  return rules.flatMap(r => r.products.filter(p => !active.has(p.id.slice(0, 15))).map(p => `${r.name}: ${p.name} isn't an active product in this org.`));
}

/** What the plan and settings look like right now (for the rollback snapshot). */
async function routingSnapshot(client: SalesforceClient): Promise<Pick<RollbackSnapshot, "plan" | "settings">> {
  const { planState, orgPricingSettings } = await import("./quoteRouting");
  const [plan, settings] = await Promise.all([planState(client).catch(() => null), orgPricingSettings(client).catch(() => ({ orchestration: null, excludeDefault: null }))]);
  return {
    plan: { developerName: plan?.developerName ?? null, active: !!plan?.version?.active, options: (plan?.options ?? []).map(o => ({ priority: o.priority, procedure: o.procedure, criteria: `${o.criteriaLogic ?? ""}: ${o.criteria.map(c => `${c.operator} ${c.value ?? ""}`.trim()).join(", ")}` })) },
    settings,
  };
}

async function takeSnapshot(ctx: FormulaStoreContext & { username?: string | null }, apiName: string, previous: { id: string; number: number } | null, reason: RollbackSnapshot["reason"]): Promise<RollbackSnapshot> {
  const saved = await formulaStore().load(ctx);
  const prevXml = previous ? await versionXml(ctx.client, apiName, previous.number).catch(() => null) : null;
  const snap: RollbackSnapshot = {
    at: new Date().toISOString(), by: ctx.username ?? null, reason, procedure: apiName,
    previousActive: previous ? { versionNumber: previous.number, versionId: previous.id } : null,
    previousRules: previous ? structuredClone((saved.combined ?? []).find(c => c.apiName === apiName && c.versionNumber === previous.number)?.rules ?? null) : null,
    previousSteps: prevXml ? readSteps(prevXml).map(x => x.name) : [],
    ...(await routingSnapshot(ctx.client)),
  };
  await formulaStore().update(ctx, d => { d.snapshots = [snap, ...(d.snapshots ?? [])].slice(0, 20); });
  return snap;
}

async function activeVersions(client: SalesforceClient, expressionSetId: string): Promise<number[]> {
  return (await client.query<Row>(`SELECT VersionNumber FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(expressionSetId)}' AND IsActive = true`)).records.map(v => Number(v.VersionNumber));
}

export interface CombinedDeployResult {
  plan: Omit<CombinedPlan, "xml">;
  validated: boolean; deployed: boolean; active: boolean; versionId: string | null;
  /** Exactly one version (the new one) is active afterwards. */
  singleActive: boolean;
  verification: { ok: boolean; problems: string[] };
  defaultUnchanged: boolean; warnings: string[];
  snapshot: RollbackSnapshot | null;
}

async function recordSync(ctx: FormulaStoreContext, ok: boolean, versionNumber: number | null, message: string, problems: string[] = []) {
  await formulaStore().update(ctx, d => { d.lastSync = { at: new Date().toISOString(), ok, versionNumber, message, problems: problems.slice(0, 20) }; }).catch(() => undefined);
}

/**
 * Creates the next version of THE canonical combined procedure from the saved formulas: snapshot → Salesforce validation
 * (check-only) → deploy inactive → verify what Salesforce saved → activate → switch older versions off → check exactly
 * one version is active → record. If anything before activation fails, the previous version stays the active one.
 */
export async function deployCombined(ctx: FormulaStoreContext & { username?: string | null }, labelForNew?: string): Promise<CombinedDeployResult> {
  const plan = await planCombined(ctx, labelForNew);
  const { xml, ...planOut } = plan;
  const fail = async (stage: string, problems: string[], extra: Partial<CombinedDeployResult> = {}): Promise<CombinedDeployResult> => {
    await recordSync(ctx, false, plan.versionNumber, `${stage}: nothing changed in quote pricing.`, problems);
    return { plan: planOut, validated: false, deployed: false, active: false, versionId: null, singleActive: false, verification: { ok: false, problems }, defaultUnchanged: true, warnings: [], snapshot: null, ...extra };
  };
  if (plan.problems.length) return fail("Not created", plan.problems);
  const client = ctx.client;
  const snapshot = await takeSnapshot(ctx, plan.apiName, plan.previousActive, "update");

  const zip = new JSZip();
  zip.file("package.xml", packageXml({ ExpressionSetDefinition: [plan.apiName] }, await latestApiVersion(client)));
  zip.file(`expressionSetDefinition/${plan.apiName}.expressionSetDefinition-meta.xml`, xml);
  const pkg = await zip.generateAsync({ type: "base64" });
  const failures = (st: Awaited<ReturnType<typeof pollDeployStatus>>) => st.componentFailures.map(f => f.problem).join("; ") || st.errorMessage || st.status;

  // 1. Salesforce validates the new version without saving anything.
  const check = await metadataDeploy(client, pkg, { checkOnly: true });
  const checked = check.id ? await pollDeployStatus(client, check.id, { timeoutMs: 600_000 }) : null;
  if (!checked?.success) return fail("Salesforce validation failed", [`Salesforce rejected version ${plan.versionNumber}: ${checked ? failures(checked) : "the validation request wasn't accepted"}`], { snapshot });

  // 2. Deploy it inactive.
  const started = await metadataDeploy(client, pkg);
  if (!started.id) return fail("Not deployed", ["Salesforce didn't accept the deployment request."], { validated: true, snapshot });
  const status = await pollDeployStatus(client, started.id, { timeoutMs: 600_000 });
  if (!status.success) return fail("Not deployed", [`Salesforce rejected the combined procedure: ${failures(status)}`], { validated: true, snapshot });

  const [es] = (await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(plan.apiName)}' LIMIT 1`)).records;
  const [ver] = es ? (await client.query<Row>(`SELECT Id, IsActive FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(es.Id))}' AND VersionNumber = ${plan.versionNumber} LIMIT 1`)).records : [];
  const versionId = s(ver?.Id);
  if (!es || !versionId) return fail("Not found after deploy", [`Version ${plan.versionNumber} of ${plan.apiName} wasn't found after the deployment.`], { validated: true, deployed: true, snapshot });

  // 3. Verify what Salesforce saved against the default it was built from (before it can price anything).
  const savedXml = await versionXml(client, plan.apiName, plan.versionNumber);
  const after = await discoverDefault(client);
  const verification = savedXml ? verifyCombined(after.xml, savedXml, plan.build.addedSteps.map(a => a.name)) : { ok: false, problems: ["The deployed version couldn't be retrieved for verification."] };
  const defaultUnchanged = after.activeVersion.id === plan.default.activeVersion.id && after.activeVersion.lastModified === plan.default.activeVersion.lastModified;
  if (!defaultUnchanged) { verification.problems.push("The default pricing procedure's active version changed during the deployment."); verification.ok = false; }
  if (!verification.ok) {
    await recordSync(ctx, false, plan.versionNumber, `Version ${plan.versionNumber} was deployed but NOT activated: it didn't pass the checks. Quotes still use the previous version.`, verification.problems);
    return { plan: planOut, validated: true, deployed: true, active: false, versionId, singleActive: false, verification, defaultUnchanged, warnings: [], snapshot };
  }

  // 4. Activate it, switch the older versions off (kept for rollback), and confirm exactly one is active.
  const warnings: string[] = [];
  let active = ver?.IsActive === true;
  if (!active) active = (await activateExpressionSetVersion(client, versionId, [], warnings, String(es.Id))).status === "Active";
  if (active) warnings.push(...await deactivateOlderVersions(client, String(es.Id), versionId));
  const nowActive = await activeVersions(client, String(es.Id));
  const singleActive = nowActive.length === 1 && nowActive[0] === plan.versionNumber;
  if (active && !singleActive) warnings.push(`Active versions now: ${nowActive.join(", ") || "none"} (expected only ${plan.versionNumber}).`);

  if (active) {
    const saved = await formulaStore().load(ctx);
    const record: CombinedDeployment = { apiName: plan.apiName, label: plan.label, versionNumber: plan.versionNumber, rules: structuredClone(saved.rules), base: { apiName: plan.default.apiName, versionId: plan.default.activeVersion.id, versionNumber: plan.default.activeVersion.number, lastModified: plan.default.activeVersion.lastModified }, at: new Date().toISOString(), by: ctx.username ?? null };
    await formulaStore().update(ctx, d => { d.combined = [record, ...(d.combined ?? []).filter(c => !(c.apiName === record.apiName && c.versionNumber === record.versionNumber))].slice(0, 50); });
  }
  await recordSync(ctx, active && singleActive, plan.versionNumber,
    active ? `${plan.label} version ${plan.versionNumber} is active${singleActive ? " (the only active version)" : ""}; checked: every default step unchanged, ${enabledRules((await formulaStore().load(ctx)).rules).length} formula groups.` : `Version ${plan.versionNumber} was deployed and checked but couldn't be activated.`,
    active && singleActive ? [] : warnings);
  return { plan: planOut, validated: true, deployed: true, active, versionId, singleActive, verification, defaultUnchanged, warnings, snapshot };
}

/**
 * Rollback: makes an EARLIER version of the canonical procedure the active one again (no new version, nothing deleted),
 * and restores the formula list it was built from, so the screen matches what prices quotes.
 */
export async function rollbackCombined(ctx: FormulaStoreContext & { username?: string | null }, versionNumber: number): Promise<{ active: boolean; singleActive: boolean; restoredRules: boolean; warnings: string[] }> {
  const canonical = await canonicalCombined(ctx);
  if (!canonical) throw new Error("There is no combined formula procedure in this org.");
  const target = canonical.versions.find(v => v.number === versionNumber);
  if (!target) throw new Error(`${canonical.label} has no version ${versionNumber}.`);
  if (target.active) return { active: true, singleActive: canonical.versions.filter(v => v.active).length === 1, restoredRules: false, warnings: ["That version is already the active one."] };
  const saved = await formulaStore().load(ctx);
  const record = (saved.combined ?? []).find(c => c.apiName === canonical.apiName && c.versionNumber === versionNumber);
  const dflt = await discoverDefault(ctx.client);
  const warnings: string[] = [];
  if (record && (record.base.versionId !== dflt.activeVersion.id || record.base.lastModified !== dflt.activeVersion.lastModified)) warnings.push(`Version ${versionNumber} was built from an older state of ${dflt.apiName}; create a new version afterwards to pick up the default's current steps.`);
  await takeSnapshot(ctx, canonical.apiName, canonical.activeVersion, "rollback");
  const active = (await activateExpressionSetVersion(ctx.client, target.id, [], warnings, canonical.expressionSetId)).status === "Active";
  if (active) warnings.push(...await deactivateOlderVersions(ctx.client, canonical.expressionSetId, target.id));
  const nowActive = await activeVersions(ctx.client, canonical.expressionSetId);
  const singleActive = nowActive.length === 1 && nowActive[0] === versionNumber;
  if (active && record) {
    await formulaStore().update(ctx, d => {
      d.rules = structuredClone(record.rules); d.updatedAt = new Date().toISOString();
      d.combined = [{ ...record, at: new Date().toISOString(), by: ctx.username ?? null }, ...(d.combined ?? []).filter(c => !(c.apiName === record.apiName && c.versionNumber === record.versionNumber))].slice(0, 50);
    });
  }
  await recordSync(ctx, active && singleActive, versionNumber, active ? `Rolled back: ${canonical.label} version ${versionNumber} is active again.` : `Couldn't activate version ${versionNumber}.`, active ? [] : warnings);
  return { active, singleActive, restoredRules: active && !!record, warnings };
}

/** Is the canonical procedure still built from the default's CURRENT active version? (drift check) */
export async function combinedDrift(ctx: FormulaStoreContext): Promise<{ apiName: string; versionNumber: number; upToDate: boolean; reason: string | null }[]> {
  const saved = await formulaStore().load(ctx);
  const dflt = await discoverDefault(ctx.client);
  const latestByName = new Map<string, CombinedDeployment>();
  for (const c of saved.combined ?? []) if (!latestByName.has(c.apiName)) latestByName.set(c.apiName, c);
  return [...latestByName.values()].map(c => {
    const same = c.base.apiName === dflt.apiName && c.base.versionId === dflt.activeVersion.id && c.base.lastModified === dflt.activeVersion.lastModified;
    return { apiName: c.apiName, versionNumber: c.versionNumber, upToDate: same, reason: same ? null : `Built from ${c.base.apiName} v${c.base.versionNumber} (${c.base.lastModified}); the default is now ${dflt.apiName} v${dflt.activeVersion.number} (${dflt.activeVersion.lastModified}). Rebuild it.` };
  });
}
