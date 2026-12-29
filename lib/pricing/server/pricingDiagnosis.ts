/**
 * One diagnosis for every place the app asks Salesforce to price a quote or order (Save & price, add/update a line, quantity,
 * attribute or bundle changes, reprice, order creation, lifecycle). Callers pass the Salesforce message; this reads the org
 * and says which stage failed. A cause is only "confirmed" when the org data proves it.
 *
 * Categories:
 *   default-selection  — Setup → Revenue Settings → Set Up Salesforce Pricing has no default selected (not readable by API, so "likely")
 *   recipe             — no active pricing recipe, or its default procedure is missing / has no active version
 *   decision-tables    — a decision table the active recipe maps is missing or not Active
 *   plan               — the quote pricing plan routes to a procedure that doesn't exist or has no active version
 *   tax                — Salesforce reported a tax problem
 *   persistence        — Salesforce accepted the request but the quote/order shows no new pricing
 *   execution          — any other pricing error (the Salesforce message is shown as is)
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { DEFAULT_PROCEDURE_ERROR, explainSaveError, pricingSetupHealth, type PricingSetupApi, type PricingSetupHealth } from "../pricingSetupHealth";

type Row = Record<string, unknown>;
export type PricingFailureCategory = "default-selection" | "recipe" | "decision-tables" | "plan" | "tax" | "persistence" | "execution";
export interface PricingDiagnosis {
  category: PricingFailureCategory;
  /** true only when org data proves the cause; false = the most likely cause from the message. */
  confirmed: boolean;
  /** Salesforce's own message, unchanged. */
  salesforceMessage: string;
  problems: string[];
  setup: PricingSetupHealth | null;
}

const TAX_ERROR = /\btax(es|ation)?\b/i;
const NOT_PERSISTED = /no new LastPricedDate|NOT confirmed as saved|still pricing/i;

/** The connected org as the checks need it. */
export function pricingSetupApi(client: SalesforceClient): PricingSetupApi {
  return {
    query: async <T,>(soql: string) => (await client.query<Row>(soql)).records as T[],
    update: async (sobject, id, fields) => { await client.updateRecord(sobject, id, fields); },
  };
}

/** Plan options (any quote/order procedure plan in the org) that point at a procedure that's gone or has no active version. */
export async function brokenPlanReferences(api: PricingSetupApi): Promise<string[]> {
  const opts = await api.query<Row>("SELECT Id, ExpressionSetApiName, ExpressionSetDefinitionId, ProcedurePlanSection.ProcedurePlanVersion.ProcedurePlanDefinition.DeveloperName, ProcedurePlanSection.ProcedurePlanVersion.IsActive FROM ProcedurePlanOption").catch(() => [] as Row[]);
  const live = opts.filter(o => ((o.ProcedurePlanSection as Row | undefined)?.ProcedurePlanVersion as Row | undefined)?.IsActive === true);
  const out: string[] = [];
  for (const o of live) {
    const plan = String((((o.ProcedurePlanSection as Row).ProcedurePlanVersion as Row).ProcedurePlanDefinition as Row | undefined)?.DeveloperName ?? "a procedure plan");
    const defId = typeof o.ExpressionSetDefinitionId === "string" ? o.ExpressionSetDefinitionId : null;
    const name = typeof o.ExpressionSetApiName === "string" ? o.ExpressionSetApiName : defId;
    const sets = defId ? await api.query<Row>(`SELECT Id FROM ExpressionSet WHERE ExpressionSetDefinitionId = '${soqlEscape(defId)}' LIMIT 1`) : [];
    if (!sets.length) { out.push(`Procedure plan ${plan} routes to ${name}, which no longer exists.`); continue; }
    const active = await api.query<Row>(`SELECT Id FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(sets[0].Id))}' AND IsActive = true LIMIT 1`);
    if (!active.length) out.push(`Procedure plan ${plan} routes to ${name}, which has no active version.`);
  }
  return out;
}

/** Pure: picks the category from what was read. Exported for tests. */
export function classifyPricingFailure(message: string, setup: PricingSetupHealth | null, planProblems: string[]): Omit<PricingDiagnosis, "salesforceMessage"> {
  if (setup && !setup.ok && !setup.setupSelectionMissing) {
    const tables = setup.inactiveTables.length > 0 || setup.problems.some(p => /decision table/i.test(p));
    return { category: tables ? "decision-tables" : "recipe", confirmed: true, problems: setup.problems, setup };
  }
  if (planProblems.length) return { category: "plan", confirmed: true, problems: planProblems, setup };
  if (setup?.setupSelectionMissing) return { category: "default-selection", confirmed: false, problems: setup.problems, setup };
  if (TAX_ERROR.test(message)) return { category: "tax", confirmed: false, problems: [`Salesforce reported a tax problem: ${message} Check the products' tax policy/treatment and the org's tax engine (Taxes module → Readiness).`], setup };
  if (NOT_PERSISTED.test(message)) return { category: "persistence", confirmed: false, problems: [message], setup };
  return { category: "execution", confirmed: false, problems: [message], setup };
}

/** Reads the org and returns the diagnosis for a failed pricing call. Never throws (a failed check just adds less detail). */
export async function diagnosePricingFailure(client: SalesforceClient, message: string): Promise<PricingDiagnosis> {
  return diagnoseWithApi(pricingSetupApi(client), message);
}

/** Same, for callers that already hold a query API (e.g. the quote/order runners). */
export async function diagnoseWithApi(api: PricingSetupApi, message: string): Promise<PricingDiagnosis> {
  const health = await pricingSetupHealth(api).catch(() => null);
  const setup = health ? explainSaveError(health, message) : null;
  const plan = DEFAULT_PROCEDURE_ERROR.test(message) || !setup?.ok ? await brokenPlanReferences(api).catch(() => []) : [];
  return { salesforceMessage: message, ...classifyPricingFailure(message, setup, plan) };
}

const LABEL: Record<PricingFailureCategory, string> = {
  "default-selection": "Likely cause",
  recipe: "Cause (pricing recipe)",
  "decision-tables": "Cause (decision tables)",
  plan: "Cause (procedure plan)",
  tax: "Tax",
  persistence: "Not saved",
  execution: "Salesforce pricing error",
};

/** Appends the diagnosis to a failure message (read from the org; never throws). Used by flows that only show text. */
export async function withDiagnosis(api: PricingSetupApi, message: string): Promise<string> {
  try { return `${message}${diagnosisText(await diagnoseWithApi(api, message))}`; } catch { return message; }
}

/** One line to append to an existing message, for screens that only show text. Empty when there's nothing to add. */
export function diagnosisText(d: PricingDiagnosis | null): string {
  if (!d || d.category === "execution" || d.category === "persistence") return "";
  return ` ${LABEL[d.category]}: ${d.problems.join(" ")}`;
}
