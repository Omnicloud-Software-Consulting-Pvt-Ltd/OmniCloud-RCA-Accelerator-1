import { dependencyGraph, falloutRuleProblems, falloutRuleWarnings } from "./orchestration";

/**
 * ORCHESTRATION PLAN BUILDER — one editable "blueprint" describing a complete orchestration design: a step definition group, its
 * steps, the dependencies between them, the fulfillment scenarios that select it, and its jeopardy / fallout rules (+ optional
 * workspace). It is filled by an AI prompt, a template or by hand, validated (pure checks here + Salesforce name resolution on the
 * server), previewed, and created as ONE all-or-nothing Composite request — something the generic per-object engine can't do,
 * because dependencies reference sibling steps created in the same transaction.
 *
 * Pure (no server imports): shared by the UI, the server and the tests.
 */

export interface BlueprintStep {
  key: string;                     // local id, unique in the blueprint (used by dependencies)
  name: string;
  stepType: string;                // AutoTask | Callout | ManualTask | Milestone | Pause | StagedAssetize
  scope?: string | null;           // Plan | Bundle | LineItem | CrossPlan | Custom
  flowDefinitionName?: string | null;     // AutoTask
  integrationDefinition?: string | null;  // Callout — IntegrationProviderDef name
  assignedTo?: string | null;             // ManualTask — queue or user name
  taskAllocationType?: string | null;
  omniscriptName?: string | null;
  description?: string | null;
  isSkipBranch?: boolean | null;
  /** MULTI-STAGE: the stage (step definition group) this step belongs to, by name. Empty = the first stage (bp.group). */
  stage?: string | null;
  /** "Run this step only when …" — plain product / action rules; the app builds Salesforce's ExecuteOnConditionData from them. */
  condition?: BlueprintCondition | null;
}

/**
 * STEP CONDITION in plain terms. Salesforce stores it as ExecuteOnConditionData JSON over the fulfillment line's FOLITags
 * (FulfillmentItemProductId / FulfillmentItemAction) — the only tags verified to evaluate at step time (p14: Equals, NotEquals,
 * "1 AND 2" on order 00000149; "1 OR 2" on 00000151; RENEW / CANCEL on lifecycle orders 00000152 / 00000153; STITags such as
 * ProductName save but are always False). A false condition SKIPS
 * the step ("…the associated condition returned False"), and skipped steps count as done for the steps waiting on them.
 */
export interface BlueprintConditionRule { field: "product" | "action"; operator: "Equals" | "NotEquals"; value: string }
export interface BlueprintCondition { logic?: "AND" | "OR" | null; rules: BlueprintConditionRule[] }
/** Fulfillment line actions as DRO writes them on FulfillmentOrderLineItem.Action. */
export const CONDITION_ACTIONS = ["ADD", "AMEND", "RENEW", "CANCEL", "NOCHANGE"] as const;
/** "Add" / "No Change" / "cancel" → the FOLI action value; null when it isn't one. */
export function conditionAction(v: string | null | undefined): string | null {
  const x = (v ?? "").replace(/[\s_-]+/g, "").toUpperCase();
  return (CONDITION_ACTIONS as readonly string[]).includes(x) ? x : null;
}
const COND_TAG = { product: "FulfillmentItemProductId", action: "FulfillmentItemAction" } as const;

/** Salesforce ExecuteOnConditionData for a condition; product rules need the product's Id (productId(name) → Id). */
export function conditionData(c: BlueprintCondition, productId: (name: string) => string | null | undefined): string | null {
  const rules = c.rules.filter(r => r.value?.trim());
  if (!rules.length) return null;
  const variable = (f: BlueprintConditionRule["field"]) => `FOLITags_${COND_TAG[f]}`;
  const conditions = rules.map((r, i) => ({
    variableName: variable(r.field), operator: r.operator, valueDataType: "string",
    value: r.field === "action" ? conditionAction(r.value) ?? r.value.trim() : productId(r.value.trim()) ?? r.value.trim(),
    valueType: "Literal", sequenceNumber: String(i + 1),
  }));
  const fields = [...new Set(rules.map(r => r.field))];
  const logic = c.logic === "OR" ? "OR" : "AND";
  return JSON.stringify({ Rules: [{ SequenceNumber: "1", Filter: "All", Criteria: [{ criteriaName: "Criteria_1", Conditions: conditions, ConditionLogic: rules.map((_, i) => i + 1).join(` ${logic} `), SequenceNumber: "1" }],
    Variables: fields.map(f => ({ collection: true, name: variable(f), dataType: "string", type: "Tag", fieldType: "INPUT", contextTag: COND_TAG[f], category: "FOLITags" })) }] });
}

/** Problems with one condition (empty, unknown field / operator, blank value, unknown action). */
export function conditionProblems(c: BlueprintCondition): string[] {
  const out: string[] = [];
  if (!c.rules?.length) out.push("The condition has no rules — add one or remove the condition.");
  (c.rules ?? []).forEach((r, j) => {
    if (r.field !== "product" && r.field !== "action") out.push(`Rule ${j + 1}: a condition can check the product or the order action.`);
    else if (r.operator !== "Equals" && r.operator !== "NotEquals") out.push(`Rule ${j + 1}: use "is" or "is not".`);
    else if (!r.value?.trim()) out.push(`Rule ${j + 1} needs ${r.field === "action" ? "an order action" : "a product"}.`);
    else if (r.field === "action" && !conditionAction(r.value)) out.push(`Rule ${j + 1}: "${r.value}" isn't an order action (${CONDITION_ACTIONS.join(", ")}).`);
  });
  return out;
}

/**
 * Salesforce ExecuteOnConditionData → plain rules (product values are Product2 Ids; the server swaps in names). `custom` = the condition
 * uses something this editor can't show (other tags, several criteria) — it is shown read-only and can only be replaced or removed.
 */
