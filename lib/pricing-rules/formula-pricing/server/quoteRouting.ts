/**
 * Quote routing for formula pricing: the org settings it depends on, the Procedure Plan that sends each quote to its
 * pricing procedure, and the per-quote selection. Mutually exclusive routing:
 *   quote's Pricing Procedure field = <combined procedure>  →  that combined procedure (default steps + formulas)
 *   field blank or anything else                            →  the org's default pricing procedure
 * One RuleBased PricingProcedure section, one option per combined procedure + a lowest-priority default option, so
 * exactly one procedure prices a quote. This needs the org's "Exclude Default and Sales Transaction Type Pricing
 * Procedures" setting ON (otherwise Salesforce re-runs the default after the plan and overwrites the formula prices).
 * Plan criteria read the Quote field directly (Salesforce: the criterion field must belong to the plan's primary object).
 * Everything org-specific — default procedure, context definition, Quote mapping, picklist values — is read from the org.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { metadataDeploy, metadataRetrieve, pollDeployStatus, pollRetrieveStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { SELECTOR, mappingsReading, packageXml } from "../selector";
import { canonicalCombined, discoverDefault } from "./combinedProcedure";
import { enabledRules, ruleSignature, type FormulaRule } from "../design";
import { selectorState } from "./selectorSetup";
import { formulaStore, type FormulaStoreContext } from "./store";
import { UNIFIED_MARKER } from "@/lib/pricing-rules/unified/build";
import type { PricingSetupHealth } from "@/lib/pricing/pricingSetupHealth";
import { diagnosePricingFailure, pricingSetupApi, type PricingDiagnosis } from "@/lib/pricing/server/pricingDiagnosis";
import { quotePricingProcedure, reconcileSavedQuote, type QuoteReconciliation } from "@/lib/pricing/server/quoteReconciliation";
import { traceExecution } from "@/lib/pricing/server/pricingTrace";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;

export const PLAN = { developerName: "OmniCloud_Quote_Pricing_Plan", label: "OmniCloud Quote Pricing Plan", subSection: "DefaultPricing" } as const;

/** The object a procedure plan routes (Quote, or Order for orders created from routed quotes) and how it's labelled. */
export interface PlanTarget { developerName: string; label: string; object: string; itemObject: string; description: string; sectionDescription: string }
export const QUOTE_TARGET: PlanTarget = {
  developerName: PLAN.developerName, label: PLAN.label, object: "Quote", itemObject: "QuoteLineItem",
  description: "OmniCloud RCA Accelerator: routes quotes to a formula pricing procedure by the Quote Pricing Procedure field; every other quote to the org's default pricing procedure.",
  sectionDescription: "Formula-selected quotes → combined procedure; all others → the org's default pricing procedure.",
};

/* ── Org settings (Setup → Revenue Settings) ── */

export interface OrgPricingSettings { orchestration: boolean | null; excludeDefault: boolean | null }

/** "Procedure Plan Orchestration for Pricing" = enableRevUnifiedSetup; "Exclude Default and Sales Transaction Type Pricing Procedures" = skipOrgSttPricing. */
export async function orgPricingSettings(client: SalesforceClient): Promise<OrgPricingSettings> {
  // Retrieved at the org's LATEST API version: these settings fields don't exist in older versions (they'd read as missing).
  const v = (await latestApiVersion(client)).replace(/^v/, "");
  const res = await client.metadataSoapCall("retrieve", `<retrieve xmlns="http://soap.sforce.com/2006/04/metadata"><retrieveRequest><apiVersion>${v}</apiVersion><singlePackage>true</singlePackage><unpackaged><types><members>RevenueManagement</members><name>Settings</name></types><version>${v}</version></unpackaged></retrieveRequest></retrieve>`);
  const started = { id: tag(res, "id") ?? "" };
  void metadataRetrieve;
  const st = await pollRetrieveStatus(client, started.id);
  if (!st.success || !st.zipFileBase64) return { orchestration: null, excludeDefault: null };
  const zip = await JSZip.loadAsync(Buffer.from(st.zipFileBase64, "base64"));
  const f = Object.values(zip.files).find(x => /RevenueManagement\.settings$/i.test(x.name));
  const xml = f ? await f.async("string") : "";
  const b = (t: string) => { const v = tag(xml, t); return v === null ? null : v === "true"; };
  return { orchestration: b("enableRevUnifiedSetup"), excludeDefault: b("skipOrgSttPricing") };
}

