/**
 * Which pricing procedures the connected org depends on, so nothing the app does (and nothing the user does from the app)
 * removes, deactivates or replaces one of them without a warning. Everything is read from the org:
 *   - the active pricing recipe's default procedure (PricingRecipe.DefaultPricingProcedureId)
 *   - each active procedure plan's routes, and which route is the catch-all (an IsNull criterion)
 * Salesforce also keeps a SEPARATE default selection (Setup → Revenue Settings → Set Up Salesforce Pricing). It can't be read
 * through any API, so the app never claims to know it — it only explains it (SETUP_SELECTION_NOTE).
 */
import type { PricingSetupApi } from "../pricingSetupHealth";
import { SETUP_SELECTION_NOTE } from "../setupSelectionNote";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);
const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export { SETUP_SELECTION_NOTE };

export interface ProtectedProcedure { apiName: string; reasons: string[] }
export interface ProcedureDependencies {
  recipeDefault: string | null;
  /** plan developer name → the procedure its catch-all (IsNull) option routes to */
  planDefaults: { plan: string; procedure: string }[];
  /** every procedure an active plan routes to */
  planRoutes: { plan: string; procedure: string }[];
  protected: ProtectedProcedure[];
}

export async function procedureDependencies(api: PricingSetupApi): Promise<ProcedureDependencies> {
  const [recipe] = await api.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1").catch(() => [] as Row[]);
  const defId = s(recipe?.DefaultPricingProcedureId);
  const [es] = defId ? await api.query<Row>(`SELECT ApiName FROM ExpressionSet WHERE ExpressionSetDefinitionId = '${esc(defId)}' LIMIT 1`).catch(() => [] as Row[]) : [];
  const recipeDefault = s(es?.ApiName);
  const opts = await api.query<Row>("SELECT Id, ExpressionSetApiName, ProcedurePlanSection.ProcedurePlanVersion.ProcedurePlanDefinition.DeveloperName FROM ProcedurePlanOption WHERE ProcedurePlanSection.ProcedurePlanVersion.IsActive = true").catch(() => [] as Row[]);
  const catchAll = new Set((await api.query<Row>("SELECT ProcedurePlanOptionId FROM ProcedurePlanCriterion WHERE Operator = 'IsNull' AND ProcedurePlanOption.ProcedurePlanSection.ProcedurePlanVersion.IsActive = true").catch(() => [] as Row[])).map(r => s(r.ProcedurePlanOptionId)).filter(Boolean) as string[]);
  const planOf = (o: Row) => s((((o.ProcedurePlanSection as Row | undefined)?.ProcedurePlanVersion as Row | undefined)?.ProcedurePlanDefinition as Row | undefined)?.DeveloperName) ?? "a procedure plan";
  const planRoutes = opts.filter(o => s(o.ExpressionSetApiName)).map(o => ({ plan: planOf(o), procedure: s(o.ExpressionSetApiName)! }));
  const planDefaults = opts.filter(o => catchAll.has(String(o.Id).slice(0, 15)) || catchAll.has(String(o.Id))).filter(o => s(o.ExpressionSetApiName)).map(o => ({ plan: planOf(o), procedure: s(o.ExpressionSetApiName)! }));
  return { recipeDefault, planDefaults, planRoutes, protected: protectedFrom(recipeDefault, planDefaults, planRoutes) };
}

/** Pure: why each procedure matters to the org. Exported for tests. */
export function protectedFrom(recipeDefault: string | null, planDefaults: { plan: string; procedure: string }[], planRoutes: { plan: string; procedure: string }[]): ProtectedProcedure[] {
  const by = new Map<string, string[]>();
  const add = (name: string, why: string) => by.set(name, [...(by.get(name) ?? []), why]);
  if (recipeDefault) add(recipeDefault, "the active pricing recipe's default procedure");
  for (const d of planDefaults) add(d.procedure, `the default route of procedure plan ${d.plan} (prices every record with no procedure chosen)`);
  for (const r of planRoutes) if (!planDefaults.some(d => d.plan === r.plan && d.procedure === r.procedure)) add(r.procedure, `routed by procedure plan ${r.plan}`);
  return [...by.entries()].map(([apiName, reasons]) => ({ apiName, reasons }));
}

/**
 * Warnings to show (and confirm) before a procedure is deleted, deactivated, replaced or taken out of a plan. Empty when the org
 * doesn't depend on any of them. The Setup-selection note is always added, because that selection can't be checked.
 */
export function removalWarnings(deps: ProcedureDependencies, apiNames: string[], action: "delete" | "deactivate" | "remove from the plan" | "replace"): string[] {
  const hits = deps.protected.filter(p => apiNames.includes(p.apiName));
  const out = hits.map(h => `${h.apiName} is ${h.reasons.join(" and ")}. If you ${action} it, Salesforce can't price quotes or orders that depend on it.`);
  return apiNames.length ? [...out, SETUP_SELECTION_NOTE] : out;
}