export function parseConditionData(json: string | null | undefined): { condition: BlueprintCondition | null; custom: boolean } {
  if (!json?.trim()) return { condition: null, custom: false };
  try {
    const rules0 = (JSON.parse(json) as { Rules?: { Criteria?: { Conditions?: { variableName?: string; operator?: string; value?: unknown }[]; ConditionLogic?: string }[] }[] }).Rules ?? [];
    const criteria = rules0.flatMap(r => r.Criteria ?? []);
    if (rules0.length !== 1 || criteria.length !== 1) return { condition: null, custom: true };
    const cr = criteria[0];
    let custom = false;
    const rules: BlueprintConditionRule[] = (cr.Conditions ?? []).map(x => {
      const field = x.variableName === `FOLITags_${COND_TAG.product}` ? "product" : x.variableName === `FOLITags_${COND_TAG.action}` ? "action" : null;
      if (!field || (x.operator !== "Equals" && x.operator !== "NotEquals")) custom = true;
      return { field: field ?? "product", operator: x.operator === "NotEquals" ? "NotEquals" : "Equals", value: String(x.value ?? "") };
    });
    const logic = /\bOR\b/i.test(cr.ConditionLogic ?? "") ? "OR" : "AND";
    if (/\bAND\b/i.test(cr.ConditionLogic ?? "") && logic === "OR") custom = true;
    return { condition: rules.length ? { logic, rules } : null, custom: custom || !rules.length };
  } catch { return { condition: null, custom: true }; }
}

/** "product is DRO T1 TV Unit and action is ADD" — for previews and confirmations. */
export function describeCondition(c: BlueprintCondition | null | undefined): string | null {
  const rules = (c?.rules ?? []).filter(r => r.value?.trim());
  if (!rules.length) return null;
  return rules.map(r => `${r.field} ${r.operator === "NotEquals" ? "is not" : "is"} ${r.field === "action" ? conditionAction(r.value) ?? r.value : r.value}`).join(c?.logic === "OR" ? " or " : " and ");
}
export interface BlueprintDependency { step: string; dependsOn: string; scope?: string | null; name?: string | null }
export interface BlueprintScenario {
  name: string; product?: string | null; productClassification?: string | null; actions: string[];
  /** MULTI-STAGE: only this stage (by name). Empty = EVERY stage — one Salesforce scenario per stage, so the whole flow runs for the product. */
  stage?: string | null;
}
export interface BlueprintGroup { name: string; usageType?: string | null }
/**
 * PRODUCT DECOMPOSITION — a commercial product (what the customer buys) split into a fulfillment / technical product (what the back
 * office delivers). Salesforce writes one Fulfillment Order Line Item per destination product when the order is sent to DRO, and the
 * plan is then built from the scenarios that match those DESTINATION products. A destination product that doesn't exist yet is created
 * as a fulfillment product; one without a Decomposition Scope gets one (Salesforce needs it to group lines into fulfillment orders).
 */
export interface BlueprintDecomposition { name?: string | null; source: string; destination: string; priority?: number | null }
export interface BlueprintJeopardyRule { stepType: string; flowDefinition?: string | null; integrationDefinition?: string | null; estimatedDuration: number | null; estimatedDurationUnit: string; jeopardyThreshold: number | null; jeopardyThresholdUnit: string }
export interface BlueprintFalloutRule { stepType: string; errorCode?: string | null; retryPolicy?: string | null; retriesAllowed?: number | null; retryIntervals?: string | null; falloutQueue?: string | null; integrationDefinition?: string | null; flowDefinitionName?: string | null }

export interface DroBlueprint {
  /** Stage 1 (the first / only step definition group). */
  group: BlueprintGroup;
  /**
   * MULTI-STAGE: stages 2..n — each its own step definition group (a lane in the workspace). Steps say which stage they are in; dependencies
   * may link steps in DIFFERENT stages (DRO resolves them because every stage's scenario puts it in the same plan); the workspace shows
   * the stages in order. Everything is still created in ONE all-or-nothing transaction.
   */
  stages?: BlueprintGroup[];
  steps: BlueprintStep[];
  dependencies: BlueprintDependency[];
  scenarios: BlueprintScenario[];
  jeopardyRules: BlueprintJeopardyRule[];
  falloutRules: BlueprintFalloutRule[];
  decompositions?: BlueprintDecomposition[];
  workspace?: { name: string; description?: string | null } | null;
}

export const emptyBlueprint = (): DroBlueprint => ({ group: { name: "", usageType: "Fulfillment" }, steps: [], dependencies: [], scenarios: [], jeopardyRules: [], falloutRules: [], decompositions: [], workspace: null });

/** Picklist values — the server replaces these with the org's describe values; these are the verified p10/p13 values. */
export interface BlueprintOptions {
  stepTypes: string[]; scopes: string[]; usageTypes: string[]; actions: string[]; durationUnits: string[]; retryPolicies: string[]; allocationTypes: string[];
}
export const DEFAULT_BLUEPRINT_OPTIONS: BlueprintOptions = {
  stepTypes: ["AutoTask", "Callout", "ManualTask", "Milestone", "Pause", "StagedAssetize"],
  scopes: ["Plan", "Bundle", "LineItem", "CrossPlan", "Custom"],
  usageTypes: ["Fulfillment", "IntegrationOrchestrator", "Generic"],
  actions: ["Add", "Amend", "Renew", "No Change", "Cancel"],
  durationUnits: ["Seconds", "Minutes", "Hours", "Days"],
  retryPolicies: ["Immediate", "Monotonous", "Staggered"],
  allocationTypes: ["ContextBased", "LeastLoaded", "RoundRobin"],
};

export interface BlueprintIssue { path: string; severity: "error" | "warning"; message: string }

const blank = (v: unknown) => typeof v !== "string" || !v.trim();
const key = (s: string) => s.trim().toLowerCase();