/** Org-wide change — only on an explicit admin confirmation. Orchestration must already be on. */
export async function setExcludeDefault(client: SalesforceClient, value: boolean, confirm: boolean): Promise<{ before: OrgPricingSettings; after: OrgPricingSettings; changed: boolean }> {
  if (!confirm) throw new Error("This changes how every quote in the org is priced. Confirm it explicitly.");
  const before = await orgPricingSettings(client);
  if (value && before.orchestration !== true) throw new Error("Turn on Procedure Plan Orchestration for Pricing first (Setup → Revenue Settings).");
  if (before.excludeDefault === value) return { before, after: before, changed: false };
  const zip = new JSZip();
  zip.file("package.xml", packageXml({ Settings: ["RevenueManagement"] }, await latestApiVersion(client)));
  zip.file("settings/RevenueManagement.settings", `<?xml version="1.0" encoding="UTF-8"?>\n<RevenueManagementSettings xmlns="http://soap.sforce.com/2006/04/metadata">\n    <skipOrgSttPricing>${value}</skipOrgSttPricing>\n</RevenueManagementSettings>\n`);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  const st = await pollDeployStatus(client, started.id, { timeoutMs: 300_000 });
  if (!st.success) throw new Error(`Salesforce didn't change the setting: ${st.componentFailures.map(x => x.problem).join("; ") || st.errorMessage || st.status}`);
  const after = await orgPricingSettings(client);
  return { before, after, changed: true };
}

/* ── Procedure Plan ── */

export interface PlanOptionState { id: string; priority: number; procedure: string | null; criteriaLogic: string | null; criteria: { sequence: number; operator: string; field: string; value: string | null }[] }
export interface PlanState {
  definitionId: string | null; developerName: string | null; ours: boolean; otherQuotePlans: string[];
  version: { id: string; active: boolean; contextDefinition: string | null; readMapping: string | null } | null;
  section: { id: string; resolution: string } | null;
  options: PlanOptionState[];
}

export async function planState(client: SalesforceClient, target: PlanTarget = QUOTE_TARGET): Promise<PlanState> {
  const defs = (await client.query<Row>("SELECT Id, DeveloperName, PrimaryObject, ProcessType, SubType FROM ProcedurePlanDefinition")).records;
  const ours = defs.find(d => d.DeveloperName === target.developerName);
  const otherQuotePlans = defs.filter(d => d !== ours && d.PrimaryObject === target.object).map(d => String(d.DeveloperName));
  const empty: PlanState = { definitionId: null, developerName: null, ours: false, otherQuotePlans, version: null, section: null, options: [] };
  if (!ours) return empty;
  const [v] = (await client.query<Row>(`SELECT Id, IsActive, ContextDefinition, DefaultReadContextMapping FROM ProcedurePlanDefinitionVersion WHERE ProcedurePlanDefinitionId = '${soqlEscape(String(ours.Id))}' ORDER BY Rank LIMIT 1`)).records;
  const st: PlanState = { ...empty, definitionId: String(ours.Id), developerName: target.developerName, ours: true, version: v ? { id: String(v.Id), active: v.IsActive === true, contextDefinition: s(v.ContextDefinition), readMapping: s(v.DefaultReadContextMapping) } : null };
  if (!v) return st;
  const [sec] = (await client.query<Row>(`SELECT Id, ResolutionType FROM ProcedurePlanSection WHERE ProcedurePlanVersionId = '${soqlEscape(String(v.Id))}' AND SectionType = 'PricingProcedure' AND SubSectionType = '${PLAN.subSection}' LIMIT 1`)).records;
  if (!sec) return st;
  st.section = { id: String(sec.Id), resolution: String(sec.ResolutionType) };
  const opts = (await client.query<Row>(`SELECT Id, Priority, ExpressionSetApiName, CriteriaLogic FROM ProcedurePlanOption WHERE ProcedurePlanSectionId = '${soqlEscape(String(sec.Id))}' ORDER BY Priority`)).records;
  const crit = opts.length ? (await client.query<Row>(`SELECT ProcedurePlanOptionId, Sequence, Operator, FieldPath, ActualValue FROM ProcedurePlanCriterion WHERE ProcedurePlanOptionId IN (${opts.map(o => `'${o.Id}'`).join(",")}) ORDER BY Sequence`)).records : [];
  st.options = opts.map(o => ({ id: String(o.Id), priority: Number(o.Priority), procedure: s(o.ExpressionSetApiName), criteriaLogic: s(o.CriteriaLogic),
    criteria: crit.filter(c => c.ProcedurePlanOptionId === o.Id).map(c => ({ sequence: Number(c.Sequence), operator: String(c.Operator), field: String(c.FieldPath), value: s(c.ActualValue) })) }));
  return st;
}

