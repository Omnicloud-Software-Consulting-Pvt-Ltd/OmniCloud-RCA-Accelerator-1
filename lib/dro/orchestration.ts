/**
 * DYNAMIC REVENUE ORCHESTRATOR — pure logic shared by the server, the UI and the tests (no server imports).
 *
 * Salesforce contracts verified 2026-11-18 on p10 / p13 (API 66.0):
 *   POST /actions/standard/orchestrateSalesTransaction  { inputs: [{ salesTransactionId, fulfillmentAdapter, intakeRequestType?,
 *        fulfillmentPriority?, priorityLimitAction?, allowOverrideOfPointOfNoReturn? }] }
 *        outputs: requestId, submitStatus (SUCCESS | ERROR | SUBMITTED | REJECTED), errorCode, fulfillmentPlanId, …
 *   POST /actions/standard/decomposeSalesTransaction    same inputs; outputs without fulfillmentPlanId.
 *   FulfillmentStep.State (updateable): Pending, Ready, InProgress, Completed, Skipped, Failed, FatallyFailed, Amended, Cancelled,
 *        Discarded, Scheduled, OnHold. DRO exposes no Connect resource for step recovery — the step's State is the control.
 * Nothing here reports success Salesforce didn't report.
 */

/* ───────────────────────── Orchestration actions ───────────────────────── */

export const DRO_ACTIONS = { orchestrate: "orchestrateSalesTransaction", decompose: "decomposeSalesTransaction" } as const;
export type DroSubmitMode = keyof typeof DRO_ACTIONS;
export const droActionPath = (mode: DroSubmitMode) => `/actions/standard/${DRO_ACTIONS[mode]}`;

export const FULFILLMENT_ADAPTERS = ["StandardOrder", "GenericAdapter"] as const;
export const FULFILLMENT_PRIORITIES = ["Default", "High", "Bulk"] as const;
export const INTAKE_TYPES = ["Asynchronous", "Synchronous"] as const;
export const PRIORITY_LIMIT_ACTIONS = ["Downgrade", "Reject"] as const;

export interface DroSubmitOptions {
  salesTransactionId: string;
  mode: DroSubmitMode;
  fulfillmentAdapter?: (typeof FULFILLMENT_ADAPTERS)[number];
  intakeRequestType?: (typeof INTAKE_TYPES)[number] | null;
  fulfillmentPriority?: (typeof FULFILLMENT_PRIORITIES)[number] | null;
  priorityLimitAction?: (typeof PRIORITY_LIMIT_ACTIONS)[number] | null;
  allowOverrideOfPointOfNoReturn?: boolean | null;
}

/** The invocable-action body. Optional inputs are omitted (not sent as null) so Salesforce applies its own defaults. */
export function buildSubmitBody(o: DroSubmitOptions): { inputs: Record<string, unknown>[] } {
  const input: Record<string, unknown> = { salesTransactionId: o.salesTransactionId, fulfillmentAdapter: o.fulfillmentAdapter ?? "StandardOrder" };
  if (o.intakeRequestType) input.intakeRequestType = o.intakeRequestType;
  if (o.fulfillmentPriority) input.fulfillmentPriority = o.fulfillmentPriority;
  if (o.priorityLimitAction) input.priorityLimitAction = o.priorityLimitAction;
  if (typeof o.allowOverrideOfPointOfNoReturn === "boolean") input.allowOverrideOfPointOfNoReturn = o.allowOverrideOfPointOfNoReturn;
  return { inputs: [input] };
}