/** Find a step by key OR name (dependencies typed by hand or by the AI may use either). */
export function findStep(bp: DroBlueprint, ref: string): BlueprintStep | null {
  return bp.steps.find(s => s.key === ref) ?? bp.steps.find(s => key(s.name) === key(ref)) ?? null;
}

/** Every stage in order: stage 1 = bp.group, then bp.stages. */
export function blueprintGroups(bp: DroBlueprint): BlueprintGroup[] {
  return [bp.group, ...(bp.stages ?? [])];
}
/** Index of a step's stage (0 = first). An unknown / empty stage name falls back to the first stage (validation reports unknown names). */
export function stageIndex(bp: DroBlueprint, stage: string | null | undefined): number {
  if (!stage || !stage.trim()) return 0;
  const i = blueprintGroups(bp).findIndex(g => key(g.name ?? "") === key(stage));
  return i < 0 ? 0 : i;
}
/** Stages a scenario is created for (its own stage, or every stage). */
export function scenarioStages(bp: DroBlueprint, sc: BlueprintScenario): number[] {
  return sc.stage?.trim() ? [stageIndex(bp, sc.stage)] : blueprintGroups(bp).map((_, i) => i);
}

/** Max subrequests in one Composite call (Salesforce limit). Larger blueprints go as ONE Composite Graph (all-or-nothing, up to 500). */
export const COMPOSITE_LIMIT = 25;
export const GRAPH_LIMIT = 500;
export function requestCount(bp: DroBlueprint): number {
  const decomps = bp.decompositions ?? [];
  // Worst case: every destination product is created (or gets its scope set) in the same transaction.
  const destinations = new Set(decomps.map(d => d.destination?.trim().toLowerCase()).filter(Boolean)).size;
  const groups = blueprintGroups(bp).length;
  const scenarios = bp.scenarios.reduce((n, sc) => n + scenarioStages(bp, sc).length, 0);
  return groups + bp.steps.length + bp.dependencies.length + scenarios + bp.jeopardyRules.length + bp.falloutRules.length + decomps.length + destinations + (bp.workspace?.name ? 1 + groups : 0);
}