/** The options the plan should have: one per combined procedure (Equals), then the default (blank, or none of them). */
export function desiredOptions(combined: string[], defaultProcedure: string, field: string): { procedure: string; logic: string; criteria: { operator: string; value: string | null }[] }[] {
  type Opt = { procedure: string; logic: string; criteria: { operator: string; value: string | null }[] };
  const out: Opt[] = combined.map(name => ({ procedure: name, logic: "1", criteria: [{ operator: "Equals", value: name }] }));
  const notAny = combined.map(name => ({ operator: "NotEquals", value: name as string | null }));
  out.push({ procedure: defaultProcedure, logic: combined.length ? `1 OR (${combined.map((_, i) => i + 2).join(" AND ")})` : "1", criteria: [{ operator: "IsNull", value: null }, ...notAny] });
  void field;
  return out;
}

/** Does the plan in the org route exactly as desired? */
export function planMatches(st: PlanState, want: ReturnType<typeof desiredOptions>, field: string): string[] {
  const problems: string[] = [];
  if (!st.version) return ["The plan has no version."];
  if (!st.section) return ["The plan has no pricing section."];
  if (st.section.resolution !== "RuleBased") problems.push("The pricing section isn't rule-based.");
  if (st.options.length !== want.length) problems.push(`The plan has ${st.options.length} options; ${want.length} expected.`);
  want.forEach((w, i) => {
    const o = st.options[i];
    if (!o) return;
    if (o.procedure !== w.procedure) problems.push(`Option ${i + 1} runs ${o.procedure}; ${w.procedure} expected.`);
    const got = o.criteria.map(c => `${c.operator}:${c.field}:${c.value ?? ""}`).join("|");
    const exp = w.criteria.map(c => `${c.operator}:${field}:${c.value ?? ""}`).join("|");
    if (got !== exp) problems.push(`Option ${i + 1} criteria are ${got || "none"}; expected ${exp}.`);
    if ((o.criteriaLogic ?? "") !== w.logic) problems.push(`Option ${i + 1} logic is ${o.criteriaLogic}; expected ${w.logic}.`);
  });
  return problems;
}

