import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { hasObject, idList, s } from "@/lib/usage/server/soql";
import { conditionData, conditionProblems, describeCondition, parseConditionData, type BlueprintCondition } from "@/lib/dro/blueprint";
import { DroInputError } from "./route";

type Row = Record<string, unknown>;

export interface StepConditionRow {
  id: string; name: string; stepType: string | null;
  /** Plain rules with product NAMES (null = the step always runs). */
  condition: BlueprintCondition | null;
  summary: string | null;
  /** The condition uses something the editor can't show (other tags / several criteria) — read-only, replace or remove only. */
  custom: boolean;
  /** Salesforce compiles a saved condition into an expression set; its Id appears here once accepted. */
  ruleId: string | null;
}
export interface StepConditionsView {
  groups: { id: string; name: string }[];
  groupId: string | null;
  steps: StepConditionRow[];
  /** Products whose scenarios run this group — the usual values for a product rule. */
  products: string[];
}

const STEP_FIELDS = "Id, Name, StepType, StepDefinitionGroupId, ExecuteOnConditionData, ExecuteOnRuleId";

async function productNames(client: SalesforceClient, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(x => /^01t[a-zA-Z0-9]{12,15}$/.test(x)))];
  if (!uniq.length) return new Map();
  const rows = (await client.query<Row>(`SELECT Id, Name FROM Product2 WHERE Id IN (${idList(uniq)})`)).records;
  return new Map(rows.map(r => [s(r, "Id")!, s(r, "Name") ?? s(r, "Id")!]));
}

async function toRows(client: SalesforceClient, rows: Row[]): Promise<StepConditionRow[]> {
  const parsed = rows.map(r => ({ r, ...parseConditionData(s(r, "ExecuteOnConditionData")) }));
  const names = await productNames(client, parsed.flatMap(p => (p.condition?.rules ?? []).filter(x => x.field === "product").map(x => x.value)));
  return parsed.map(({ r, condition, custom }) => {
    const named = condition ? { ...condition, rules: condition.rules.map(x => (x.field === "product" ? { ...x, value: names.get(x.value) ?? x.value } : x)) } : null;
    return { id: s(r, "Id")!, name: s(r, "Name") ?? "", stepType: s(r, "StepType"), condition: named, summary: describeCondition(named), custom, ruleId: s(r, "ExecuteOnRuleId") };
  });
}

/** READ-ONLY. Groups, and the steps of one group (or of the group a step is in) with their conditions in plain terms. */
export async function stepConditions(client: SalesforceClient, opts: { groupId?: string | null; stepId?: string | null }): Promise<StepConditionsView> {
  if (!(await hasObject(client, "FulfillmentStepDefinitionGroup"))) return { groups: [], groupId: null, steps: [], products: [] };
  const groups = (await client.queryAll<Row>("SELECT Id, Name FROM FulfillmentStepDefinitionGroup ORDER BY Name LIMIT 2000")).map(r => ({ id: s(r, "Id")!, name: s(r, "Name") ?? "" }));
  let groupId = opts.groupId ?? null;
  if (!groupId && opts.stepId) groupId = s((await client.query<Row>(`SELECT StepDefinitionGroupId FROM FulfillmentStepDefinition WHERE Id = ${idList([opts.stepId])} LIMIT 1`)).records[0] ?? {}, "StepDefinitionGroupId");
  if (!groupId) return { groups, groupId: null, steps: [], products: [] };
  const rows = await client.queryAll<Row>(`SELECT ${STEP_FIELDS} FROM FulfillmentStepDefinition WHERE StepDefinitionGroupId = ${idList([groupId])} ORDER BY CreatedDate ASC LIMIT 500`);
  let products: string[] = [];
  if (await hasObject(client, "ProductFulfillmentScenario")) {
    products = [...new Set((await client.queryAll<Row>(`SELECT Product.Name FROM ProductFulfillmentScenario WHERE FulfillmentStepDefnGroupId = ${idList([groupId])} AND ProductId != null LIMIT 500`))
      .map(r => ((r.Product as Row | null)?.Name as string | undefined) ?? null).filter((x): x is string => !!x))];
  }
  return { groups, groupId, steps: await toRows(client, rows), products };
}