/** App-side checks that need no Salesforce call. Name resolution (flows, integrations, queues, products) is done on the server. */
export function validateBlueprint(bp: DroBlueprint, o: BlueprintOptions = DEFAULT_BLUEPRINT_OPTIONS): BlueprintIssue[] {
  const out: BlueprintIssue[] = [];
  const err = (path: string, message: string) => out.push({ path, severity: "error", message });
  const warn = (path: string, message: string) => out.push({ path, severity: "warning", message });
  const pick = (path: string, v: string | null | undefined, values: string[], label: string) => { if (v && !values.includes(v)) err(path, `${label} "${v}" isn't one of this org's values (${values.join(", ")}).`); };

  if (blank(bp.group?.name)) err("group.name", "The step definition group needs a name.");
  if (bp.group?.name && bp.group.name.length > 80) err("group.name", "The group name is longer than 80 characters.");
  pick("group.usageType", bp.group?.usageType, o.usageTypes, "Usage type");
  if (!bp.steps.length) err("steps", "Add at least one step.");
  const stageNames = new Set<string>([key(bp.group?.name ?? "")]);
  (bp.stages ?? []).forEach((g, i) => {
    const p = `stages.${i}`;
    if (blank(g.name)) err(`${p}.name`, `Stage ${i + 2} needs a name.`);
    else if (g.name.length > 80) err(`${p}.name`, `Stage "${g.name}" has a name longer than 80 characters.`);
    else if (stageNames.has(key(g.name))) err(`${p}.name`, `Two stages are named "${g.name}".`);
    stageNames.add(key(g.name ?? ""));
    pick(`${p}.usageType`, g.usageType, o.usageTypes, "Usage type");
  });
  const multi = (bp.stages ?? []).length > 0;
  if (multi) blueprintGroups(bp).forEach((g, gi) => {
    if (!blank(g.name) && !bp.steps.some(st => stageIndex(bp, st.stage) === gi))
      warn(gi === 0 ? "group.name" : `stages.${gi - 1}.name`, `Stage "${g.name}" has no steps — Salesforce creates an empty group.`);
  });

  const seenKeys = new Set<string>();
  const seenNames = new Set<string>();
  bp.steps.forEach((s, i) => {
    const p = `steps.${i}`;
    if (blank(s.key) || seenKeys.has(s.key)) err(`${p}.key`, `Step ${i + 1} needs a unique key.`);
    seenKeys.add(s.key);
    if (blank(s.name)) err(`${p}.name`, `Step ${i + 1} needs a name.`);
    else if (seenNames.has(key(s.name))) err(`${p}.name`, `Two steps are named "${s.name}".`);
    else seenNames.add(key(s.name));
    if (!o.stepTypes.includes(s.stepType)) err(`${p}.stepType`, `Step "${s.name || i + 1}": step type "${s.stepType}" isn't one of ${o.stepTypes.join(", ")}.`);
    pick(`${p}.scope`, s.scope, o.scopes, "Scope");
    pick(`${p}.taskAllocationType`, s.taskAllocationType, o.allocationTypes, "Task allocation");
    if (s.stepType === "Callout" && blank(s.integrationDefinition)) err(`${p}.integrationDefinition`, `Callout step "${s.name}" needs an integration provider definition.`);
    if (s.stepType === "AutoTask" && blank(s.flowDefinitionName)) err(`${p}.flowDefinitionName`, `Auto Task step "${s.name}" needs a flow (API name).`);
    // p16 2026-11-26 order 00000128: a Pause with no resume condition (ResumeOnConditionData) completed the moment DRO reached it.
    if (s.stepType === "Pause") warn(`${p}.stepType`, `Pause step "${s.name}": Salesforce completes a Pause that has no resume condition as soon as it is reached, so it won't wait. Use a Manual Task for a wait that a person ends.`);
    if (s.stepType === "ManualTask" && blank(s.assignedTo)) warn(`${p}.assignedTo`, `Manual Task step "${s.name}" has no queue / user — a task assignment rule must route it.`);
    if (!blank(s.stage) && !stageNames.has(key(s.stage!))) err(`${p}.stage`, `Step "${s.name || i + 1}" is in stage "${s.stage}", which isn't one of this plan's stages.`);
    if (s.stepType !== "Callout" && !blank(s.integrationDefinition)) warn(`${p}.integrationDefinition`, `Step "${s.name}" isn't a Callout; its integration is ignored by DRO.`);
    if (s.condition) {
      const rules = s.condition.rules ?? [];
      if (!rules.length) err(`${p}.condition`, `Step "${s.name || i + 1}": the condition has no rules — add one or remove the condition.`);
      rules.forEach((r, j) => {
        const at = `${p}.condition.${j}`;
        if (r.field !== "product" && r.field !== "action") err(at, `Step "${s.name || i + 1}": a condition can check the product or the order action.`);
        if (r.operator !== "Equals" && r.operator !== "NotEquals") err(at, `Step "${s.name || i + 1}": a condition rule is "is" or "is not".`);
        if (blank(r.value)) err(at, `Step "${s.name || i + 1}": condition rule ${j + 1} needs a ${r.field === "action" ? "action" : "product"}.`);
        else if (r.field === "action" && !conditionAction(r.value)) err(at, `Step "${s.name || i + 1}": "${r.value}" isn't an order action (${CONDITION_ACTIONS.join(", ")}).`);
        // A condition only sees the products whose scenario brings THIS step's stage into the plan (p16 2026-11-26 order 00000128:
        // "W4 Circuit Turn Up Test" = product Access Circuit was Skipped — the W4 stage came from the appliance / visit / security scenarios).
        else if (r.field === "product" && r.operator === "Equals" && (s.condition!.logic !== "OR" || rules.length === 1) && !bp.scenarios.some(sc => sc.product && key(sc.product) === key(r.value) && (!sc.stage || key(sc.stage) === key(s.stage || bp.group.name))))
          warn(at, `Step "${s.name || i + 1}" runs only for product "${r.value}", but no scenario runs "${r.value}" in this step's stage (${s.stage || bp.group.name}) — the step will always be skipped. Add a scenario for that product on this stage, or move the step.`);
      });
    }
  });

  const edges: { from: string; to: string }[] = [];
  bp.dependencies.forEach((d, i) => {
    const p = `dependencies.${i}`;
    const a = findStep(bp, d.step);
    const b = findStep(bp, d.dependsOn);
    if (!a) err(`${p}.step`, `Dependency ${i + 1}: step "${d.step}" isn't in this plan.`);
    if (!b) err(`${p}.dependsOn`, `Dependency ${i + 1}: step "${d.dependsOn}" isn't in this plan.`);
    if (a && b && a.key === b.key) err(p, `"${a.name}" can't depend on itself.`);
    pick(`${p}.scope`, d.scope, o.scopes, "Dependency scope");
    if (a && b && a.key !== b.key) edges.push({ from: b.key, to: a.key });
  });
  const dupes = new Set<string>();
  for (const e of edges) { const k = `${e.from}>${e.to}`; if (dupes.has(k)) warn("dependencies", `A dependency is listed twice (${findStep(bp, e.to)?.name} → ${findStep(bp, e.from)?.name}).`); dupes.add(k); }
  const g = dependencyGraph(bp.steps.map(s => s.key), edges);
  if (g.cycle.length) err("dependencies", `Dependency loop between ${g.cycle.map(k => `"${findStep(bp, k)?.name ?? k}"`).join(", ")} — these steps could never start.`);
  if (bp.steps.length > 1 && !bp.dependencies.length) warn("dependencies", "No dependencies: every step starts at the same time. Add dependencies if the steps must run in order.");

  if (!bp.scenarios.length) warn("scenarios", "No fulfillment scenario: no order will run this group until a scenario links it to a product and action.");
  bp.scenarios.forEach((s, i) => {
    const p = `scenarios.${i}`;
    if (blank(s.name)) err(`${p}.name`, `Scenario ${i + 1} needs a name.`);
    if (blank(s.product) && blank(s.productClassification)) err(`${p}.product`, `Scenario "${s.name || i + 1}" needs a product or a product classification.`);
    if (!s.actions?.length) err(`${p}.actions`, `Scenario "${s.name || i + 1}" needs at least one order action.`);
    if (!blank(s.stage) && !stageNames.has(key(s.stage!))) err(`${p}.stage`, `Scenario "${s.name || i + 1}" is for stage "${s.stage}", which isn't one of this plan's stages.`);
    for (const a of s.actions ?? []) pick(`${p}.actions`, a, o.actions, "Action");
  });

  bp.jeopardyRules.forEach((r, i) => {
    const p = `jeopardyRules.${i}`;
    if (!o.stepTypes.includes(r.stepType)) err(`${p}.stepType`, `Jeopardy rule ${i + 1}: step type "${r.stepType}" isn't valid.`);
    if (!(typeof r.estimatedDuration === "number" && Number.isInteger(r.estimatedDuration) && r.estimatedDuration > 0)) err(`${p}.estimatedDuration`, `Jeopardy rule ${i + 1}: estimated duration must be a whole number above 0.`);
    if (!(typeof r.jeopardyThreshold === "number" && Number.isInteger(r.jeopardyThreshold) && r.jeopardyThreshold > 0)) err(`${p}.jeopardyThreshold`, `Jeopardy rule ${i + 1}: jeopardy threshold must be a whole number above 0.`);
    pick(`${p}.estimatedDurationUnit`, r.estimatedDurationUnit, o.durationUnits, "Unit");
    pick(`${p}.jeopardyThresholdUnit`, r.jeopardyThresholdUnit, o.durationUnits, "Unit");
    if (!bp.steps.some(s => s.stepType === r.stepType)) warn(`${p}.stepType`, `Jeopardy rule ${i + 1} is for ${r.stepType} steps, but this plan has none (the rule still applies org-wide).`);
  });

  bp.falloutRules.forEach((r, i) => {
    const p = `falloutRules.${i}`;
    if (r.stepType !== "Callout" && r.stepType !== "AutoTask") err(`${p}.stepType`, `Fallout rule ${i + 1}: fallout applies to Callout or AutoTask steps.`);
    pick(`${p}.retryPolicy`, r.retryPolicy, o.retryPolicies, "Retry policy");
    for (const m of falloutRuleProblems({ retryPolicy: r.retryPolicy ?? null, retriesAllowed: r.retriesAllowed ?? null, retryIntervals: r.retryIntervals ?? null })) err(p, `Fallout rule ${i + 1}: ${m}`);
    for (const m of falloutRuleWarnings({ retryPolicy: r.retryPolicy ?? null })) warn(`${p}.retryPolicy`, `Fallout rule ${i + 1}: ${m}`);
    if (blank(r.falloutQueue)) warn(`${p}.falloutQueue`, `Fallout rule ${i + 1} has no fallout queue — after the retries nobody is notified.`);
  });

  const pairs = new Set<string>();
  (bp.decompositions ?? []).forEach((d, i) => {
    const p = `decompositions.${i}`;
    if (blank(d.source)) err(`${p}.source`, `Decomposition rule ${i + 1} needs the commercial (source) product.`);
    if (blank(d.destination)) err(`${p}.destination`, `Decomposition rule ${i + 1} needs the fulfillment (destination) product.`);
    if (!blank(d.source) && !blank(d.destination) && key(d.source) === key(d.destination)) err(p, `Decomposition rule ${i + 1}: a product can't decompose into itself.`);
    if (d.priority != null && !(Number.isInteger(d.priority) && d.priority > 0)) err(`${p}.priority`, `Decomposition rule ${i + 1}: priority must be a whole number above 0.`);
    const k = `${key(d.source ?? "")}>${key(d.destination ?? "")}`;
    if (pairs.has(k)) err(p, `Decomposition "${d.source} → ${d.destination}" is listed twice.`);
    pairs.add(k);
    if (!blank(d.destination) && !bp.scenarios.some(s => s.product && key(s.product) === key(d.destination)))
      warn(`${p}.destination`, `"${d.destination}" has no scenario in this plan — after decomposition DRO builds the plan from scenarios on the fulfillment products, so this line gets no steps unless another group's scenario covers it.`);
  });

  if (requestCount(bp) > GRAPH_LIMIT) err("steps", `This blueprint needs ${requestCount(bp)} records; one all-or-nothing Salesforce transaction allows ${GRAPH_LIMIT}. Split it.`);
  return out;
}