/** Creates or rebuilds the plan so it routes the given combined procedures and the default. Leaves the version active. */
export async function applyPlan(ctx: Pick<FormulaStoreContext, "client">, combined: string[], target: PlanTarget = QUOTE_TARGET): Promise<{ state: PlanState; created: boolean; problems: string[]; steps: string[] }> {
  const client = ctx.client;
  const steps: string[] = [];
  const dflt = await discoverDefault(client);
  const before = await planState(client, target);
  if (!before.ours && before.otherQuotePlans.length) throw new Error(`This org already has a${/^[AEIOU]/.test(target.object) ? "n" : ""} ${target.object} procedure plan (${before.otherQuotePlans.join(", ")}). Salesforce allows one; an admin has to add the routing to it.`);
  for (const c of combined) {
    const [es] = (await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(c)}' LIMIT 1`)).records;
    if (!es) throw new Error(`Pricing procedure ${c} doesn't exist in this org.`);
  }
  // Context definition picklist value (custom definitions are listed by Id, standard ones by name) and the Quote mapping.
  const [cd] = (await client.query<Row>(`SELECT Id FROM ContextDefinition WHERE DeveloperName = '${soqlEscape(dflt.contextDefinition)}' LIMIT 1`)).records;
  const describe = await client.describeObject("ProcedurePlanDefinitionVersion");
  const values = (describe.fields.find(f => f.name === "ContextDefinition") as unknown as { picklistValues?: { value: string }[] } | undefined)?.picklistValues?.map(p => p.value) ?? [];
  const ctxValue = values.find(v => cd && (v === cd.Id || v === String(cd.Id).slice(0, 15))) ?? values.find(v => v === dflt.contextDefinition) ?? values.find(v => v === `${dflt.contextDefinition}__stdctx`);
  if (!ctxValue) throw new Error(`Context definition ${dflt.contextDefinition} can't be chosen for a procedure plan in this org.`);
  const sel = await selectorState(client);
  const mappings = mappingsReading(sel.contextXml, "SalesTransaction", target.object).filter(m => mappingsReading(sel.contextXml, "SalesTransactionItem", target.itemObject).includes(m));
  const mapping = mappings[0];
  if (!mapping) throw new Error(`No context mapping in ${dflt.contextDefinition} reads both ${target.object} and ${target.itemObject}.`);

  let definitionId = before.definitionId, versionId = before.version?.id ?? null, created = false;
  if (!definitionId) {
    const r = await client.createRecord("ProcedurePlanDefinition", { DeveloperName: target.developerName, MasterLabel: target.label, PrimaryObject: target.object, ProcessType: "Default", SubType: "RevenueCloud", Description: target.description });
    definitionId = String(r.id); created = true; steps.push(`Created procedure plan ${target.developerName} (${definitionId}).`);
  }
  if (!versionId) {
    const r = await client.createRecord("ProcedurePlanDefinitionVersion", { ProcedurePlanDefinitionId: definitionId, DeveloperName: `${target.developerName}_V1`, EffectiveFrom: new Date(Date.now() - 60_000).toISOString(), ContextDefinition: ctxValue, DefaultReadContextMapping: mapping, DefaultSaveContextMapping: mapping, IsActive: false, Rank: 1 });
    versionId = String(r.id); steps.push(`Created plan version ${versionId} (inactive) on ${dflt.contextDefinition} / ${mapping}.`);
  } else if (before.version?.active) {
    await client.updateRecord("ProcedurePlanDefinitionVersion", versionId, { IsActive: false });
    steps.push("Deactivated the plan version to change it (Salesforce doesn't allow changes to an active version).");
  }
  // Replace the routing section (children first).
  if (before.section) {
    for (const o of before.options) {
      const crit = (await client.query<Row>(`SELECT Id FROM ProcedurePlanCriterion WHERE ProcedurePlanOptionId = '${o.id}'`)).records;
      for (const c of crit) await client.deleteRecord("ProcedurePlanCriterion", String(c.Id));
      await client.deleteRecord("ProcedurePlanOption", o.id);
    }
    await client.deleteRecord("ProcedurePlanSection", before.section.id);
    steps.push("Removed the previous routing section.");
  }
  const sec = await client.createRecord("ProcedurePlanSection", { ProcedurePlanVersionId: versionId, SectionType: "PricingProcedure", SubSectionType: PLAN.subSection, Sequence: 1, ResolutionType: "RuleBased", IsInherited: false, Phase: "0", Description: target.sectionDescription });
  const want = desiredOptions(combined, dflt.apiName, SELECTOR.fieldApiName);
  for (const [i, w] of want.entries()) {
    const [def] = (await client.toolingQuery<Row>(`SELECT Id FROM ExpressionSetDefinition WHERE DeveloperName = '${soqlEscape(w.procedure)}' LIMIT 1`)).records;
    if (!def) throw new Error(`Pricing procedure ${w.procedure} wasn't found.`);
    const opt = await client.createRecord("ProcedurePlanOption", { ProcedurePlanSectionId: sec.id, ExpressionSetDefinitionId: def.Id, Priority: i + 1, CriteriaLogic: w.logic, ReadContextMapping: mapping, SaveContextMapping: mapping });
    for (const [k, c] of w.criteria.entries()) {
      await client.createRecord("ProcedurePlanCriterion", { ProcedurePlanOptionId: opt.id, Sequence: k + 1, Operator: c.operator, ObjectField: SELECTOR.fieldApiName, FieldPath: SELECTOR.fieldApiName, ActualValue: c.value, DataType: "Text" });
    }
  }
  steps.push(`Created the routing section with ${want.length} options: ${want.map((w, i) => `${i + 1}. ${w.procedure}`).join("; ")}.`);
  await client.updateRecord("ProcedurePlanDefinitionVersion", versionId!, { IsActive: true });
  steps.push("Activated the plan version.");
  const state = await planState(client, target);
  const problems = [...planMatches(state, want, SELECTOR.fieldApiName), ...(state.version?.active ? [] : ["The plan version isn't active."])];
  return { state, created, problems, steps };
}

/* ── Plan default kept in step with the org default ── */

/** The procedure a plan runs when the record's Pricing Procedure is blank (its IsNull option). */
export const planCatchAll = (plan: PlanState): string | null => plan.options.find(o => o.criteria.some(c => c.operator === "IsNull"))?.procedure ?? null;

