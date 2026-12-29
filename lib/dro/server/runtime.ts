import { appUsageApiFromClient, ensureRlmAppUsage } from "@/lib/salesforce/appUsage";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { apiUrl, latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { hasObject, idList, n, s, selectFor } from "@/lib/usage/server/soql";
import {
  allowedRecoveryActions, appJeopardy, blockedBy, falloutRouting, jeopardyFlagged, buildSubmitBody, dependencyGraph, describeRetryPolicy, droActionPath, falloutRuleProblems, falloutRuleWarnings,
  matchFalloutRule, matchJeopardyRule, parseSubmitResponse, planProgress, recoveryUpdate, stepPhase,
  type DroSubmitOptions, type DroSubmitResult, type FalloutRouteDecision, type FalloutRuleLike, type JeopardyRuleLike, type RecoveryAction,
} from "@/lib/dro/orchestration";
import type { DroAutoRouted, DroExceptionRow, DroOrderRow, DroPlanDetail, DroPlanRow, DroRef, DroRequestInfo, DroRuleSummary, DroStep } from "@/lib/dro/types";
import { DroInputError } from "./route";

/**
 * DRO RUN TIME — reads the org's fulfillment requests, plans and steps (describe-guarded: only fields this org has at the DRO API
 * version are queried), submits orders through Salesforce's orchestration actions, and applies operator recovery to steps. Every
 * status shown is Salesforce's; app-computed values (progress, jeopardy estimate, likely fallout rule) are labelled as such in the UI.
 */

type Row = Record<string, unknown>;
const rel = (r: Row, relName: string | null): Row | null => (relName ? ((r[relName] as Row | null) ?? null) : null);
const refOf = (r: Row, idField: string, relName: string | null, ...nameFields: string[]): DroRef | null => {
  const id = s(r, idField);
  if (!id) return null;
  const x = rel(r, relName);
  return { id, name: x ? nameFields.map(f => s(x, f)).find(Boolean) ?? null : null };
};

/* ───────────────────────── Fulfillment requests ───────────────────────── */

const REQUEST_FIELDS = ["Name", "Status", "SalesTransactionType", "ReferenceObjectId", "DecompositionStatus", "PlanCompositionStatus", "AssetizationStatus", "PlanExecutionStatus", "PlanId", "CreatedDate"];

function toRequest(r: Row): DroRequestInfo {
  return {
    id: s(r, "Id")!, name: s(r, "Name"), status: s(r, "Status"), type: s(r, "SalesTransactionType"),
    decompositionStatus: s(r, "DecompositionStatus"), planCompositionStatus: s(r, "PlanCompositionStatus"), assetizationStatus: s(r, "AssetizationStatus"),
    planExecutionStatus: s(r, "PlanExecutionStatus"), planId: s(r, "PlanId"), createdDate: s(r, "CreatedDate"),
  };
}

/** Latest fulfillment request per reference (order / quote) Id or per plan Id. */
async function requestsBy(client: SalesforceClient, field: "ReferenceObjectId" | "PlanId", ids: string[]): Promise<Map<string, DroRequestInfo>> {
  const out = new Map<string, DroRequestInfo>();
  if (!ids.length || !(await hasObject(client, "SalesTransactionFulfillReq"))) return out;
  const q = await selectFor(client, "SalesTransactionFulfillReq", REQUEST_FIELDS);
  if (!q.has(field)) return out;
  const rows = await client.queryAll<Row>(`SELECT ${q.select} FROM SalesTransactionFulfillReq WHERE ${field} IN (${idList(ids)}) ORDER BY CreatedDate DESC LIMIT 2000`);
  for (const r of rows) { const k = s(r, field); if (k && !out.has(k)) out.set(k, toRequest(r)); }
  return out;
}

/* ───────────────────────── Orders → orchestration ───────────────────────── */

export async function listOrders(client: SalesforceClient, opts: { q?: string | null; limit?: number } = {}): Promise<DroOrderRow[]> {
  const q = await selectFor(client, "Order", ["OrderNumber", "Status", "TotalAmount", "EffectiveDate", "ActivatedDate", "LastModifiedDate"], { AccountId: ["Name"] });
  const term = opts.q?.trim();
  const where = term ? `WHERE (OrderNumber LIKE '%${soqlEscape(term)}%' OR Account.Name LIKE '%${soqlEscape(term)}%')` : "";
  const rows = (await client.query<Row>(`SELECT ${q.select} FROM Order ${where} ORDER BY LastModifiedDate DESC LIMIT ${Math.min(Math.max(opts.limit ?? 25, 1), 100)}`)).records;
  const reqs = await requestsBy(client, "ReferenceObjectId", rows.map(r => s(r, "Id")!));
  return rows.map(r => ({
    id: s(r, "Id")!, orderNumber: s(r, "OrderNumber"), status: s(r, "Status"), account: (rel(r, q.rel("AccountId"))?.Name as string | undefined) ?? null,
    amount: n(r, "TotalAmount"), effectiveDate: s(r, "EffectiveDate"), activatedDate: s(r, "ActivatedDate"), request: reqs.get(s(r, "Id")!) ?? null,
  }));
}

export async function orderStatus(client: SalesforceClient, id: string): Promise<DroOrderRow | null> {
  const q = await selectFor(client, "Order", ["OrderNumber", "Status", "TotalAmount", "EffectiveDate", "ActivatedDate"], { AccountId: ["Name"] });
  const r = (await client.query<Row>(`SELECT ${q.select} FROM Order WHERE Id = ${idList([id])} LIMIT 1`)).records[0];
  if (!r) return null;
  const req = (await requestsBy(client, "ReferenceObjectId", [id])).get(id) ?? null;
  return { id, orderNumber: s(r, "OrderNumber"), status: s(r, "Status"), account: (rel(r, q.rel("AccountId"))?.Name as string | undefined) ?? null, amount: n(r, "TotalAmount"), effectiveDate: s(r, "EffectiveDate"), activatedDate: s(r, "ActivatedDate"), request: req };
}

/** Is each orchestration action exposed in this org? (GET /actions/standard/<name>: 200 = yes, 404 = no.) Read-only. */
export async function actionAvailability(client: SalesforceClient): Promise<{ version: string; actions: Record<"orchestrate" | "decompose", "available" | "unavailable" | "unknown"> }> {
  const version = await latestApiVersion(client);
  const probe = async (mode: "orchestrate" | "decompose") => {
    try {
      const r = await client.requestWithDiagnostics(apiUrl(client, version, droActionPath(mode)), { method: "GET" });
      return r.status === 200 ? "available" as const : r.status === 404 ? "unavailable" as const : "unknown" as const;
    } catch { return "unknown" as const; }
  };
  const [orchestrate, decompose] = await Promise.all([probe("orchestrate"), probe("decompose")]);
  return { version, actions: { orchestrate, decompose } };
}

/**
 * Submit an order (or quote) to DRO with Salesforce's invocable action, at the org's newest API version. The result is Salesforce's
 * own response, parsed; the order's fulfillment request is read back afterwards (asynchronous intake may not have created it yet).
 */
export async function submitToOrchestration(client: SalesforceClient, o: DroSubmitOptions): Promise<{ result: DroSubmitResult & { apiVersion: string; action: string }; order: DroOrderRow | null }> {
  if (o.salesTransactionId.startsWith("801")) {
    const before = await orderStatus(client, o.salesTransactionId);
    if (!before) throw new DroInputError("That order doesn't exist in this org (or you can't see it).");
    // Assetization (end of the plan) needs the order's Revenue Lifecycle usage assignment — add it now if the org didn't (p15 order 00000121).
    const usage = await ensureRlmAppUsage(appUsageApiFromClient(client), o.salesTransactionId);
    if (usage.status === "failed") throw new DroInputError(`Not submitted — the order has no Revenue Lifecycle Management usage assignment and the app couldn't add it (${usage.error}). Salesforce would run the plan but refuse to create the assets.`);
  }
  const version = await latestApiVersion(client);
  const r = await client.requestWithDiagnostics(apiUrl(client, version, droActionPath(o.mode)), { method: "POST", body: JSON.stringify(buildSubmitBody(o)) });
  const parsed = parseSubmitResponse(r.status, r.json ?? (r.rawText || null));
  const order = o.salesTransactionId.startsWith("801") ? await orderStatus(client, o.salesTransactionId).catch(() => null) : null;
  return { result: { ...parsed, apiVersion: version, action: droActionPath(o.mode) }, order };
}

/* ───────────────────────── Plans ───────────────────────── */

const PLAN_FIELDS = ["Name", "State", "UsageType", "SourceType", "SourceIdentifier", "Priority", "CreatedDate", "LastModifiedDate"];

async function orderNumbers(client: SalesforceClient, ids: string[]): Promise<Map<string, string>> {
  const orderIds = ids.filter(id => /^801[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/.test(id));
  if (!orderIds.length) return new Map();
  const rows = (await client.query<Row>(`SELECT Id, OrderNumber FROM Order WHERE Id IN (${idList(orderIds)})`)).records;
  return new Map(rows.map(r => [s(r, "Id")!, `Order ${s(r, "OrderNumber") ?? s(r, "Id")}`]));
}

function planBase(r: Row, sources: Map<string, string>): Omit<DroPlanRow, "progress" | "request"> {
  const src = s(r, "SourceIdentifier");
  return {
    id: s(r, "Id")!, name: s(r, "Name"), state: s(r, "State"), usageType: s(r, "UsageType"), sourceType: s(r, "SourceType"), sourceId: src,
    source: src ? sources.get(src) ?? src : null, priority: s(r, "Priority"), createdDate: s(r, "CreatedDate"), lastModifiedDate: s(r, "LastModifiedDate"),
  };
}

export async function listPlans(client: SalesforceClient, opts: { state?: string | null; limit?: number } = {}): Promise<DroPlanRow[]> {
  if (!(await hasObject(client, "FulfillmentPlan"))) return [];
  const q = await selectFor(client, "FulfillmentPlan", PLAN_FIELDS);
  const where = opts.state ? `WHERE State = '${soqlEscape(opts.state)}'` : "";
  const rows = (await client.query<Row>(`SELECT ${q.select} FROM FulfillmentPlan ${where} ORDER BY CreatedDate DESC LIMIT ${Math.min(Math.max(opts.limit ?? 50, 1), 200)}`)).records;
  const ids = rows.map(r => s(r, "Id")!);
  const states = new Map<string, { state: string | null }[]>();
  if (ids.length && (await hasObject(client, "FulfillmentStep"))) {
    const agg = (await client.query<Row>(`SELECT FulfillmentPlanId, State, COUNT(Id) c FROM FulfillmentStep WHERE FulfillmentPlanId IN (${idList(ids)}) GROUP BY FulfillmentPlanId, State`)).records;
    for (const a of agg) { const pid = s(a, "FulfillmentPlanId")!; const list = states.get(pid) ?? []; for (let i = 0; i < (n(a, "c") ?? 0); i++) list.push({ state: s(a, "State") }); states.set(pid, list); }
  }
  const [reqs, sources] = await Promise.all([requestsBy(client, "PlanId", ids), orderNumbers(client, rows.map(r => s(r, "SourceIdentifier")).filter((x): x is string => !!x))]);
  return rows.map(r => ({ ...planBase(r, sources), progress: planProgress(states.get(s(r, "Id")!) ?? []), request: reqs.get(s(r, "Id")!) ?? null }));
}

/* ───────────────────────── Rules (jeopardy / fallout) ───────────────────────── */

type JRule = JeopardyRuleLike & { id: string; name: string | null };
type FRule = FalloutRuleLike & { id: string; name: string | null; queue: DroRef | null };

export async function jeopardyRules(client: SalesforceClient): Promise<JRule[]> {
  if (!(await hasObject(client, "FulfillmentStepJeopardyRule"))) return [];
  const q = await selectFor(client, "FulfillmentStepJeopardyRule", ["Name", "StepType", "FlowDefinition", "IntegrationDefinitionId", "EstimatedDuration", "EstimatedDurationUnit", "JeopardyThreshold", "JeopardyThresholdUnit"]);
  return (await client.queryAll<Row>(`SELECT ${q.select} FROM FulfillmentStepJeopardyRule LIMIT 2000`)).map(r => ({
    id: s(r, "Id")!, name: s(r, "Name"), stepType: s(r, "StepType"), flowDefinition: s(r, "FlowDefinition"), integrationDefinitionId: s(r, "IntegrationDefinitionId"),
    estimatedDuration: n(r, "EstimatedDuration"), estimatedDurationUnit: s(r, "EstimatedDurationUnit"), jeopardyThreshold: n(r, "JeopardyThreshold"), jeopardyThresholdUnit: s(r, "JeopardyThresholdUnit"),
  }));
}

export async function falloutRules(client: SalesforceClient): Promise<FRule[]> {
  if (!(await hasObject(client, "FulfillmentFalloutRule"))) return [];
  const q = await selectFor(client, "FulfillmentFalloutRule", ["Name", "StepType", "ErrorCode", "IntegrationDefinitionId", "FlowDefinitionName", "RetryPolicy", "RetriesAllowed", "RetryIntervals"], { FalloutQueueId: ["Name"] });
  return (await client.queryAll<Row>(`SELECT ${q.select} FROM FulfillmentFalloutRule LIMIT 2000`)).map(r => ({
    id: s(r, "Id")!, name: s(r, "Name"), stepType: s(r, "StepType"), errorCode: s(r, "ErrorCode"), integrationDefinitionId: s(r, "IntegrationDefinitionId"),
    flowDefinitionName: s(r, "FlowDefinitionName"), retryPolicy: s(r, "RetryPolicy"), retriesAllowed: n(r, "RetriesAllowed"), retryIntervals: s(r, "RetryIntervals"),
    queue: refOf(r, "FalloutQueueId", q.rel("FalloutQueueId"), "Name"),
  }));
}

export async function ruleSummaries(client: SalesforceClient): Promise<{ jeopardy: DroRuleSummary[]; fallout: DroRuleSummary[] }> {
  const [j, f] = await Promise.all([jeopardyRules(client), falloutRules(client)]);
  return {
    jeopardy: j.map(r => ({ id: r.id, name: r.name, stepType: r.stepType, detail: `Expected ${r.estimatedDuration ?? "?"} ${r.estimatedDurationUnit ?? ""}; in jeopardy ${r.jeopardyThreshold ?? "?"} ${r.jeopardyThresholdUnit ?? ""} later${r.flowDefinition ? ` · flow ${r.flowDefinition}` : ""}`, problems: [] })),
    fallout: f.map(r => ({ id: r.id, name: r.name, stepType: r.stepType, detail: `${r.errorCode ? `Error ${r.errorCode}` : "Any error"} → ${describeRetryPolicy(r)}${r.queue ? ` → queue ${r.queue.name ?? r.queue.id}` : " → no fallout queue"}`, problems: [...falloutRuleProblems(r), ...falloutRuleWarnings(r)] })),
  };
}

/* ───────────────────────── Steps ───────────────────────── */

const STEP_FIELDS = ["Name", "State", "StepType", "FulfillmentPlanId", "FlowDefinitionName", "ExecutionMessage", "RetryAttempts", "JeopardyStatus", "JeopardyThreshold", "JeopardyThresholdUnit",
  "PlannedStartDate", "PlannedCompletionDate", "ActualStartDate", "ActualCompletionDate", "NextEarliestRunTime", "ScopeIdentifierText", "StepDefIdentifier", "LastModifiedDate"];
const STEP_REFS = {
  FulfillmentStepDefinitionId: ["Name", "Scope", "StepDefinitionGroupId"], AssignedToId: ["Name"], FalloutQueueId: ["Name"],
  IntegrationDefinitionNameId: ["DeveloperName", "MasterLabel"], TaskId: ["Subject"], FulfillmentPlanId: ["Name", "State", "SourceIdentifier"],
};

async function readSteps(client: SalesforceClient, where: string, limit: number): Promise<{ rows: Row[]; q: Awaited<ReturnType<typeof selectFor>> }> {
  const q = await selectFor(client, "FulfillmentStep", STEP_FIELDS, STEP_REFS);
  const rows = await client.queryAll<Row>(`SELECT ${q.select} FROM FulfillmentStep WHERE ${where} ORDER BY CreatedDate ASC LIMIT ${limit}`);
  return { rows, q };
}

async function groupNames(client: SalesforceClient, groupIds: string[]): Promise<Map<string, string>> {
  if (!groupIds.length) return new Map();
  const rows = (await client.query<Row>(`SELECT Id, Name FROM FulfillmentStepDefinitionGroup WHERE Id IN (${idList(groupIds)})`)).records;
  return new Map(rows.map(r => [s(r, "Id")!, s(r, "Name") ?? ""]));
}

function toStep(r: Row, q: Awaited<ReturnType<typeof selectFor>>, groups: Map<string, string>, jRules: JRule[], now: number): Omit<DroStep, "sources" | "blockedBy"> {
  const def = rel(r, q.rel("FulfillmentStepDefinitionId"));
  const integration = refOf(r, "IntegrationDefinitionNameId", q.rel("IntegrationDefinitionNameId"), "MasterLabel", "DeveloperName");
  const base = {
    id: s(r, "Id")!, name: s(r, "Name"), state: s(r, "State"), stepType: s(r, "StepType"), scope: def ? s(def, "Scope") : null,
    definition: refOf(r, "FulfillmentStepDefinitionId", q.rel("FulfillmentStepDefinitionId"), "Name"),
    group: def && s(def, "StepDefinitionGroupId") ? groups.get(s(def, "StepDefinitionGroupId")!) ?? null : null,
    assignedTo: refOf(r, "AssignedToId", q.rel("AssignedToId"), "Name"), falloutQueue: refOf(r, "FalloutQueueId", q.rel("FalloutQueueId"), "Name"),
    integration, flowDefinitionName: s(r, "FlowDefinitionName"), task: refOf(r, "TaskId", q.rel("TaskId"), "Subject"),
    executionMessage: s(r, "ExecutionMessage"), retryAttempts: n(r, "RetryAttempts"),
    jeopardyStatus: s(r, "JeopardyStatus"), jeopardyThreshold: n(r, "JeopardyThreshold"), jeopardyThresholdUnit: s(r, "JeopardyThresholdUnit"),
    plannedStart: s(r, "PlannedStartDate"), plannedCompletion: s(r, "PlannedCompletionDate"), actualStart: s(r, "ActualStartDate"), actualCompletion: s(r, "ActualCompletionDate"),
    nextRun: s(r, "NextEarliestRunTime"), scopeIdentifier: s(r, "ScopeIdentifierText"), lastModifiedDate: s(r, "LastModifiedDate"),
  };
  const rule = matchJeopardyRule({ stepType: base.stepType, flowDefinitionName: base.flowDefinitionName, integrationDefinitionId: integration?.id ?? null }, jRules);
  return {
    ...base,
    appJeopardy: appJeopardy({ state: base.state, actualStartDate: base.actualStart, plannedCompletionDate: base.plannedCompletion }, rule, now),
    allowedActions: allowedRecoveryActions(base.state, base.stepType),
  };
}

export async function planDetail(client: SalesforceClient, planId: string, now = Date.now(), opts: { autoRoute?: boolean } = {}): Promise<DroPlanDetail> {
  const autoRouted = opts.autoRoute === false ? [] : await autoRouteFallout(client, { planId });
  const pq = await selectFor(client, "FulfillmentPlan", PLAN_FIELDS);
  const p = (await client.query<Row>(`SELECT ${pq.select} FROM FulfillmentPlan WHERE Id = ${idList([planId])} LIMIT 1`)).records[0];
  if (!p) throw Object.assign(new Error("Fulfillment plan not found in this org."), { status: 404 });
  const sources = await orderNumbers(client, [s(p, "SourceIdentifier")].filter((x): x is string => !!x));

  const [{ rows, q }, jRules, req] = await Promise.all([
    readSteps(client, `FulfillmentPlanId = ${idList([planId])}`, 2000),
    jeopardyRules(client),
    requestsBy(client, "PlanId", [planId]).then(m => m.get(planId) ?? null),
  ]);
  const defRel = q.rel("FulfillmentStepDefinitionId");
  const groups = await groupNames(client, [...new Set(rows.map(r => (rel(r, defRel) ? s(rel(r, defRel)!, "StepDefinitionGroupId") : null)).filter((x): x is string => !!x))]);
  const base = rows.map(r => toStep(r, q, groups, jRules, now));
  const stepIds = base.map(x => x.id);

  let deps: DroPlanDetail["dependencies"] = [];
  const srcByStep = new Map<string, DroStep["sources"]>();
  if (stepIds.length) {
    if (await hasObject(client, "FulfillmentStepDependency")) {
      const dq = await selectFor(client, "FulfillmentStepDependency", ["DependentStepId", "DependsOnStepId"], { DependencyDefinitionId: ["Name"] });
      deps = (await client.queryAll<Row>(`SELECT ${dq.select} FROM FulfillmentStepDependency WHERE DependentStepId IN (${idList(stepIds)}) LIMIT 5000`)).map(r => ({
        id: s(r, "Id")!, stepId: s(r, "DependentStepId")!, dependsOnId: s(r, "DependsOnStepId"), definition: (rel(r, dq.rel("DependencyDefinitionId"))?.Name as string | undefined) ?? null,
      }));
    }
    if (await hasObject(client, "FulfillmentStepSource")) {
      const sq = await selectFor(client, "FulfillmentStepSource", ["StepId", "SourceIdentifier"], { SourceLineItemId: ["Name"] });
      for (const r of await client.queryAll<Row>(`SELECT ${sq.select} FROM FulfillmentStepSource WHERE StepId IN (${idList(stepIds)}) LIMIT 5000`)) {
        const list = srcByStep.get(s(r, "StepId")!) ?? [];
        const line = refOf(r, "SourceLineItemId", sq.rel("SourceLineItemId"), "Name");
        list.push({ id: s(r, "Id")!, line: line ?? (s(r, "SourceIdentifier") ? { id: s(r, "SourceIdentifier")!, name: null } : null), sobject: line?.id.startsWith("802") ? "OrderItem" : line ? "FulfillmentOrderLineItem" : null });
        srcByStep.set(s(r, "StepId")!, list);
      }
    }
  }
  const graph = dependencyGraph(stepIds, deps.filter(d => d.dependsOnId).map(d => ({ from: d.dependsOnId!, to: d.stepId })));
  const stateOf = new Map(base.map(x => [x.id, x.state]));
  const steps: DroStep[] = base.map(x => ({ ...x, sources: srcByStep.get(x.id) ?? [], blockedBy: stepPhase(x.state) === "waiting" ? blockedBy(x.id, graph, id => stateOf.get(id) ?? null) : [] }));

  let fulfillmentOrders: DroPlanDetail["fulfillmentOrders"] = [];
  const src = s(p, "SourceIdentifier");
  if (src && /^801/.test(src) && (await hasObject(client, "FulfillmentOrder"))) {
    const fq = await selectFor(client, "FulfillmentOrder", ["FulfillmentOrderNumber", "Status", "ItemCount", "OrderId"]);
    if (fq.has("OrderId")) fulfillmentOrders = (await client.query<Row>(`SELECT ${fq.select} FROM FulfillmentOrder WHERE OrderId = ${idList([src])} LIMIT 200`)).records.map(r => ({ id: s(r, "Id")!, number: s(r, "FulfillmentOrderNumber"), status: s(r, "Status"), items: n(r, "ItemCount") }));
  }
  return { plan: planBase(p, sources), request: req, steps, dependencies: deps, layers: graph.layers, cycle: graph.cycle, progress: planProgress(steps), fulfillmentOrders, autoRouted };
}

/* ───────────────────────── Exceptions & recovery ───────────────────────── */


/** Failed / fatally failed / on-hold steps and steps Salesforce flagged in jeopardy, newest first, with the likely fallout rule. */
export async function exceptionQueue(client: SalesforceClient, now = Date.now(), opts: { autoRoute?: boolean } = {}): Promise<{ rows: DroExceptionRow[]; rules: Awaited<ReturnType<typeof ruleSummaries>>; autoRouted: DroAutoRouted[] }> {
  if (!(await hasObject(client, "FulfillmentStep"))) return { rows: [], rules: { jeopardy: [], fallout: [] }, autoRouted: [] };
  // Route first, so the rows below already show the queue.
  const autoRouted = opts.autoRoute === false ? [] : await autoRouteFallout(client);
  const [jRules, fRules, rules] = await Promise.all([jeopardyRules(client), falloutRules(client), ruleSummaries(client)]);
  let read: Awaited<ReturnType<typeof readSteps>>;
  try { read = await readSteps(client, "(State IN ('Failed','FatallyFailed','OnHold') OR JeopardyStatus != null)", 300); }
  catch { read = await readSteps(client, "State IN ('Failed','FatallyFailed','OnHold')", 300); }
  const { rows, q } = read;
  const defRel = q.rel("FulfillmentStepDefinitionId");
  const groups = await groupNames(client, [...new Set(rows.map(r => (rel(r, defRel) ? s(rel(r, defRel)!, "StepDefinitionGroupId") : null)).filter((x): x is string => !!x))]);
  const planRel = q.rel("FulfillmentPlanId");
  const out: DroExceptionRow[] = [];
  for (const r of rows) {
    const st = toStep(r, q, groups, jRules, now);
    const phase = stepPhase(st.state);
    const kind = phase === "failed" ? "failed" : phase === "blocked" ? "on-hold" : jeopardyFlagged(st.jeopardyStatus) && (phase === "active" || phase === "waiting") ? "jeopardy" : null;
    if (!kind) continue;
    const plan = rel(r, planRel);
    const rule = kind === "failed" ? matchFalloutRule({ stepType: st.stepType, executionMessage: st.executionMessage, integrationDefinitionId: st.integration?.id ?? null, flowDefinitionName: st.flowDefinitionName, retryAttempts: st.retryAttempts }, fRules) : null;
    out.push({
      step: { ...st, sources: [], blockedBy: [] }, kind,
      plan: { id: s(r, "FulfillmentPlanId")!, name: plan ? s(plan, "Name") : null, state: plan ? s(plan, "State") : null, sourceId: plan ? s(plan, "SourceIdentifier") : null },
      falloutRule: rule ? { id: rule.id, name: rule.name, policy: describeRetryPolicy(rule), queue: rule.queue?.name ?? null } : null,
      needsRouting: st.state === "FatallyFailed" && !st.falloutQueue && !!rule?.queue,
    });
  }
  out.sort((a, b) => (b.step.lastModifiedDate ?? "").localeCompare(a.step.lastModifiedDate ?? ""));
  return { rows: out, rules, autoRouted };
}

/**
 * Assign Fatally Failed steps to their fallout rule's queue (see falloutRouting). Only steps with no fallout queue yet are touched; each
 * update is read back. stepIds narrows it to those steps.
 */
export async function routeFallout(client: SalesforceClient, opts: { stepIds?: string[]; planId?: string } = {}): Promise<{ results: (FalloutRouteDecision & { routed?: boolean; queueAfter?: string | null; ownerAfter?: string | null; error?: string })[] }> {
  if (!(await hasObject(client, "FulfillmentStep"))) return { results: [] };
  const where = opts.stepIds?.length ? `Id IN (${idList(opts.stepIds)})` : `State = 'FatallyFailed' AND FalloutQueueId = null${opts.planId ? ` AND FulfillmentPlanId = ${idList([opts.planId])}` : ""}`;
  const rows = await client.queryAll<Row>(`SELECT Id, Name, State, StepType, ExecutionMessage, IntegrationDefinitionNameId, FlowDefinitionName, RetryAttempts, FalloutQueueId FROM FulfillmentStep WHERE ${where} ORDER BY LastModifiedDate DESC LIMIT 200`);
  if (!rows.length) return { results: [] };
  const decisions = falloutRouting(rows.map(r => ({ stepId: s(r, "Id")!, stepName: s(r, "Name"), state: s(r, "State"), stepType: s(r, "StepType"), executionMessage: s(r, "ExecutionMessage"),
    integrationDefinitionId: s(r, "IntegrationDefinitionNameId"), flowDefinitionName: s(r, "FlowDefinitionName"), retryAttempts: n(r, "RetryAttempts"), falloutQueueId: s(r, "FalloutQueueId") })), await falloutRules(client));
  const results: Awaited<ReturnType<typeof routeFallout>>["results"] = [];
  for (const d of decisions) {
    if (!d.route) { results.push(d); continue; }
    try {
      await client.updateRecord("FulfillmentStep", d.stepId, { FalloutQueueId: d.queueId, OwnerId: d.queueId });
      const after = (await client.query<Row>(`SELECT FalloutQueueId, OwnerId FROM FulfillmentStep WHERE Id = ${idList([d.stepId])} LIMIT 1`)).records[0];
      results.push({ ...d, routed: !!after && s(after, "FalloutQueueId") === d.queueId, queueAfter: after ? s(after, "FalloutQueueId") : null, ownerAfter: after ? s(after, "OwnerId") : null });
    } catch (e) { results.push({ ...d, routed: false, error: e instanceof Error ? e.message : String(e) }); }
  }
  return { results };
}

/**
 * AUTOMATIC FALLOUT ROUTING. Salesforce retries a failed step per its fallout rule and marks it FatallyFailed, but never puts it in the
 * rule's fallout queue (verified p13 + p14). Every time the app reads fulfillment state (Exceptions, a plan, the lifecycle Fulfillment
 * panel) it first routes such steps — same matching and read-back as the Route button, no click needed. One query when there is
 * nothing to route. Failures never break the read; they are simply not reported as routed (the Route button still shows why).
 */
export async function autoRouteFallout(client: SalesforceClient, opts: { planId?: string } = {}): Promise<DroAutoRouted[]> {
  try {
    const r = await routeFallout(client, opts);
    return r.results.flatMap(x => (x.route && x.routed ? [{ stepId: x.stepId, stepName: x.stepName, queueName: x.queueName, ruleName: x.ruleName }] : []));
  } catch { return []; }
}

/**
 * Operator recovery on one step (retry / skip / complete / hold / resume) — an UPDATE of FulfillmentStep.State, the control DRO
 * exposes (no Connect resource exists for it). Allowed transitions are checked against the step's CURRENT state read from Salesforce;
 * the state is read back afterwards so the UI shows what Salesforce actually holds (DRO may move the step on immediately).
 */
export async function recoverStep(client: SalesforceClient, stepId: string, action: RecoveryAction, opts: { flowDefinitionName?: string | null } = {}): Promise<{ before: string | null; requested: string; after: string | null; executionMessage: string | null; planId: string | null; flowBefore: string | null; flowAfter: string | null }> {
  const read = async () => (await client.query<Row>(`SELECT Id, State, StepType, ExecutionMessage, FulfillmentPlanId, FlowDefinitionName FROM FulfillmentStep WHERE Id = ${idList([stepId])} LIMIT 1`)).records[0] ?? null;
  const cur = await read();
  if (!cur) throw Object.assign(new Error("Fulfillment step not found in this org."), { status: 404 });
  let update: Record<string, string>;
  try { update = recoveryUpdate(action, { State: s(cur, "State"), StepType: s(cur, "StepType") }); }
  catch (e) { throw new DroInputError(e instanceof Error ? e.message : String(e)); }
  // Operator fix before a retry: an Auto Task that failed because of its flow gets the corrected flow — checked to be active here first.
  const flow = opts.flowDefinitionName?.trim() || null;
  if (flow && flow !== s(cur, "FlowDefinitionName")) {
    if (action !== "retry" || s(cur, "StepType") !== "AutoTask") throw new DroInputError("A corrected flow can only be given when retrying an Auto Task step.");
    const fv = (await client.query<Row>(`SELECT ApiName, IsActive FROM FlowDefinitionView WHERE ApiName = '${soqlEscape(flow)}' LIMIT 1`)).records[0];
    if (!fv) throw new DroInputError(`Flow "${flow}" doesn't exist in this org — use the flow's API name.`);
    if (fv.IsActive !== true) throw new DroInputError(`Flow "${flow}" has no active version — activate it first.`);
    update = { ...update, FlowDefinitionName: flow };
  }
  await client.updateRecord("FulfillmentStep", stepId, update);
  const after = await read();
  return { before: s(cur, "State"), requested: update.State, after: after ? s(after, "State") : null, executionMessage: after ? s(after, "ExecutionMessage") : null, planId: s(cur, "FulfillmentPlanId"),
    flowBefore: s(cur, "FlowDefinitionName"), flowAfter: after ? s(after, "FlowDefinitionName") : null };
}