/** Products named in step conditions (they must already exist — the condition stores the product's Id). */
export function conditionProducts(bp: DroBlueprint): string[] {
  return [...new Set(bp.steps.flatMap(s => (s.condition?.rules ?? []).filter(r => r.field === "product" && !blank(r.value)).map(r => r.value.trim())))];
}

/** Names the server must resolve to Ids, by kind. */
export function blueprintNames(bp: DroBlueprint) {
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x && !!x.trim()).map(x => x.trim()))];
  return {
    flows: uniq([...bp.steps.filter(s => s.stepType === "AutoTask").map(s => s.flowDefinitionName), ...bp.jeopardyRules.map(r => r.flowDefinition), ...bp.falloutRules.map(r => r.flowDefinitionName)]),
    integrations: uniq([...bp.steps.filter(s => s.stepType === "Callout").map(s => s.integrationDefinition), ...bp.jeopardyRules.map(r => r.integrationDefinition), ...bp.falloutRules.map(r => r.integrationDefinition)]),
    assignees: uniq(bp.steps.map(s => s.assignedTo)),
    queues: uniq(bp.falloutRules.map(r => r.falloutQueue)),
    products: uniq([...bp.scenarios.map(s => s.product), ...(bp.decompositions ?? []).flatMap(d => [d.source, d.destination]), ...conditionProducts(bp)]),
    decompositionSources: uniq((bp.decompositions ?? []).map(d => d.source)),
    decompositionDestinations: uniq((bp.decompositions ?? []).map(d => d.destination)),
    classifications: uniq(bp.scenarios.map(s => s.productClassification)),
  };
}

export interface ResolvedNames {
  /** name (as typed) → Id. Missing names are reported as errors by the server. */
  integrations: Record<string, string>; assignees: Record<string, string>; queues: Record<string, string>; products: Record<string, string>; classifications: Record<string, string>;
  /** Fulfillment products to CREATE in the same transaction (destination names that don't exist yet). */
  newProducts?: string[];
  /** Existing fulfillment products (name → Id) whose Decomposition Scope is empty and will be set. */
  scopeProducts?: Record<string, string>;
  /** Decomposition Scope value for created / updated fulfillment products (org picklist; default OrderLineItem). */
  decompositionScope?: string;
  /** Product2 "Technical" record type Id. Salesforce only decomposes into TECHNICAL products (p13 2026-11-19: Commercial destinations → DecompositionStatus NotSubmitted). */
  technicalRecordTypeId?: string | null;
}

export interface CompositeSubrequest { method: "POST" | "PATCH"; url: string; referenceId: string; body: Record<string, unknown> }

