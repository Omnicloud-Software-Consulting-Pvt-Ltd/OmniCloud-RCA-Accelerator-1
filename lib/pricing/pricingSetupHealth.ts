/**
 * Why Salesforce refuses to price a quote with "There was an error retrieving the default pricing procedure".
 *
 * Two separate things must be in place, and both produce that one generic message when they aren't:
 *  1. The org default chosen in Setup → Revenue Settings → "Set Up Salesforce Pricing". Salesforce keeps this selection in an
 *     internal org setting that is NOT the PricingRecipe record and is not readable or writable through the REST, SOQL or
 *     Metadata APIs (checked up to v68). It is cleared when the selected procedure is deleted, and updating
 *     PricingRecipe.DefaultPricingProcedureId does not set it. Proven on p19 (2026-12-22): the selection pointed to a procedure
 *     deleted on 12-21, Setup showed "Select an Option", and every quote save / instant price failed (even with no procedure
 *     plan); choosing the default again in Setup fixed it immediately, with nothing else changed.
 *  2. The active pricing recipe: its default procedure must exist with an active version and every decision table it maps
 *     must be Active. These ARE readable, so they are checked here.
 * Because (1) can't be read, a save failing with that message while (2) is healthy is reported as (1), naming the
 * procedure to choose from the connected org's own recipe.
 *
 * Everything is read from the connected org (active recipe, its mappings, table states) — nothing is assumed by name or Id.
 */

type Row = Record<string, unknown>;
export interface PricingSetupApi {
  query<T = Row>(soql: string): Promise<T[]>;
  update?(sobject: string, id: string, fields: Record<string, unknown>): Promise<void>;
}

export interface PricingSetupTable { id: string; apiName: string; label: string | null; status: string | null; components: string[] }
export interface PricingSetupHealth {
  ok: boolean;
  recipe: { id: string; apiName: string } | null;
  defaultProcedure: { id: string; apiName: string | null; activeVersions: number } | null;
  /** Decision tables the active recipe maps that aren't Active (Salesforce can't load the recipe). */
  inactiveTables: PricingSetupTable[];
  problems: string[];
  /** Set from a Salesforce save error: the Setup selection that can't be read through the API is the likely cause. */
  setupSelectionMissing?: boolean;
}

/**
 * Adds the cause Salesforce's own message points to when nothing readable is wrong: no default pricing procedure is selected
 * in Setup → Revenue Settings → Set Up Salesforce Pricing.
 */