export interface DroSubmitResult {
  /** True only when Salesforce said isSuccess AND submitStatus is SUCCESS or SUBMITTED. */
  success: boolean;
  httpStatus: number;
  submitStatus: string | null;
  requestId: string | null;
  fulfillmentPlanId: string | null;
  errorCode: string | null;
  requestedPriority: string | null;
  resolvedPriority: string | null;
  errors: string[];
  raw: unknown;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Parse an invocable action response (any HTTP status): [{ actionName, isSuccess, errors, outputValues }] or a REST error array. */
export function parseSubmitResponse(httpStatus: number, body: unknown): DroSubmitResult {
  const base: DroSubmitResult = { success: false, httpStatus, submitStatus: null, requestId: null, fulfillmentPlanId: null, errorCode: null, requestedPriority: null, resolvedPriority: null, errors: [], raw: body };
  const first = Array.isArray(body) ? obj(body[0]) : obj(body);
  if (!first) return { ...base, errors: [typeof body === "string" && body ? body : `Salesforce returned HTTP ${httpStatus} with no result.`] };
  // REST error: [{ errorCode, message }]
  if (!("outputValues" in first) && !("isSuccess" in first) && (first.errorCode || first.message)) {
    return { ...base, errorCode: str(first.errorCode), errors: (body as unknown[]).map(e => str(obj(e)?.message) ?? "Request failed") };
  }
  const out = obj(first.outputValues) ?? {};
  const errors = (Array.isArray(first.errors) ? first.errors : []).map(e => str(obj(e)?.message) ?? String(e));
  const submitStatus = str(out.submitStatus);
  const errorCode = str(out.errorCode);
  if (errorCode && !errors.length && submitStatus && !/^(SUCCESS|SUBMITTED)$/i.test(submitStatus)) errors.push(`Salesforce returned ${submitStatus} with error code ${errorCode}.`);
  const success = first.isSuccess === true && !!submitStatus && /^(SUCCESS|SUBMITTED)$/i.test(submitStatus) && httpStatus < 400;
  return {
    ...base, success, submitStatus, errorCode, errors,
    requestId: str(out.requestId), fulfillmentPlanId: str(out.fulfillmentPlanId),
    requestedPriority: str(out.requestedFulfillmentPriority), resolvedPriority: str(out.resolvedFulfillmentPriority),
  };
}

/* ───────────────────────── Step states ───────────────────────── */

export const STEP_STATES = ["Pending", "Ready", "InProgress", "Scheduled", "OnHold", "Completed", "Skipped", "Failed", "FatallyFailed", "Amended", "Cancelled", "Discarded"] as const;
export type StepState = (typeof STEP_STATES)[number];
export type StepPhase = "waiting" | "active" | "blocked" | "failed" | "done" | "closed";

const PHASE: Record<string, StepPhase> = {
  Pending: "waiting", Ready: "active", InProgress: "active", Scheduled: "active", OnHold: "blocked",
  Completed: "done", Skipped: "done", Failed: "failed", FatallyFailed: "failed", Amended: "closed", Cancelled: "closed", Discarded: "closed",
};
export const stepPhase = (state: string | null | undefined): StepPhase => PHASE[state ?? ""] ?? "waiting";

export const PHASE_LABEL: Record<StepPhase, string> = { waiting: "Waiting", active: "Running", blocked: "On hold", failed: "Failed", done: "Done", closed: "Superseded" };

/* ───────────────────────── Recovery (exception handling) ───────────────────────── */

export type RecoveryAction = "retry" | "skip" | "complete" | "hold" | "resume";

export const RECOVERY: Record<RecoveryAction, { label: string; to: StepState; description: string; confirm: string }> = {
  retry: { label: "Retry", to: "Ready", description: "Puts the step back to Ready so DRO runs it again (callout / flow re-executed).", confirm: "DRO will run this step again. Callouts are re-sent to the external system." },
  skip: { label: "Skip", to: "Skipped", description: "Marks the step Skipped so the steps that depend on it can continue. The work is NOT done.", confirm: "The step's work will not be done, and every step waiting on it will continue." },
  complete: { label: "Mark complete", to: "Completed", description: "Records the step as Completed — use when the work was done outside Salesforce (e.g. fixed manually in the external system).", confirm: "Only do this if the work really was completed outside DRO; dependent steps will start." },
  hold: { label: "Put on hold", to: "OnHold", description: "Stops the step from running until it is resumed.", confirm: "The step and everything waiting on it stays paused until resumed." },
  resume: { label: "Resume", to: "Ready", description: "Releases a held / paused step so DRO runs it.", confirm: "DRO will run this step now." },
};

/**
 * The recovery actions an operator may take on a step in this state (and step type). Salesforce only lets CALLOUT steps be put on hold
 * ("Failed to set step status on hold. Only callout steps can be put on hold." — verified p13 2026-11-20 on a Milestone).
 */
export function allowedRecoveryActions(state: string | null | undefined, stepType?: string | null): RecoveryAction[] {
  const hold: RecoveryAction[] = stepType === "Callout" ? ["hold"] : [];
  switch (state) {
    case "Failed":
    case "FatallyFailed": return ["retry", "skip", "complete", ...hold];
    case "OnHold": return ["resume", "skip"];
    case "InProgress": return stepType === "ManualTask" || stepType === "Pause" ? ["complete"] : hold;
    // A PENDING step is still waiting on its dependencies. Resume sets State = Ready, which makes DRO run it at once and jump the queue
    // (p16 2026-11-26 order 00000121: "T5 Commissioning Pause" resumed while Pending → Completed before the T4 steps it waits for). So a
    // Pause can only be resumed once DRO has reached it (Ready / Scheduled); a pending one can only be skipped.
    case "Pending": return stepType === "Pause" ? ["skip"] : [...hold, "skip"];
    case "Ready":
    case "Scheduled": return stepType === "Pause" ? ["resume", "skip"] : [...hold, "skip"];
    default: return [];
  }
}

export function recoveryUpdate(action: RecoveryAction, current: { State: string | null; StepType: string | null }): { State: StepState } {
  if (!allowedRecoveryActions(current.State, current.StepType).includes(action)) {
    throw new Error(`"${RECOVERY[action].label}" isn't allowed for a ${current.StepType ?? "step"} in state ${current.State ?? "unknown"}.`);
  }
  return { State: RECOVERY[action].to };
}

/* ───────────────────────── Progress ───────────────────────── */

export interface PlanProgress { total: number; byPhase: Record<StepPhase, number>; byState: Record<string, number>; percent: number; health: "complete" | "failed" | "blocked" | "running" | "not-started" | "empty" }

export function planProgress(steps: { state: string | null }[]): PlanProgress {
  const byPhase: Record<StepPhase, number> = { waiting: 0, active: 0, blocked: 0, failed: 0, done: 0, closed: 0 };
  const byState: Record<string, number> = {};
  for (const s of steps) { byPhase[stepPhase(s.state)]++; byState[s.state ?? "Unknown"] = (byState[s.state ?? "Unknown"] ?? 0) + 1; }
  const counted = steps.length - byPhase.closed;
  const percent = counted > 0 ? Math.round((byPhase.done / counted) * 100) : 0;
  const health = !steps.length ? "empty" : byPhase.failed ? "failed" : byPhase.blocked ? "blocked" : counted > 0 && byPhase.done === counted ? "complete" : byPhase.active || byPhase.done ? "running" : "not-started";
  return { total: steps.length, byPhase, byState, percent, health };
}

/* ───────────────────────── Dependency graph ───────────────────────── */

export interface GraphEdge { from: string; to: string }   // `to` depends on `from` (from runs first)
export interface GraphResult {
  /** Execution layers: layer 0 runs first; steps in one layer can run in parallel. */
  layers: string[][];
  /** Nodes on a dependency loop (never runnable). Empty when the graph is acyclic. */
  cycle: string[];
  /** Edges whose endpoints aren't in the node list (e.g. a dependency on a step in another group). */
  external: GraphEdge[];
  /** Per node: the nodes it waits for / that wait for it. */
  upstream: Record<string, string[]>;
  downstream: Record<string, string[]>;
}

/** Kahn layering. Deterministic: nodes keep their input order inside a layer. */
export function dependencyGraph(nodes: string[], edges: GraphEdge[]): GraphResult {
  const set = new Set(nodes);
  const upstream: Record<string, string[]> = Object.fromEntries(nodes.map(n => [n, [] as string[]]));
  const downstream: Record<string, string[]> = Object.fromEntries(nodes.map(n => [n, [] as string[]]));
  const external: GraphEdge[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    if (!set.has(e.from) || !set.has(e.to)) { external.push(e); continue; }
    const k = `${e.from}>${e.to}`;
    if (seen.has(k)) continue;
    seen.add(k);
    upstream[e.to].push(e.from);
    downstream[e.from].push(e.to);
  }
  const indeg = new Map(nodes.map(n => [n, upstream[n].length]));
  const layers: string[][] = [];
  let frontier = nodes.filter(n => indeg.get(n) === 0);
  const placed = new Set<string>();
  while (frontier.length) {
    layers.push(frontier);
    frontier.forEach(n => placed.add(n));
    const next: string[] = [];
    for (const n of frontier) for (const d of downstream[n]) { indeg.set(d, indeg.get(d)! - 1); if (indeg.get(d) === 0) next.push(d); }
    frontier = nodes.filter(n => next.includes(n));
  }
  return { layers, cycle: nodes.filter(n => !placed.has(n)), external, upstream, downstream };
}

/** For a run-time plan: steps that can't start because something they wait for failed / is on hold. */
export function blockedBy(stepId: string, graph: GraphResult, stateOf: (id: string) => string | null): string[] {
  const out = new Set<string>();
  const walk = (id: string) => { for (const up of graph.upstream[id] ?? []) { const p = stepPhase(stateOf(up)); if (p === "failed" || p === "blocked") out.add(up); else if (p !== "done") walk(up); } };
  walk(stepId);
  return [...out];
}

/* ───────────────────────── Jeopardy ───────────────────────── */

const UNIT_MS: Record<string, number> = { Seconds: 1_000, Minutes: 60_000, Hours: 3_600_000, Days: 86_400_000 };
export const durationMs = (value: number | null | undefined, unit: string | null | undefined) => (typeof value === "number" && unit && UNIT_MS[unit] ? value * UNIT_MS[unit] : null);

export interface JeopardyRuleLike { stepType: string | null; flowDefinition: string | null; integrationDefinitionId: string | null; estimatedDuration: number | null; estimatedDurationUnit: string | null; jeopardyThreshold: number | null; jeopardyThresholdUnit: string | null }

/** The most specific jeopardy rule for a step: same step type, then same flow / integration when the rule names one. */
export function matchJeopardyRule<R extends JeopardyRuleLike>(step: { stepType: string | null; flowDefinitionName: string | null; integrationDefinitionId: string | null }, rules: R[]): R | null {
  const candidates = rules.filter(r => r.stepType === step.stepType
    && (!r.flowDefinition || r.flowDefinition === step.flowDefinitionName)
    && (!r.integrationDefinitionId || r.integrationDefinitionId === step.integrationDefinitionId));
  return candidates.sort((a, b) => Number(!!b.flowDefinition || !!b.integrationDefinitionId) - Number(!!a.flowDefinition || !!a.integrationDefinitionId))[0] ?? null;
}

export type AppJeopardy = "on-track" | "at-risk" | "overdue" | "unknown";

/**
 * The APP's estimate (always labelled as such — Salesforce's own verdict is FulfillmentStep.JeopardyStatus): a running step is
 * at-risk past its estimated duration and overdue past duration + jeopardy threshold.
 */
export function appJeopardy(step: { state: string | null; actualStartDate: string | null; plannedCompletionDate: string | null }, rule: JeopardyRuleLike | null, now: number): AppJeopardy {
  if (stepPhase(step.state) !== "active" && stepPhase(step.state) !== "blocked") return "on-track";
  if (step.plannedCompletionDate) { const due = Date.parse(step.plannedCompletionDate); if (!Number.isNaN(due) && now > due) return "overdue"; }
  const start = step.actualStartDate ? Date.parse(step.actualStartDate) : NaN;
  const est = rule ? durationMs(rule.estimatedDuration, rule.estimatedDurationUnit) : null;
  if (Number.isNaN(start) || est === null) return step.plannedCompletionDate ? "on-track" : "unknown";
  const threshold = durationMs(rule!.jeopardyThreshold, rule!.jeopardyThresholdUnit) ?? 0;
  if (now > start + est + threshold) return "overdue";
  if (now > start + est) return "at-risk";
  return "on-track";
}

/* ───────────────────────── Fallout ───────────────────────── */

export interface FalloutRuleLike { stepType: string | null; errorCode: string | null; integrationDefinitionId: string | null; flowDefinitionName: string | null; retryPolicy: string | null; retriesAllowed: number | null; retryIntervals: string | null }

/** Error codes mentioned in a step's execution message (HTTP-style codes and SF-/DRO- style codes). */
export function errorCodesIn(message: string | null | undefined): string[] {
  if (!message) return [];
  const codes = new Set<string>();
  for (const m of message.matchAll(/\b([1-5]\d{2})\b/g)) codes.add(m[1]);
  for (const m of message.matchAll(/\b([A-Z][A-Z0-9]*[-_][A-Z0-9_-]+)\b/g)) codes.add(m[1]);
  return [...codes];
}

/**
 * The fallout rule that most likely governs a failed step: same step type, error code found in the execution message (a rule without
 * an error code matches any error), and the same integration / flow when the rule names one. Labelled "likely" in the UI — Salesforce
 * doesn't record which rule it applied.
 */
export function matchFalloutRule<R extends FalloutRuleLike>(step: { stepType: string | null; executionMessage: string | null; integrationDefinitionId: string | null; flowDefinitionName: string | null; retryAttempts?: number | null }, rules: R[]): R | null {
  // Salesforce's final message ("This step has tried and failed [2] times…") drops the error code; the bracketed number is a retry
  // count, not a code. Then a coded rule fits when its retry count equals the retries the step actually made (p14 2026-11-23).
  const codes = /tried and failed \[\d+\] times/i.test(step.executionMessage ?? "") ? [] : errorCodesIn(step.executionMessage);
  const retried = step.retryAttempts ?? null;
  const fits = rules.filter(r => r.stepType === step.stepType
    && (!r.errorCode || codes.includes(r.errorCode) || (!codes.length && retried !== null && retried > 0 && r.retriesAllowed === retried))
    && (!r.integrationDefinitionId || r.integrationDefinitionId === step.integrationDefinitionId)
    && (!r.flowDefinitionName || r.flowDefinitionName === step.flowDefinitionName));
  const score = (r: R) => (r.errorCode ? 2 : 0) + (r.integrationDefinitionId || r.flowDefinitionName ? 1 : 0);
  return fits.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/**
 * FALLOUT ROUTING. Salesforce retries per the fallout rule and then marks the step FatallyFailed, but (verified p13 2026-11-20 and p14
 * 2026-11-23, API 68) never assigns it to the rule's fallout queue — FalloutQueueId stays empty and the step keeps its user owner. The
 * app closes that gap: a FatallyFailed step without a queue, whose matching rule names a queue, is assigned to it (FalloutQueueId +
 * OwnerId — both writable; the queue supports FulfillmentStep).
 */
export interface FalloutRouteCandidate { stepId: string; stepName: string | null; state: string | null; stepType: string | null; executionMessage: string | null; integrationDefinitionId: string | null; flowDefinitionName: string | null; retryAttempts: number | null; falloutQueueId: string | null }
export type FalloutRouteDecision = { stepId: string; stepName: string | null; route: true; queueId: string; queueName: string | null; ruleId: string; ruleName: string | null } | { stepId: string; stepName: string | null; route: false; reason: string };
export function falloutRouting<R extends FalloutRuleLike & { id: string; name: string | null; queue: { id: string; name: string | null } | null }>(steps: FalloutRouteCandidate[], rules: R[]): FalloutRouteDecision[] {
  return steps.map(st => {
    const base = { stepId: st.stepId, stepName: st.stepName };
    if (st.state !== "FatallyFailed") return { ...base, route: false as const, reason: `Only Fatally Failed steps go to a fallout queue (this one is ${st.state ?? "unknown"}).` };
    if (st.falloutQueueId) return { ...base, route: false as const, reason: "Already in a fallout queue." };
    const rule = matchFalloutRule(st, rules);
    if (!rule) return { ...base, route: false as const, reason: "No fallout rule matches this step's type / error / retries." };
    if (!rule.queue) return { ...base, route: false as const, reason: `Fallout rule ${rule.name ?? rule.id} has no fallout queue.` };
    return { ...base, route: true as const, queueId: rule.queue.id, queueName: rule.queue.name, ruleId: rule.id, ruleName: rule.name };
  });
}

/** Plain-language retry policy, e.g. "Staggered: 3 retries after 3, 5, 7 (interval units as configured in Salesforce)". */
export function describeRetryPolicy(r: Pick<FalloutRuleLike, "retryPolicy" | "retriesAllowed" | "retryIntervals">): string {
  const intervals = (r.retryIntervals ?? "").split(",").map(x => x.trim()).filter(Boolean);
  switch (r.retryPolicy) {
    case "Immediate": return `Immediate: up to ${r.retriesAllowed ?? "?"} retr${r.retriesAllowed === 1 ? "y" : "ies"} right away`;
    case "Monotonous": return `Monotonous: up to ${r.retriesAllowed ?? "?"} retries every ${intervals[0] ?? "?"}`;
    case "Staggered": return `Staggered: ${intervals.length} retr${intervals.length === 1 ? "y" : "ies"} after ${intervals.join(", ") || "?"}`;
    default: return r.retryPolicy ? r.retryPolicy : "No retry policy";
  }
}

/** App-side checks on a fallout rule's retry configuration (Salesforce's own validation runs on save). */
/** Staggered fails at run time in Salesforce (p14, API 68, 2026-11-23) — see the note in falloutRuleProblems. A warning, not a block. */
export const STAGGERED_RUNTIME_WARNING = "Salesforce currently fails Staggered retries at run time (SF_DRO_STEP_API_00024 \"retryIntervals is null\" — the step is never retried). Use Immediate instead (retry a number of times right away).";
/**
 * Monotonous fails at run time in Salesforce too (p14, API 68, 2026-11-24): SF_DRO_STEP_API_00024 "Cannot parse null string", never
 * retried — proven on brand-new rules (3 retries / interval 1 exactly as Trailhead; 1 retry / interval 1) with a mock returning a clean
 * 408 (LogisticsPlaceOrderService, orders 00000158 / 00000159). The SAME rule switched to Immediate retried 3 times and fell out to its
 * queue (order 00000160). The rule object has no other interval field to set — a Salesforce defect (support case). Warned, never blocked.
 */
export const MONOTONOUS_RUNTIME_WARNING = "Salesforce currently fails Monotonous retries at run time (SF_DRO_STEP_API_00024 \"Cannot parse null string\" — the step is never retried, even with a clean error code and a valid interval). Use Immediate instead until Salesforce fixes it.";
export function falloutRuleWarnings(r: Pick<FalloutRuleLike, "retryPolicy">): string[] {
  return r.retryPolicy === "Staggered" ? [STAGGERED_RUNTIME_WARNING] : r.retryPolicy === "Monotonous" ? [MONOTONOUS_RUNTIME_WARNING] : [];
}

export function falloutRuleProblems(r: Pick<FalloutRuleLike, "retryPolicy" | "retriesAllowed" | "retryIntervals">): string[] {
  const out: string[] = [];
  const intervals = (r.retryIntervals ?? "").split(",").map(x => x.trim()).filter(Boolean);
  if (intervals.some(x => !/^\d+$/.test(x))) out.push("Retry intervals must be whole numbers separated by commas (e.g. 3,5,7).");
  if (r.retryPolicy === "Staggered" && !intervals.length) out.push("A Staggered policy needs retry intervals (e.g. 3,5,7) — one retry per interval.");
  if ((r.retryPolicy === "Immediate" || r.retryPolicy === "Monotonous") && !(typeof r.retriesAllowed === "number" && r.retriesAllowed > 0)) out.push(`A ${r.retryPolicy} policy needs Retries Allowed (1 or more).`);
  if (r.retryPolicy === "Monotonous" && intervals.length !== 1) out.push("A Monotonous policy needs exactly one retry interval.");
  // Live p14 (API 68, 2026-11-23): a matching Staggered rule (intervals set, Retries Allowed blank — Salesforce rejects any other
  // shape) fails at run time with SF_DRO_STEP_API_00024 "retryIntervals is null" and the step is never retried. Monotonous fails
  // too (2026-11-24, see MONOTONOUS_RUNTIME_WARNING); Immediate retries as configured.
  return out;
}

/* ───────────────────────── Design readiness ───────────────────────── */

export interface DesignGroup { id: string; name: string }
export interface DesignStep { id: string; name: string; groupId: string | null; stepType: string | null; scope: string | null; flowDefinitionName: string | null; integrationDefinitionId: string | null; assignedToId: string | null }
export interface DesignDependency { id: string; name: string; stepId: string | null; dependsOnId: string | null; scope: string | null }
export interface DesignScenario { id: string; name: string; groupId: string | null; productId: string | null; classificationId: string | null; action: string | null }
export interface DesignCheck { id: string; severity: "error" | "warning" | "info"; message: string; recordIds: string[] }

/**
 * The APP's completeness checks on the orchestration design (clearly labelled as the app's — Salesforce validates on save and when
 * composing a plan). Groups / steps / dependencies / scenarios as read from the org.
 */
export function designChecks(d: { groups: DesignGroup[]; steps: DesignStep[]; dependencies: DesignDependency[]; scenarios: DesignScenario[]; jeopardyStepTypes: string[]; falloutStepTypes: string[]; groupId?: string | null;
  /** Flow API name → status in the org (FlowDefinitionView). Names absent from the map aren't checked. */
  flows?: Record<string, "active" | "inactive" | "missing" | "packaged"> }): DesignCheck[] {
  const out: DesignCheck[] = [];
  const groups = d.groupId ? d.groups.filter(g => g.id === d.groupId) : d.groups;
  const inScope = new Set(groups.map(g => g.id));
  const steps = d.steps.filter(s => s.groupId && inScope.has(s.groupId));
  const stepIds = new Set(steps.map(s => s.id));
  const nameOf = new Map(d.steps.map(s => [s.id, s.name]));
  for (const g of groups) {
    if (!steps.some(s => s.groupId === g.id)) out.push({ id: `empty:${g.id}`, severity: "error", message: `Group "${g.name}" has no step definitions — a plan built from it would do nothing.`, recordIds: [g.id] });
    if (!d.scenarios.some(sc => sc.groupId === g.id)) out.push({ id: `unused:${g.id}`, severity: "warning", message: `Group "${g.name}" isn't used by any fulfillment scenario, so no order will ever run it.`, recordIds: [g.id] });
  }
  for (const s of steps) {
    if (s.stepType === "Callout" && !s.integrationDefinitionId) out.push({ id: `callout:${s.id}`, severity: "error", message: `Callout step "${s.name}" has no integration provider definition.`, recordIds: [s.id] });
    if (s.stepType === "AutoTask" && !s.flowDefinitionName) out.push({ id: `flow:${s.id}`, severity: "error", message: `Auto Task step "${s.name}" has no flow.`, recordIds: [s.id] });
    const flow = s.flowDefinitionName ? d.flows?.[s.flowDefinitionName] : undefined;
    // An Auto Task RUNS its flow (missing = the step fails); on other step types the flow name is only referenced, so it's a warning.
    const runs = s.stepType === "AutoTask";
    if (flow === "missing") out.push({ id: `noflow:${s.id}`, severity: runs ? "error" : "warning", message: runs ? `Step "${s.name}" runs flow "${s.flowDefinitionName}", which doesn't exist in this org — the step will fail.` : `Step "${s.name}" references flow "${s.flowDefinitionName}", which doesn't exist in this org.`, recordIds: [s.id] });
    if (flow === "packaged") out.push({ id: `pkgflow:${s.id}`, severity: runs ? "error" : "warning", message: `Step "${s.name}" ${runs ? "runs" : "references"} flow "${s.flowDefinitionName}", which only exists as a managed-package / template flow — DRO can’t run it (the step fails with "couldn’t find an active version"). Use one of your own active autolaunched flows.`, recordIds: [s.id] });
    if (flow === "inactive") out.push({ id: `inflow:${s.id}`, severity: runs ? "error" : "warning", message: `Step "${s.name}" ${runs ? "runs" : "references"} flow "${s.flowDefinitionName}", which has no active version.`, recordIds: [s.id] });
    if (s.stepType === "ManualTask" && !s.assignedToId) out.push({ id: `assign:${s.id}`, severity: "warning", message: `Manual Task step "${s.name}" isn't assigned to a queue or user (task assignment rules must route it).`, recordIds: [s.id] });
  }
  const deps = d.dependencies.filter(x => (x.stepId && stepIds.has(x.stepId)) || (x.dependsOnId && stepIds.has(x.dependsOnId)));
  for (const x of deps) {
    if (!x.dependsOnId) out.push({ id: `nodep:${x.id}`, severity: "error", message: `Dependency "${x.name}" doesn't say which step it waits for.`, recordIds: [x.id] });
    if (x.stepId && x.stepId === x.dependsOnId) out.push({ id: `self:${x.id}`, severity: "error", message: `Dependency "${x.name}" makes "${nameOf.get(x.stepId) ?? x.stepId}" wait for itself.`, recordIds: [x.id] });
  }
  const graph = dependencyGraph(steps.map(s => s.id), deps.filter(x => x.stepId && x.dependsOnId && x.stepId !== x.dependsOnId).map(x => ({ from: x.dependsOnId!, to: x.stepId! })));
  if (graph.cycle.length) out.push({ id: "cycle", severity: "error", message: `Dependency loop: ${graph.cycle.map(id => `"${nameOf.get(id) ?? id}"`).join(", ")} wait for each other and can never start.`, recordIds: graph.cycle });
  for (const e of graph.external) out.push({ id: `ext:${e.from}>${e.to}`, severity: "info", message: `"${nameOf.get(e.to) ?? e.to}" waits for "${nameOf.get(e.from) ?? e.from}" in another group — it only resolves when both groups are in the same plan (or the dependency scope is CrossPlan).`, recordIds: [e.from, e.to] });
  for (const sc of d.scenarios.filter(x => !d.groupId || x.groupId === d.groupId)) {
    if (!sc.groupId) out.push({ id: `scgroup:${sc.id}`, severity: "error", message: `Scenario "${sc.name}" has no step definition group.`, recordIds: [sc.id] });
    if (!sc.productId && !sc.classificationId) out.push({ id: `scprod:${sc.id}`, severity: "warning", message: `Scenario "${sc.name}" names no product or product classification.`, recordIds: [sc.id] });
    if (!sc.action) out.push({ id: `scaction:${sc.id}`, severity: "warning", message: `Scenario "${sc.name}" has no order action (Add, Amend, Renew, No Change, Cancel).`, recordIds: [sc.id] });
  }
  const types = [...new Set(steps.map(s => s.stepType).filter((x): x is string => !!x && x !== "Milestone"))];
  const noJeopardy = types.filter(t => !d.jeopardyStepTypes.includes(t));
  if (noJeopardy.length) out.push({ id: "jeopardy", severity: "info", message: `No jeopardy rule for ${noJeopardy.join(", ")} steps — they're never flagged as late.`, recordIds: [] });
  const noFallout = types.filter(t => (t === "Callout" || t === "AutoTask") && !d.falloutStepTypes.includes(t));
  if (noFallout.length) out.push({ id: "fallout", severity: "info", message: `No fallout rule for ${noFallout.join(", ")} steps — failures aren't retried automatically or routed to a queue.`, recordIds: [] });
  return out;
}

/** Salesforce's FulfillmentStep.JeopardyStatus: "On Time" (verified p13 2026-11-19) / "On Track" are healthy; anything else (e.g. "Overdue") is flagged. */
export const jeopardyFlagged = (status: string | null | undefined): boolean => !!status && !/^(on ?time|on ?track|none|green|normal|ok)$/i.test(status.trim());