/** One all-or-nothing Composite request in dependency order: fulfillment products → group → steps → dependencies → scenarios → decomposition rules → rules → workspace. */
export function buildCompositeRequests(bp: DroBlueprint, resolved: ResolvedNames, apiVersion: string): { requests: CompositeSubrequest[]; labels: Record<string, { sobject: string; label: string }> } {
  const base = `/services/data/${apiVersion}/sobjects`;
  const requests: CompositeSubrequest[] = [];
  const labels: Record<string, { sobject: string; label: string }> = {};
  const add = (sobject: string, ref: string, label: string, body: Record<string, unknown>) => {
    const clean = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null && v !== undefined && v !== ""));
    requests.push({ method: "POST", url: `${base}/${sobject}`, referenceId: ref, body: clean });
    labels[ref] = { sobject, label };
  };
  const t = (v: string | null | undefined) => (v ?? "").trim() || null;
  const ids: ResolvedNames = { ...resolved, products: { ...resolved.products } };
  const scope = resolved.decompositionScope ?? "OrderLineItem";

  // Fulfillment products first, so scenarios and decomposition rules below can reference them.
  (resolved.newProducts ?? []).forEach((name, i) => {
    add("Product2", `prod${i}`, `Fulfillment product ${name}`, { Name: name, RecordTypeId: resolved.technicalRecordTypeId ?? null, IsActive: true, IsAssetizable: true, DecompositionScope: scope, Description: "Fulfillment (technical) product created by the Orchestration Plan Builder." });
    ids.products[name] = `@{prod${i}.id}`;
  });
  Object.entries(resolved.scopeProducts ?? {}).forEach(([name, id], i) => {
    requests.push({ method: "PATCH", url: `${base}/Product2/${id}`, referenceId: `prodscope${i}`, body: { DecompositionScope: scope } });
    labels[`prodscope${i}`] = { sobject: "Product2", label: `Decomposition scope ${scope} on ${name}` };
  });

  const groups = blueprintGroups(bp);
  const grpRef = (i: number) => (i === 0 ? "grp" : `grp${i}`);
  const usage = (i: number) => groups[i]?.usageType ?? bp.group.usageType ?? "Fulfillment";
  groups.forEach((g, i) => add("FulfillmentStepDefinitionGroup", grpRef(i), `Group ${g.name}`, { Name: g.name.trim(), UsageType: usage(i) }));
  const stepRef = new Map<string, string>();
  bp.steps.forEach((s, i) => {
    const ref = `step${i}`;
    stepRef.set(s.key, ref);
    const gi = stageIndex(bp, s.stage);
    add("FulfillmentStepDefinition", ref, `Step ${s.name}`, {
      Name: s.name.trim(), StepDefinitionGroupId: `@{${grpRef(gi)}.id}`, StepType: s.stepType, Scope: s.scope ?? "Plan", UsageType: usage(gi),
      FlowDefinitionName: s.stepType === "AutoTask" ? t(s.flowDefinitionName) : null,
      IntegrationDefinitionNameId: s.stepType === "Callout" && t(s.integrationDefinition) ? ids.integrations[t(s.integrationDefinition)!] : null,
      AssignedToId: t(s.assignedTo) ? ids.assignees[t(s.assignedTo)!] : null,
      TaskAllocationType: s.taskAllocationType ?? null, OmniscriptName: t(s.omniscriptName), Description: t(s.description),
      IsSkipBranch: typeof s.isSkipBranch === "boolean" ? s.isSkipBranch : null,
      ExecuteOnConditionData: s.condition ? conditionData(s.condition, name => ids.products[name]) : null,
    });
  });
  bp.dependencies.forEach((d, i) => {
    const a = findStep(bp, d.step)!;
    const b = findStep(bp, d.dependsOn)!;
    const name = t(d.name) ?? `${a.name}_after_${b.name}`.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 80);
    add("FulfillmentStepDependencyDef", `dep${i}`, `Dependency ${a.name} waits for ${b.name}`, {
      Name: name, FulfillmentStepDefinitionId: `@{${stepRef.get(a.key)}.id}`, DependsOnStepDefinitionId: `@{${stepRef.get(b.key)}.id}`, DependencyScope: d.scope ?? "Plan",
    });
  });
  bp.scenarios.forEach((s, i) => {
    const targets = scenarioStages(bp, s);
    targets.forEach((gi, j) => {
      // One scenario record per stage it runs (Salesforce links a scenario to ONE group); suffixed with the stage when there are several.
      const name = targets.length > 1 ? `${s.name.trim()} - ${groups[gi].name.trim()}`.slice(0, 80) : s.name.trim();
      add("ProductFulfillmentScenario", targets.length > 1 ? `scn${i}_${j}` : `scn${i}`, `Scenario ${name}`, {
        Name: name, FulfillmentStepDefnGroupId: `@{${grpRef(gi)}.id}`, UsageType: usage(gi), Action: s.actions.join(";"),
        ProductId: t(s.product) ? ids.products[t(s.product)!] : null, ProductClassificationId: t(s.productClassification) ? ids.classifications[t(s.productClassification)!] : null,
      });
    });
  });
  (bp.decompositions ?? []).forEach((d, i) => add("ProductFulfillmentDecompRule", `dcr${i}`, `Decomposition ${d.source} → ${d.destination}`, {
    Name: (t(d.name) ?? `${d.source.trim()} - ${d.destination.trim()}`).slice(0, 80),
    SourceProductId: ids.products[d.source.trim()], DestinationProductId: ids.products[d.destination.trim()], Priority: d.priority ?? 1,
  }));
  bp.jeopardyRules.forEach((r, i) => add("FulfillmentStepJeopardyRule", `jr${i}`, `Jeopardy rule for ${r.stepType}`, {
    StepType: r.stepType, EstimatedDuration: r.estimatedDuration, EstimatedDurationUnit: r.estimatedDurationUnit, JeopardyThreshold: r.jeopardyThreshold, JeopardyThresholdUnit: r.jeopardyThresholdUnit,
    FlowDefinition: t(r.flowDefinition), IntegrationDefinitionId: t(r.integrationDefinition) ? ids.integrations[t(r.integrationDefinition)!] : null,
  }));
  bp.falloutRules.forEach((r, i) => add("FulfillmentFalloutRule", `fr${i}`, `Fallout rule ${r.stepType}${r.errorCode ? ` ${r.errorCode}` : ""}`, {
    StepType: r.stepType, ErrorCode: t(r.errorCode), RetryPolicy: r.retryPolicy ?? null, RetriesAllowed: r.retriesAllowed ?? null, RetryIntervals: t(r.retryIntervals),
    FalloutQueueId: t(r.falloutQueue) ? ids.queues[t(r.falloutQueue)!] : null, FlowDefinitionName: t(r.flowDefinitionName),
    IntegrationDefinitionId: t(r.integrationDefinition) ? ids.integrations[t(r.integrationDefinition)!] : null,
  }));
  if (bp.workspace?.name?.trim()) {
    add("FulfillmentWorkspace", "ws", `Workspace ${bp.workspace.name}`, { Name: bp.workspace.name.trim(), Description: t(bp.workspace.description) });
    groups.forEach((g, i) => add("FulfillmentWorkspaceItem", i === 0 ? "wsi" : `wsi${i}`, `Workspace item ${g.name}`, { FulfillmentWorkspaceId: "@{ws.id}", FulfillmentStepDefinitionGroupId: `@{${grpRef(i)}.id}`, ShowOrder: i + 1 }));
  }
  return { requests, labels };
}