/** The org's default pricing procedure (active pricing recipe) by API name: two light queries, no metadata retrieve. Null when the org has none. */
export async function orgDefaultProcedureName(client: SalesforceClient): Promise<string | null> {
  const [recipe] = (await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1")).records;
  const id = s(recipe?.DefaultPricingProcedureId);
  if (!id) return null;
  return s((await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(id)}'`)).records[0]?.DeveloperName);
}

export interface PlanDefaultSync { changed: boolean; from: string | null; to: string | null; message: string | null; problems: string[] }

const syncing = new Map<string, Promise<PlanDefaultSync>>();

/**
 * The app's plan copies the org default into its catch-all route when the plan is built. When an admin later picks another
 * default (Setup → pricing recipe), records with a blank Pricing Procedure kept running the OLD default, so the new default's
 * own steps (formulas, amount and custom discounts) never ran. This re-points the catch-all at the org's current default.
 * Only the app's own plan is touched, only when the two differ, and every other route is kept. One rebuild at a time per org.
 */
export async function syncPlanDefault(client: SalesforceClient, target: PlanTarget = QUOTE_TARGET): Promise<PlanDefaultSync> {
  const key = `${client.instanceUrl}|${target.developerName}`;
  const running = syncing.get(key);
  if (running) return running;
  const job = (async (): Promise<PlanDefaultSync> => {
    const plan = await planState(client, target);
    const from = planCatchAll(plan);
    if (!plan.ours || !plan.version?.active || !from) return { changed: false, from, to: from, message: null, problems: [] };
    const to = await orgDefaultProcedureName(client);
    if (!to || to === from) return { changed: false, from, to: to ?? from, message: null, problems: [] };
    const routed = [...new Set(plan.options.map(o => o.procedure).filter((p): p is string => !!p && p !== from && p !== to))];
    const r = await applyPlan({ client }, routed, target);
    const now = planCatchAll(r.state);
    return now === to && !r.problems.length
      ? { changed: true, from, to, message: `The org's default pricing procedure is now ${to}, so ${target.object.toLowerCase()}s without a Pricing Procedure are priced with it (was ${from}).`, problems: [] }
      : { changed: now !== from, from, to: now, message: null, problems: r.problems.length ? r.problems : [`The ${target.label} still runs ${now ?? "nothing"} for blank ${target.object.toLowerCase()}s; ${to} expected.`] };
  })();
  syncing.set(key, job);
  try { return await job; } finally { syncing.delete(key); }
}

/* ── Per quote ── */

export interface QuoteProcedureOptions {
  /** routed = the quote pricing plan already routes it; a unified procedure that isn't routed yet is added to the plan when chosen. */
  quoteId: string; current: string | null; options: { apiName: string; label: string; routed: boolean }[];
  /** The procedure that prices a quote whose Pricing Procedure is blank: the plan's catch-all option (IsNull), else the org default. */
  defaultProcedure: string;
  /** The org's default pricing procedure (active pricing recipe). Differs from defaultProcedure when the plan's catch-all points elsewhere. */
  orgDefaultProcedure: string;
  ready: boolean; reasons: string[];
  /** Products on this quote that a routed formula procedure has formulas for (so the user knows to pick it). */
  formulaProducts: { procedure: string; label: string; products: string[] }[];
}

/** Procedures a quote can be routed to: the combined procedures the plan routes (plus the default = blank). */
export async function quoteProcedureOptions(ctx: FormulaStoreContext, quoteId: string): Promise<QuoteProcedureOptions> {
  const client = ctx.client;
  const reasons: string[] = [];
  const describe = await client.describeObject("Quote");
  const fieldOk = describe.fields.some(f => f.name === SELECTOR.fieldApiName);
  if (!fieldOk) reasons.push("The Quote Pricing Procedure field isn't set up (or you don't have access to it).");
  const current = fieldOk ? s((await client.query<Row>(`SELECT ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records[0]?.[SELECTOR.fieldApiName]) : null;
  const [plan, settings, dflt, saved] = await Promise.all([planState(client), orgPricingSettings(client), discoverDefault(client), formulaStore().load(ctx)]);
  if (!plan.version?.active) reasons.push("The quote pricing plan isn't active.");
  if (settings.orchestration !== true) reasons.push("Procedure Plan Orchestration for Pricing is off.");
  if (settings.excludeDefault !== true) reasons.push("Exclude Default and Sales Transaction Type Pricing Procedures is off, so Salesforce would re-price with the default.");
  // Blank quotes go to the plan's catch-all option (criteria "Pricing Procedure is blank"), which can differ from the org
  // default when the default was changed after the plan was saved. Every OTHER option is a procedure the quote can be routed to.
  const catchAll = plan.options.find(o => o.criteria.some(c => c.operator === "IsNull"))?.procedure ?? null;
  const blankProcedure = catchAll ?? dflt.apiName;
  const routed = [...new Set(plan.options.map(o => o.procedure).filter((p): p is string => !!p && p !== blankProcedure))];
  const labels = new Map((saved.combined ?? []).map(c => [c.apiName, c.label]));
  const lineProducts = (await client.query<Row>(`SELECT Product2Id, Product2.Name FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`)).records.map(l => ({ id: String(l.Product2Id).slice(0, 15), name: String((l.Product2 as Row | undefined)?.Name ?? l.Product2Id) }));
  const formulaProducts = routed.map(a => {
    const rules = (saved.combined ?? []).find(c => c.apiName === a)?.rules ?? [];
    const everyProduct = rules.some(r => !r.products.length);
    const ids = new Set(rules.flatMap(r => r.products.map(p => p.id.slice(0, 15))));
    return { procedure: a, label: labels.get(a) ?? a, products: [...new Set(lineProducts.filter(l => everyProduct || ids.has(l.id)).map(l => l.name))] };
  }).filter(x => x.products.length);
  // Active unified procedures (Unified Pricing Procedure card) can be chosen too; the plan gets an option for one when it's chosen.
  const unifiedRows = (await client.query<Row>(`SELECT ExpressionSet.ApiName, ExpressionSet.Name FROM ExpressionSetVersion WHERE IsActive = true AND Description LIKE '${soqlEscape(UNIFIED_MARKER)}%' ORDER BY CreatedDate DESC LIMIT 200`)).records;
  const unified = new Map<string, string>();
  for (const r of unifiedRows) { const es = (r.ExpressionSet ?? {}) as Row; const a = s(es.ApiName); if (a && a !== blankProcedure && !unified.has(a)) unified.set(a, s(es.Name) ?? a); }
  const options = [...routed.map(a => ({ apiName: a, label: labels.get(a) ?? unified.get(a) ?? a, routed: true })), ...[...unified].filter(([a]) => !routed.includes(a)).map(([a, label]) => ({ apiName: a, label, routed: false }))];
  return { quoteId, current, options, defaultProcedure: blankProcedure, orgDefaultProcedure: dflt.apiName, ready: reasons.length === 0, reasons, formulaProducts };
}

export async function setQuoteProcedure(ctx: FormulaStoreContext, quoteId: string, apiName: string | null): Promise<QuoteProcedureOptions> {
  const opts = await quoteProcedureOptions(ctx, quoteId);
  const chosen = apiName ? opts.options.find(o => o.apiName === apiName) : null;
  if (apiName && !chosen) throw new Error(`${apiName} isn't a pricing procedure the quote pricing plan routes to.`);
  if (chosen && !chosen.routed) {
    // A unified procedure the plan doesn't route yet: add it as one more option (the options already there are kept).
    const r = await applyPlan(ctx, [...opts.options.filter(o => o.routed).map(o => o.apiName), chosen.apiName]);
    if (r.problems.length) throw new Error(`The quote pricing plan couldn't route ${chosen.apiName}: ${r.problems.join(" ")}`);
  }
  await ctx.client.updateRecord("Quote", quoteId, { [SELECTOR.fieldApiName]: apiName || null });
  return quoteProcedureOptions(ctx, quoteId);
}

export interface SavedQuotePricing {
  quoteId: string; quoteNumber: string | null; procedure: string | null; currency: string | null;
  saved: { ok: boolean; message: string; calculationStatus: string | null; lastPricedDate: string | null };
  grandTotal: number | null;
  lines: { id: string; product: string | null; quantity: number | null; listPrice: number | null; netUnitPrice: number | null; netTotalPrice: number | null }[];
  /** When Salesforce didn't save prices: what in the org's pricing setup stops it (read from the org). */
  setup?: PricingSetupHealth | null;
  /** When Salesforce didn't save prices: which stage failed, and whether the org data confirms it. */
  diagnosis?: PricingDiagnosis | null;
  /** When it did: the saved prices compared with Salesforce running the same procedure in memory. */
  reconciliation?: QuoteReconciliation | null;
}

export { pricingSetupApi };

/** Prices the quote in Salesforce and SAVES it (Place Sales Transaction, Force — the plan decides the procedure), then reads the saved lines. */
export async function priceAndSaveQuote(ctx: FormulaStoreContext, quoteId: string): Promise<SavedQuotePricing> {
  const client = ctx.client;
  const [{ rampApiFor }, { repriceQuote }, { resolveQuoteCurrency }] = await Promise.all([import("@/lib/ramp/server/api"), import("@/lib/ramp/server/runner"), import("@/lib/quotes/server/currency")]);
  // A quote with a blank Pricing Procedure must be priced with the org's CURRENT default (best effort; never blocks pricing).
  await syncPlanDefault(client).catch(() => null);
  const r = await repriceQuote(rampApiFor(client, client.apiVersion), quoteId);
  // Not saved: read the org so the user sees the real cause, not only Salesforce's generic message.
  const diagnosis = r.ok ? null : await diagnosePricingFailure(client, r.message);
  const out = await readSavedQuote(ctx, quoteId, { ok: r.ok, message: r.message, calculationStatus: r.quote.calculationStatus, lastPricedDate: r.quote.lastPricedDate }, await resolveQuoteCurrency(client, quoteId).catch(() => null));
  // Saved: compare what Salesforce stored with the procedure's own result. A failed check is reported, never thrown.
  const procedure = await quotePricingProcedure(client, quoteId, SELECTOR.fieldApiName).catch(() => null);
  const reconciliation = r.ok ? await reconcileSavedQuote(client, quoteId, procedure).catch(e => ({ ok: false, decimals: 2, checked: 0, findings: [], mismatches: [], notChecked: [{ scope: "Quote", field: "reconciliation", reason: e instanceof Error ? e.message : String(e) }], techniques: [], procedure, currency: out.currency, expectedError: null }) as QuoteReconciliation) : null;
  await traceExecution(ctx.orgId, procedure, {
    at: new Date().toISOString(), quoteId, quoteNumber: out.quoteNumber,
    request: { endpoint: "Place Sales Transaction", pricingPref: "Force" },
    response: out.saved,
    diagnosis: diagnosis ? { category: diagnosis.category, confirmed: diagnosis.confirmed, problems: diagnosis.problems } : null,
    reconciliation: reconciliation ? { ok: reconciliation.ok, checked: reconciliation.checked, mismatches: reconciliation.mismatches.map(m => ({ scope: m.scope, field: m.field, expected: m.expected, saved: m.saved })), notChecked: reconciliation.notChecked.length } : null,
  });
  return { ...out, setup: diagnosis?.setup ?? null, diagnosis, reconciliation };
}

export async function readSavedQuote(ctx: FormulaStoreContext, quoteId: string, saved: SavedQuotePricing["saved"], currency: string | null): Promise<SavedQuotePricing> {
  const [q] = (await ctx.client.query<Row>(`SELECT QuoteNumber, GrandTotal, ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records;
  const lines = (await ctx.client.query<Row>(`SELECT Id, Product2.Name, Quantity, ListPrice, NetUnitPrice, NetTotalPrice FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}' ORDER BY LineNumber`)).records;
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  return {
    quoteId, quoteNumber: s(q?.QuoteNumber), procedure: s(q?.[SELECTOR.fieldApiName]), currency, saved, grandTotal: n(q?.GrandTotal),
    lines: lines.map(l => ({ id: String(l.Id), product: s((l.Product2 as Row | undefined)?.Name), quantity: n(l.Quantity), listPrice: n(l.ListPrice), netUnitPrice: n(l.NetUnitPrice), netTotalPrice: n(l.NetTotalPrice) })),
  };
}

/* ── Automatic routing ── */

export interface RoutingSetupResult { ready: boolean; steps: string[]; problems: string[] }

/**
 * Everything a quote needs to be priced by the active combined procedure: the Quote selector (field, permission set,
 * context attribute), the procedure plan, and "Exclude Default and Sales Transaction Type Pricing Procedures". Runs
 * right after the user confirms Activate, so formulas work on quotes without a separate setup step. Quotes that aren't
 * routed keep the default pricing (the plan's last option runs the org's default procedure). Each part is skipped
 * when it's already right; a part that fails is reported, never hidden.
 */
export async function ensureQuoteRouting(ctx: FormulaStoreContext): Promise<RoutingSetupResult> {
  const steps: string[] = [], problems: string[] = [];
  const attempt = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (err) { problems.push(`${label}: ${err instanceof Error ? err.message : String(err)}`); }
  };
  let st = await routingStatus(ctx);
  if (!st.selector.ready) await attempt("Quote Pricing Procedure field", async () => {
    const { assignToSelf, deployContext, deployField } = await import("./selectorSetup");
    const field = await deployField(ctx.client, false);
    if (!field.success) throw new Error(field.problems.join("; ") || "Salesforce rejected the field.");
    const assign = await assignToSelf(ctx.client);
    if (!assign.assigned) throw new Error(assign.message);
    const context = await deployContext(ctx.client, false);
    if (!context.success) throw new Error(context.problems.join("; ") || "Salesforce rejected the context attribute.");
    steps.push("Set up the Quote Pricing Procedure field, its permission set and context attribute.");
  });
  st = await routingStatus(ctx);
  const active = st.combined.filter(c => c.active).map(c => c.apiName);
  if (active.length && (!st.plan.version?.active || st.planProblems.length)) await attempt("Quote pricing plan", async () => {
    const r = await applyPlan(ctx, active);
    steps.push(...r.steps);
    if (r.problems.length) throw new Error(r.problems.join(" "));
  });
  if (st.settings.excludeDefault !== true) await attempt("Exclude Default and Sales Transaction Type Pricing Procedures", async () => {
    const r = await setExcludeDefault(ctx.client, true, true);
    if (r.changed) steps.push("Turned on \"Exclude Default and Sales Transaction Type Pricing Procedures\" (quotes without formulas still get default pricing through the plan).");
  });
  st = await routingStatus(ctx);
  return { ready: st.ready, steps, problems };
}

export interface AutoRouteResult { procedure: string | null; label: string | null; products: string[]; changed: boolean; message: string | null }

/**
 * Routes a quote to the active combined procedure when any of the given products (or every product) has an active
 * formula — so adding a product with a formula prices it with that formula. A quote whose Pricing Procedure is already
 * set is left as the user chose it.
 */
export async function autoRouteQuote(ctx: FormulaStoreContext, quoteId: string, productIds: string[]): Promise<AutoRouteResult> {
  const none: AutoRouteResult = { procedure: null, label: null, products: [], changed: false, message: null };
  const saved = await formulaStore().load(ctx);
  if (!enabledRules(saved.rules).length) return none;
  const canonical = await canonicalCombined(ctx);
  if (!canonical?.activeVersion) return none;
  const record = (saved.combined ?? []).find(c => c.apiName === canonical.apiName && c.versionNumber === canonical.activeVersion!.number);
  const rules = enabledRules(record?.rules ?? []);
  const ids = new Set(productIds.map(p => p.slice(0, 15)));
  const matched = rules.filter(r => !r.products.length || r.products.some(p => ids.has(p.id.slice(0, 15))));
  if (!matched.length) return none;
  const products = [...new Set(matched.flatMap(r => r.products.length ? r.products.filter(p => ids.has(p.id.slice(0, 15))).map(p => p.name) : ["every product"]))];
  const base = { procedure: canonical.apiName, label: canonical.label, products };
  const describe = await ctx.client.describeObject("Quote");
  if (!describe.fields.some(f => f.name === SELECTOR.fieldApiName)) return { ...base, changed: false, message: `These products have formulas, but the Quote Pricing Procedure field isn't set up, so Salesforce uses the default pricing. Activate the formulas again to set it up.` };
  const current = s((await ctx.client.query<Row>(`SELECT ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records[0]?.[SELECTOR.fieldApiName]);
  if (current) return { ...base, procedure: current, changed: false, message: current === canonical.apiName ? null : `This quote is set to ${current}, so the formulas for ${products.join(", ")} don't apply.` };
  const plan = await planState(ctx.client);
  if (!plan.version?.active || !plan.options.some(o => o.procedure === canonical.apiName)) return { ...base, changed: false, message: `These products have formulas, but the quote pricing plan doesn't route to ${canonical.label} yet, so Salesforce uses the default pricing. Activate the formulas again to set it up.` };
  await ctx.client.updateRecord("Quote", quoteId, { [SELECTOR.fieldApiName]: canonical.apiName });
  return { ...base, changed: true, message: `Priced with ${canonical.label}: formulas apply to ${products.join(", ")}.` };
}

/* ── Overall status for the card ── */

export interface RoutingStatus {
  settings: OrgPricingSettings;
  selector: Awaited<ReturnType<typeof selectorState>> extends infer T ? Omit<T & object, "contextXml"> : never;
  defaultProcedure: { apiName: string; version: number; lastModified: string };
  combined: { apiName: string; label: string; versionNumber: number; upToDate: boolean; defaultChanged: boolean; formulasChanged: boolean; active: boolean }[];
  plan: PlanState;
  planProblems: string[];
  ready: boolean;
}

export async function routingStatus(ctx: FormulaStoreContext): Promise<RoutingStatus> {
  const client = ctx.client;
  const [settings, sel, dflt, plan, saved, canonical] = await Promise.all([orgPricingSettings(client), selectorState(client), discoverDefault(client), planState(client), formulaStore().load(ctx), canonicalCombined(ctx)]);
  const { contextXml: _x, ...selector } = sel;
  // Only THE canonical combined procedure is reported and routed (never a second one).
  const record = canonical?.activeVersion ? (saved.combined ?? []).find(c => c.apiName === canonical.apiName && c.versionNumber === canonical.activeVersion!.number) ?? null : null;
  const combined = canonical ? [(() => {
    // Out of date when the default procedure changed OR the saved formulas differ from the ones the active version has.
    const defaultChanged = !record || !(record.base.versionId === dflt.activeVersion.id && record.base.lastModified === dflt.activeVersion.lastModified);
    const key = (rs: FormulaRule[]) => JSON.stringify(enabledRules(rs).map(r => [r.id, r.name, ruleSignature(r)]));
    const formulasChanged = !record || key(record.rules) !== key(saved.rules);
    return { apiName: canonical.apiName, label: canonical.label, versionNumber: canonical.activeVersion?.number ?? canonical.versions[0]?.number ?? 0, active: !!canonical.activeVersion, defaultChanged, formulasChanged, upToDate: !defaultChanged && !formulasChanged };
  })()] : [];
  const want = desiredOptions(combined.filter(c => c.active).map(c => c.apiName), dflt.apiName, SELECTOR.fieldApiName);
  const planProblems = plan.ours ? planMatches(plan, want, SELECTOR.fieldApiName) : ["No quote pricing plan yet."];
  const ready = settings.orchestration === true && settings.excludeDefault === true && selector.ready && combined.some(c => c.active && c.upToDate) && !!plan.version?.active && planProblems.length === 0;
  return { settings, selector, defaultProcedure: { apiName: dflt.apiName, version: dflt.activeVersion.number, lastModified: dflt.activeVersion.lastModified }, combined, plan, planProblems, ready };
}