export function explainSaveError(health: PricingSetupHealth, salesforceMessage: string | null | undefined): PricingSetupHealth {
  if (!salesforceMessage || !DEFAULT_PROCEDURE_ERROR.test(salesforceMessage) || !health.ok) return health;
  const name = health.defaultProcedure?.apiName;
  return {
    ...health, ok: false, setupSelectionMissing: true,
    problems: [...health.problems, `Salesforce has no default pricing procedure selected for quotes and orders. In Salesforce Setup → Revenue Settings → "Set Up Salesforce Pricing", choose ${name ? `${name} (the active pricing recipe's default)` : "the org's default pricing procedure"} and wait for it to save. This selection is stored separately from the pricing recipe and is cleared when the selected procedure is deleted, so the app can't read or set it.`],
  };
}

/** The generic Salesforce message for a recipe it can't load. */
export const DEFAULT_PROCEDURE_ERROR = /error retrieving the default pricing procedure/i;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const idList = (xs: string[]) => xs.filter(x => /^[a-zA-Z0-9]{15,18}$/.test(x)).map(x => `'${x}'`).join(",");

export async function pricingSetupHealth(api: PricingSetupApi): Promise<PricingSetupHealth> {
  const problems: string[] = [];
  const recipes = await api.query<Row>("SELECT Id, DeveloperName, DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true");
  if (!recipes.length) return { ok: false, recipe: null, defaultProcedure: null, inactiveTables: [], problems: ["The org has no active pricing recipe (Setup → Salesforce Pricing Setup)."] };
  if (recipes.length > 1) problems.push(`The org has ${recipes.length} active pricing recipes; Salesforce expects one.`);
  const r = recipes[0];
  const recipe = { id: String(r.Id), apiName: String(r.DeveloperName) };

  let defaultProcedure: PricingSetupHealth["defaultProcedure"] = null;
  const defId = str(r.DefaultPricingProcedureId);
  if (!defId) problems.push(`The active pricing recipe ${recipe.apiName} has no default pricing procedure (Setup → Revenue Settings).`);
  else {
    const sets = await api.query<Row>(`SELECT Id, ApiName FROM ExpressionSet WHERE ExpressionSetDefinitionId = '${defId}' LIMIT 1`);
    const set = sets[0];
    const active = set ? (await api.query<Row>(`SELECT Id FROM ExpressionSetVersion WHERE ExpressionSetId = '${String(set.Id)}' AND IsActive = true`)).length : 0;
    defaultProcedure = { id: defId, apiName: set ? str(set.ApiName) : null, activeVersions: active };
    if (!set) problems.push(`The default pricing procedure of recipe ${recipe.apiName} no longer exists (deleted?). Choose another in Setup → Revenue Settings.`);
    else if (!active) problems.push(`The default pricing procedure ${defaultProcedure.apiName} has no active version.`);
  }

  const maps = await api.query<Row>(`SELECT PricingComponentType, LookupTableId FROM PricingRecipeTableMapping WHERE PricingRecipeId = '${recipe.id}'`).catch(() => [] as Row[]);
  const byTable = new Map<string, string[]>();
  for (const m of maps) { const t = str(m.LookupTableId); if (t) byTable.set(t, [...(byTable.get(t) ?? []), String(m.PricingComponentType)]); }
  const inactiveTables: PricingSetupTable[] = [];
  if (byTable.size) {
    const tables = await api.query<Row>(`SELECT Id, DeveloperName, MasterLabel, Status FROM DecisionTable WHERE Id IN (${idList([...byTable.keys()])})`);
    const found = new Set(tables.map(t => String(t.Id).slice(0, 15)));
    for (const [id, components] of byTable) if (!found.has(id.slice(0, 15))) problems.push(`Recipe ${recipe.apiName} maps ${components.join(", ")} to a decision table that no longer exists.`);
    for (const t of tables) {
      if (str(t.Status) === "Active") continue;
      const components = byTable.get(String(t.Id)) ?? [...byTable.entries()].find(([k]) => k.slice(0, 15) === String(t.Id).slice(0, 15))?.[1] ?? [];
      inactiveTables.push({ id: String(t.Id), apiName: String(t.DeveloperName), label: str(t.MasterLabel), status: str(t.Status), components });
    }
    for (const t of inactiveTables) problems.push(`Decision table ${t.apiName}, used by the pricing recipe for ${t.components.join(", ")}, is ${t.status ?? "not active"}. Salesforce can't load the recipe until it's Active.`);
  }
  return { ok: problems.length === 0, recipe, defaultProcedure, inactiveTables, problems };
}

/**
 * Activates the recipe's inactive decision tables. Org-wide: every quote's pricing depends on them, so it runs only on an
 * explicit confirmation, and only for tables the active recipe maps (re-read here, never taken from the caller).
 */
export async function activateRecipeTables(api: PricingSetupApi, confirm: boolean): Promise<{ activated: string[]; failed: { apiName: string; error: string }[]; after: PricingSetupHealth }> {
  if (!confirm) throw new Error("This changes pricing for every quote in the org. Confirm it explicitly.");
  if (!api.update) throw new Error("Updating records isn't available.");
  const before = await pricingSetupHealth(api);
  const activated: string[] = [], failed: { apiName: string; error: string }[] = [];
  for (const t of before.inactiveTables) {
    try { await api.update("DecisionTable", t.id, { Status: "Active" }); activated.push(t.apiName); }
    catch (e) { failed.push({ apiName: t.apiName, error: e instanceof Error ? e.message : String(e) }); }
  }
  return { activated, failed, after: await pricingSetupHealth(api) };
}