/* ───────────────────────── AI output → blueprint ───────────────────────── */

const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const o = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** AI / pasted condition → plain rules (or null). Accepts "is"/"equals"/"is not"/"not equals"; action values like "Add", "No Change". */
export function normalizeCondition(v: unknown): BlueprintCondition | null {
  const c = o(v);
  const rules = arr(c.rules).map(x => {
    const r = o(x);
    const field: BlueprintConditionRule["field"] = /action/i.test(s(r.field) ?? "") ? "action" : "product";
    const operator: BlueprintConditionRule["operator"] = /not|!=|≠/i.test(s(r.operator) ?? "") ? "NotEquals" : "Equals";
    const value = s(r.value) ?? "";
    return { field, operator, value: field === "action" ? conditionAction(value) ?? value : value };
  }).filter(r => r.value);
  if (!rules.length) return null;
  return { logic: /^or$/i.test(s(c.logic) ?? "") ? "OR" : "AND", rules };
}

/** Coerce an AI (or pasted) JSON object into a blueprint — never trusts shape, never invents values. */
export function normalizeBlueprint(x: unknown): DroBlueprint {
  const r = o(x);
  const g = o(r.group);
  const steps: BlueprintStep[] = arr(r.steps).map((v, i) => {
    const st = o(v);
    return {
      key: s(st.key) ?? `s${i + 1}`, name: s(st.name) ?? "", stepType: s(st.stepType) ?? "ManualTask", scope: s(st.scope),
      flowDefinitionName: s(st.flowDefinitionName), integrationDefinition: s(st.integrationDefinition), assignedTo: s(st.assignedTo),
      taskAllocationType: s(st.taskAllocationType), omniscriptName: s(st.omniscriptName), description: s(st.description),
      isSkipBranch: typeof st.isSkipBranch === "boolean" ? st.isSkipBranch : null,
      stage: s(st.stage) ?? s(st.group),
      condition: normalizeCondition(st.condition ?? st.runWhen),
    };
  });
  // Stages: "groups": [...] (stage 1 first) or "group" + "stages".
  const listed = arr(r.groups).map(v => { const d = o(v); return { name: s(d.name) ?? "", usageType: s(d.usageType) ?? "Fulfillment" }; }).filter(x => x.name);
  const first = listed[0] ?? { name: s(g.name) ?? "", usageType: s(g.usageType) ?? "Fulfillment" };
  const extra = listed.length > 1 ? listed.slice(1) : arr(r.stages).map(v => { const d = o(v); return { name: s(d.name) ?? "", usageType: s(d.usageType) ?? "Fulfillment" }; }).filter(x => x.name);
  // A step naming the first stage explicitly is the same as no stage.
  for (const st of steps) if (st.stage && key(st.stage) === key(first.name)) st.stage = null;
  // Keys must be unique — re-key duplicates.
  const used = new Set<string>();
  for (const st of steps) { let k = st.key; let j = 2; while (used.has(k)) k = `${st.key}_${j++}`; st.key = k; used.add(k); }
  return {
    group: first,
    ...(extra.length ? { stages: extra } : {}),
    steps,
    dependencies: arr(r.dependencies).map(v => { const d = o(v); return { step: s(d.step) ?? "", dependsOn: s(d.dependsOn) ?? "", scope: s(d.scope), name: s(d.name) }; }).filter(d => d.step || d.dependsOn),
    scenarios: arr(r.scenarios).map(v => { const d = o(v); const st = s(d.stage) ?? s(d.group); return { name: s(d.name) ?? "", product: s(d.product), productClassification: s(d.productClassification), actions: arr(d.actions).map(s).filter((a): a is string => !!a), ...(st ? { stage: st } : {}) }; }),
    jeopardyRules: arr(r.jeopardyRules).map(v => { const d = o(v); return { stepType: s(d.stepType) ?? "", flowDefinition: s(d.flowDefinition), integrationDefinition: s(d.integrationDefinition), estimatedDuration: n(d.estimatedDuration), estimatedDurationUnit: s(d.estimatedDurationUnit) ?? "Hours", jeopardyThreshold: n(d.jeopardyThreshold), jeopardyThresholdUnit: s(d.jeopardyThresholdUnit) ?? "Hours" }; }),
    decompositions: arr(r.decompositions).map(v => { const d = o(v); return { name: s(d.name), source: s(d.source) ?? "", destination: s(d.destination) ?? "", priority: n(d.priority) }; }).filter(d => d.source || d.destination),
    falloutRules: arr(r.falloutRules).map(v => { const d = o(v); return { stepType: s(d.stepType) ?? "Callout", errorCode: s(d.errorCode), retryPolicy: s(d.retryPolicy), retriesAllowed: n(d.retriesAllowed), retryIntervals: s(d.retryIntervals), falloutQueue: s(d.falloutQueue), integrationDefinition: s(d.integrationDefinition), flowDefinitionName: s(d.flowDefinitionName) }; }),
    workspace: s(o(r.workspace).name) ? { name: s(o(r.workspace).name)!, description: s(o(r.workspace).description) } : null,
  };
}