/**
 * WRITES FulfillmentStepDefinition.ExecuteOnConditionData (null clears it). Product names are resolved to exactly one Product2; the
 * condition is built in the format verified live (FOLITags, p14 2026-11-23) and read back — Salesforce compiles it into ExecuteOnRuleId.
 */
export async function setStepCondition(client: SalesforceClient, stepId: string, condition: BlueprintCondition | null): Promise<{ step: StepConditionRow; before: string | null; warnings: string[] }> {
  const cur = (await client.query<Row>(`SELECT ${STEP_FIELDS} FROM FulfillmentStepDefinition WHERE Id = ${idList([stepId])} LIMIT 1`)).records[0];
  if (!cur) throw Object.assign(new Error("Fulfillment step definition not found in this org."), { status: 404 });
  const before = describeCondition((await toRows(client, [cur]))[0].condition);
  let data: string | null = null;
  if (condition) {
    const problems = conditionProblems(condition);
    if (problems.length) throw new DroInputError(problems.join(" "));
    const names = [...new Set(condition.rules.filter(r => r.field === "product").map(r => r.value.trim()))];
    const ids = new Map<string, string>();
    if (names.length) {
      const rows = (await client.query<Row>(`SELECT Id, Name FROM Product2 WHERE Name IN (${names.map(x => `'${soqlEscape(x)}'`).join(",")}) LIMIT 200`)).records;
      for (const name of names) {
        const m = rows.filter(r => (s(r, "Name") ?? "").toLowerCase() === name.toLowerCase());
        if (m.length !== 1) throw new DroInputError(m.length ? `${m.length} products are named "${name}" — rename one in Salesforce first.` : `Product "${name}" doesn't exist in this org (use the product's exact name — for a decomposed product, the fulfillment product).`);
        ids.set(name, s(m[0], "Id")!);
      }
    }
    data = conditionData(condition, n => ids.get(n.trim()) ?? null);
  }
  await client.updateRecord("FulfillmentStepDefinition", stepId, { ExecuteOnConditionData: data });
  const after = (await client.query<Row>(`SELECT ${STEP_FIELDS} FROM FulfillmentStepDefinition WHERE Id = ${idList([stepId])} LIMIT 1`)).records[0];
  const warnings = condition ? await stageProductWarnings(client, s(cur, "StepDefinitionGroupId"), condition) : [];
  return { step: (await toRows(client, [after ?? cur]))[0], before, warnings };
}

/**
 * A product rule only sees the fulfillment lines whose scenario brings THIS step's group (stage) into the plan. p16 2026-11-26 order
 * 00000128: "W4 Circuit Turn Up Test" (product = DRO W Access Circuit) was always Skipped — no Access Circuit scenario on stage W4.
 * Skipped (no warning) when the group has a classification-based scenario: any product of that class may reach it.
 */
async function stageProductWarnings(client: SalesforceClient, groupId: string | null, condition: BlueprintCondition): Promise<string[]> {
  const rules = condition.rules.filter(r => r.field === "product" && r.operator === "Equals");
  if (!groupId || !rules.length || (condition.logic === "OR" && condition.rules.length > 1)) return [];
  if (!(await hasObject(client, "ProductFulfillmentScenario"))) return [];
  const rows = await client.queryAll<Row>(`SELECT ProductId, Product.Name FROM ProductFulfillmentScenario WHERE FulfillmentStepDefnGroupId = ${idList([groupId])} LIMIT 500`).catch(() => null);
  if (!rows || rows.some(r => !s(r, "ProductId"))) return [];
  const here = new Set(rows.map(r => (((r.Product as Row | null)?.Name as string | undefined) ?? "").toLowerCase()));
  return rules.filter(r => !here.has(r.value.trim().toLowerCase())).map(r =>
    `No scenario runs "${r.value}" on this step's stage, so the step will always be skipped. Add a scenario for that product on this stage, or move the step to a stage that product runs.`);
}