export const BLUEPRINT_AI_SYSTEM = `You design a Salesforce Revenue Cloud DYNAMIC REVENUE ORCHESTRATOR (DRO) fulfillment flow from the user's description. Output ONLY one JSON object, no markdown:
{
  "groups": [ { "name": string, "usageType": "Fulfillment" } ],
  "steps": [ { "key": "s1", "name": string, "group": "<name of the group (stage) this step is in>", "stepType": "AutoTask"|"Callout"|"ManualTask"|"Milestone"|"Pause"|"StagedAssetize", "scope": "Plan"|"Bundle"|"LineItem"|null,
               "flowDefinitionName": string|null, "integrationDefinition": string|null, "assignedTo": string|null, "taskAllocationType": "ContextBased"|"LeastLoaded"|"RoundRobin"|null, "description": string|null,
               "condition": { "logic": "AND"|"OR", "rules": [ { "field": "product"|"action", "operator": "Equals"|"NotEquals", "value": string } ] } | null } ],
  "dependencies": [ { "step": "<key of the step that WAITS>", "dependsOn": "<key of the step it waits FOR>", "scope": "Plan"|"LineItem"|"Bundle"|null } ],
  "scenarios": [ { "name": string, "product": string|null, "productClassification": string|null, "actions": ["Add"|"Amend"|"Renew"|"No Change"|"Cancel"], "group": "<only this stage>"|null } ],
  "jeopardyRules": [ { "stepType": string, "estimatedDuration": integer, "estimatedDurationUnit": "Seconds"|"Minutes"|"Hours"|"Days", "jeopardyThreshold": integer, "jeopardyThresholdUnit": "Seconds"|"Minutes"|"Hours"|"Days", "flowDefinition": string|null, "integrationDefinition": string|null } ],
  "falloutRules": [ { "stepType": "Callout"|"AutoTask", "errorCode": string|null, "retryPolicy": "Immediate"|"Monotonous"|"Staggered"|null, "retriesAllowed": integer|null, "retryIntervals": string|null, "falloutQueue": string|null, "integrationDefinition": string|null } ],
  "decompositions": [ { "name": string|null, "source": "<commercial product the customer buys>", "destination": "<fulfillment / technical product it splits into>", "priority": integer|null } ],
  "workspace": { "name": string, "description": string|null } | null,
  "notes": [string]
}
RULES:
- STAGES: "groups" lists the step definition groups in order. ONE group unless the user describes several stages / phases / lanes / step groups ("Stage 1: …, Stage 2: …", "Phase 1 …", "Procure, then Ship, then Install"): then one group PER stage, in the user's order, named as the user named them (else "<flow name> - <stage>"), and every step's "group" is the stage it was listed under. With one group, "group" on steps may be omitted.
- Dependencies may link steps in DIFFERENT stages ("Q in stage 4 waits for X in stage 1" → { step: Q's key, dependsOn: X's key }). When stages simply follow each other and the user gives no detail, the first step(s) of stage N+1 wait for the last step(s) of stage N.
- A scenario applies to EVERY stage unless the user ties it to one stage (then set "group"). With 2+ stages and no workspace named, add workspace { name: "<flow name> Workspace" } so the stages show as lanes, and add a note saying so.
- Step types: work done by an external system / API → Callout (needs integrationDefinition = the integration provider definition NAME the user gave); automated Salesforce logic → AutoTask (needs flowDefinitionName = the flow API name the user gave); work a person or team does → ManualTask (assignedTo = the queue / user name the user gave; a QUEUE also needs taskAllocationType — the method the user said, else "RoundRobin" with a note); a "done"/"fulfilled" checkpoint → Milestone; "wait for" an external confirmation → Pause; "create the assets" → StagedAssetize.
- "then", "after", "once X is done" → a dependency (the later step depends on the earlier). Steps the user lists in sequence run in sequence. Steps "in parallel" share the same dependency.
- Scenarios: "when a Laptop is ordered" → product "Laptop", actions ["Add"]; "on cancellation" → ["Cancel"]; "on upgrade / change" → ["Amend"].
- Jeopardy: "should take 2 hours, late after 30 more minutes" → estimatedDuration 2 Hours, jeopardyThreshold 30 Minutes.
- Fallout: "retry 3 times" → Immediate, retriesAllowed 3; "retry every 5 minutes, 3 times" → Monotonous, retriesAllowed 3, retryIntervals "5" ONLY when the user explicitly names Monotonous; otherwise any timed or growing retry ("every 5 minutes", "after 5, 15 and 60 minutes") → Immediate with that many retries, plus a note that Salesforce currently fails Monotonous and Staggered retries at run time. Never choose Staggered.
- Decomposition: "X decomposes / splits into A and B", "X is fulfilled as A and B" → one decompositions entry per destination (source X). Destination products that don't exist are created as fulfillment products. When there is decomposition, the scenarios should name the DESTINATION products (DRO builds the plan from them).
- Workspace: "work queue / workspace called W" → workspace { name: W }.
- Conditions: "X runs only when / only if / only for …", "skip X unless …" → that step's "condition". Product rules: { field: "product", operator: "Equals" ("is") or "NotEquals" ("is not"), value: the product NAME exactly as the user wrote it }. Action rules: { field: "action", value: "ADD" (new / added), "AMEND" (amended / changed / upgraded), "RENEW", "CANCEL" (cancelled), "NOCHANGE" }. Several rules joined by "and" → logic "AND", by "or" → "OR". Steps without such wording have condition null. A false condition makes Salesforce SKIP the step.
- NEVER invent flow, integration, queue, user or product names. Leave them null and add a note saying which is needed.
- Use short clear step names. Keys are s1, s2, … in the order the user described.`;
