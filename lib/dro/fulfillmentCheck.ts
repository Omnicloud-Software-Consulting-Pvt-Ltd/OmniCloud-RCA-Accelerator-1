/**
 * DRO FULFILLMENT READINESS + VERIFICATION — pure logic (no server imports), shared by the server, the UI and the tests.
 *
 * Why it exists (p13, 2026-11-20): Salesforce's orchestrateSalesTransaction does NOT decompose. On an order whose product has
 * decomposition rules it skips decomposition (DecompositionStatus NotSubmitted), finds no scenario on the commercial product, composes
 * a plan with ZERO steps and still marks the request "Fulfilled" (orders 00000162 / 00000166). So the app:
 *   1. checks BEFORE submitting that every order line will produce fulfillment work (rule → technical products → scenario → steps),
 *   2. runs decomposeSalesTransaction first when any line decomposes, then orchestrateSalesTransaction,
 *   3. checks AFTER that the expected fulfillment lines and plan steps really exist — never trusting submitStatus alone.
 */

export interface ReadinessLine {
  orderItemId: string; productId: string; productName: string | null; classificationId: string | null; action: string | null;
  /** OrderItem.ServiceDate (the order product's Start Date) and whether the product becomes an asset. Undefined = not read. */
  startDate?: string | null; assetizable?: boolean | null;
}
export interface ReadinessRule { id: string; name: string | null; sourceProductId: string | null; sourceClassificationId: string | null; destinationProductId: string | null; destinationName: string | null; destinationRecordType: string | null; destinationActive: boolean | null; conditional: boolean; destinationScope?: string | null; /** Enrichment rules on this decomposition rule that Salesforce can't run (e.g. Field type without context tags). */ enrichmentProblems?: string[] }
export interface ReadinessScenario { id: string; name: string | null; productId: string | null; classificationId: string | null; actions: string[]; groupId: string | null; groupName: string | null; stepCount: number; conditional: boolean }
export interface ReadinessProduct { id: string; name: string | null; classificationId: string | null }

export interface Finding { severity: "error" | "warning"; message: string }
export interface LineReadiness {
  orderItemId: string; productId: string; productName: string | null; action: string | null;
  /** "decompose" = has decomposition rules; "direct" = the commercial line itself is orchestrated. */
  path: "decompose" | "direct";
  rules: { id: string; name: string | null; destinationProductId: string | null; destinationName: string | null }[];
  /** What each fulfillment product (or the line itself on the direct path) will be orchestrated with. */
  targets: { productId: string; productName: string | null; scenarios: { id: string; name: string | null; groupName: string | null; stepCount: number }[] }[];
  findings: Finding[];
}
export interface Readiness {
  ready: boolean;
  lines: LineReadiness[];
  /** Fulfillment order lines decomposition should create: one per (line, destination) on the decompose path. */
  expectedFulfillmentLines: { orderItemId: string; productId: string; productName: string | null }[];
  /** Plan steps are expected when at least one target has a scenario whose group has steps. */
  expectsSteps: boolean;
  decomposes: boolean;
  errors: number;
  warnings: number;
}

/** Order actions with no fulfillment work of their own. */
const PASSIVE_ACTIONS = /^(no ?change)$/i;
const splitActions = (v: string | null | undefined) => (v ?? "").split(";").map(x => x.trim()).filter(Boolean);
export const scenarioActions = splitActions;

function scenariosFor(product: ReadinessProduct, action: string | null, scenarios: ReadinessScenario[]): ReadinessScenario[] {
  return scenarios.filter(sc =>
    (sc.productId ? sc.productId === product.id : !!sc.classificationId && sc.classificationId === product.classificationId)
    && (!action || sc.actions.length === 0 || sc.actions.some(a => a.toLowerCase() === action.toLowerCase())));
}

/** Every order line → what DRO will do with it, and why it would produce nothing. */
export function evaluateReadiness(input: { lines: ReadinessLine[]; rules: ReadinessRule[]; scenarios: ReadinessScenario[]; products: ReadinessProduct[] }): Readiness {
  const productById = new Map(input.products.map(p => [p.id, p]));
  const lines: LineReadiness[] = [];
  const expected: Readiness["expectedFulfillmentLines"] = [];
  let expectsSteps = false;

  for (const line of input.lines) {
    const findings: Finding[] = [];
    const label = `"${line.productName ?? line.productId}"`;
    const rules = input.rules.filter(r => (r.sourceProductId ? r.sourceProductId === line.productId : !!r.sourceClassificationId && r.sourceClassificationId === line.classificationId));
    const passive = !!line.action && PASSIVE_ACTIONS.test(line.action);
    const targets: LineReadiness["targets"] = [];

    if (rules.length) {
      for (const r of rules) {
        const dest = r.destinationProductId ? productById.get(r.destinationProductId) ?? { id: r.destinationProductId, name: r.destinationName, classificationId: null } : null;
        if (!dest) { findings.push({ severity: "error", message: `Decomposition rule "${r.name ?? r.id}" has no destination product.` }); continue; }
        if (r.destinationRecordType && r.destinationRecordType !== "Technical") findings.push({ severity: "error", message: `Rule "${r.name ?? r.id}" decomposes into "${dest.name ?? dest.id}", a ${r.destinationRecordType} product — Salesforce only decomposes into Technical products, so this rule produces nothing.` });
        if (r.destinationActive === false) findings.push({ severity: "error", message: `Fulfillment product "${dest.name ?? dest.id}" is inactive.` });
        for (const p of r.enrichmentProblems ?? []) findings.push({ severity: "error", message: `Rule "${r.name ?? r.id}": ${p}` });
        if (r.conditional) findings.push({ severity: "warning", message: `Rule "${r.name ?? r.id}" has a condition / execute-on rule — it only applies when that condition holds.` });
        const sc = scenariosFor(dest, line.action, input.scenarios);
        targets.push({ productId: dest.id, productName: dest.name, scenarios: sc.map(x => ({ id: x.id, name: x.name, groupName: x.groupName, stepCount: x.stepCount })) });
        // Order / Account / Bundle / Custom scope aggregates every source line into ONE fulfillment line per product (many-to-one).
        const aggregated = !!r.destinationScope && r.destinationScope !== "OrderLineItem";
        if (!r.conditional && !(aggregated && expected.some(e => e.productId === dest.id))) expected.push({ orderItemId: line.orderItemId, productId: dest.id, productName: dest.name });
      }
    } else {
      const product = productById.get(line.productId) ?? { id: line.productId, name: line.productName, classificationId: line.classificationId };
      const sc = scenariosFor(product, line.action, input.scenarios);
      targets.push({ productId: product.id, productName: product.name, scenarios: sc.map(x => ({ id: x.id, name: x.name, groupName: x.groupName, stepCount: x.stepCount })) });
    }

    // Assetization creates the asset from the order product's own Start Date — the Order's date is not used. Live p14 2026-11-20:
    // order 00000136 (Start Date set) → asset; order 00000137 (no Start Date) → plan Completed but AssetizationStatus Failed, no asset.
    if (!passive && line.assetizable && line.startDate === null) {
      findings.push({ severity: "error", message: `${label} has no Start Date on the order product — DRO would run the plan but assetization fails, so no asset is created. Set the order product's Start Date before activating the order (an activated order can't be changed — create a new one).` });
    }

    if (!passive) {
      for (const tg of targets) {
        const name = `"${tg.productName ?? tg.productId}"`;
        if (!tg.scenarios.length) {
          findings.push({ severity: "error", message: rules.length
            ? `No fulfillment scenario for fulfillment product ${name} with action ${line.action ?? "(none)"} — it would be decomposed but never orchestrated.`
            : `${label} has no decomposition rule and no fulfillment scenario for action ${line.action ?? "(none)"} — DRO would compose no steps for this line.` });
        } else if (tg.scenarios.every(x => x.stepCount === 0)) {
          findings.push({ severity: "error", message: `The scenario for ${name} runs a step definition group with no steps.` });
        } else expectsSteps = true;
      }
      if (rules.length && input.scenarios.some(x => x.productId === line.productId)) {
        findings.push({ severity: "warning", message: `${label} has decomposition rules AND its own scenario — both may add steps to the plan.` });
      }
    }

    lines.push({
      orderItemId: line.orderItemId, productId: line.productId, productName: line.productName, action: line.action,
      path: rules.length ? "decompose" : "direct",
      rules: rules.map(r => ({ id: r.id, name: r.name, destinationProductId: r.destinationProductId, destinationName: r.destinationName })),
      targets, findings,
    });
  }

  if (!input.lines.length) {
    return { ready: false, lines, expectedFulfillmentLines: [], expectsSteps: false, decomposes: false, errors: 1, warnings: 0 };
  }
  const errors = lines.reduce((n, l) => n + l.findings.filter(f => f.severity === "error").length, 0);
  const warnings = lines.reduce((n, l) => n + l.findings.filter(f => f.severity === "warning").length, 0);
  return { ready: errors === 0, lines, expectedFulfillmentLines: expected, expectsSteps, decomposes: lines.some(l => l.path === "decompose"), errors, warnings };
}

/* ───────────────────────── Verification after submit ───────────────────────── */

export interface ActualFulfillment {
  request: { id: string; name: string | null; status: string | null; decompositionStatus: string | null; planCompositionStatus: string | null; planId: string | null } | null;
  fulfillmentLines: { id: string; productId: string | null; productName: string | null; fulfillmentOrderId: string | null; fulfillmentOrderNumber: string | null; action?: string | null }[];
  stepCount: number | null;
}
export interface Verification {
  outcome: "complete" | "incomplete" | "failed";
  checks: { id: string; ok: boolean; label: string; detail: string }[];
  missing: string[];
}

/** Compare what readiness expected with what Salesforce actually created. `orchestrated` = the orchestrate call was made. */
export function verifyFulfillment(expected: Readiness, actual: ActualFulfillment, orchestrated: boolean): Verification {
  const checks: Verification["checks"] = [];
  const missing: string[] = [];
  const req = actual.request;
  checks.push({ id: "request", ok: !!req, label: "Fulfillment request", detail: req ? `${req.name ?? req.id} — ${req.status ?? "?"}` : "No fulfillment request was found for the order." });
  if (!req) return { outcome: "failed", checks, missing: ["fulfillment request"] };

  if (expected.decomposes) {
    const decOk = req.decompositionStatus === "Completed";
    checks.push({ id: "decomposition", ok: decOk, label: "Decomposition", detail: `Salesforce DecompositionStatus: ${req.decompositionStatus ?? "(empty)"}` });
    if (!decOk) missing.push("decomposition");
    // Count per product: each expected (line, product) pair needs its own fulfillment line.
    const have = new Map<string, number>();
    for (const l of actual.fulfillmentLines) if (l.productId) have.set(l.productId, (have.get(l.productId) ?? 0) + 1);
    for (const e of expected.expectedFulfillmentLines) {
      const n = have.get(e.productId) ?? 0;
      if (n > 0) have.set(e.productId, n - 1);
      else missing.push(`fulfillment line for ${e.productName ?? e.productId}`);
    }
    const okLines = expected.expectedFulfillmentLines.length - missing.filter(m => m.startsWith("fulfillment line")).length;
    checks.push({ id: "lines", ok: okLines === expected.expectedFulfillmentLines.length, label: "Fulfillment order lines", detail: `${okLines} of ${expected.expectedFulfillmentLines.length} expected (${actual.fulfillmentLines.length} found)` });
  }

  if (orchestrated) {
    const planOk = !!req.planId && req.planCompositionStatus === "Completed";
    checks.push({ id: "plan", ok: planOk, label: "Fulfillment plan", detail: req.planId ? `Plan composition: ${req.planCompositionStatus ?? "?"}` : "No plan Id on the request." });
    if (!planOk) missing.push("fulfillment plan");
    // A price / discount-only amendment decomposes into NOCHANGE fulfillment lines (quantity delta 0) — nothing physical to do, so an
    // empty plan is correct unless a scenario covers "No Change" (verified p14 order 00000141, 2026-11-23).
    const allNoChange = actual.fulfillmentLines.length > 0 && actual.fulfillmentLines.every(l => /^no ?change$/i.test(l.action ?? ""));
    if (expected.expectsSteps && allNoChange && (actual.stepCount ?? 0) === 0) {
      checks.push({ id: "steps", ok: true, label: "Plan steps", detail: "0 steps — every fulfillment line is No Change (e.g. a price or discount-only change), so there is no fulfillment work. Add a scenario with the No Change action if this change should still run steps." });
    } else if (expected.expectsSteps) {
      const stepsOk = (actual.stepCount ?? 0) > 0;
      checks.push({ id: "steps", ok: stepsOk, label: "Plan steps", detail: `${actual.stepCount ?? 0} step(s) in the plan` });
      if (!stepsOk) missing.push("plan steps");
    }
  }

  const failed = /^(Failed|Error|Rejected)$/i.test(req.status ?? "") || /^(Failed|Error)$/i.test(req.decompositionStatus ?? "");
  return { outcome: failed ? "failed" : missing.length ? "incomplete" : "complete", checks, missing };
}

/* ───────────────────────── Duplicate submission ───────────────────────── */

/** What to do with an order that already has a fulfillment request. */
export function resubmitDecision(req: { status: string | null; decompositionStatus: string | null; planCompositionStatus: string | null; planId: string | null } | null):
  { action: "submit" } | { action: "orchestrate-only"; reason: string } | { action: "refuse"; reason: string } {
  if (!req || /^(Rejected|Superseded)$/i.test(req.status ?? "")) return { action: "submit" };
  if (req.planId || /^(Completed|InProgress)$/i.test(req.planCompositionStatus ?? "")) return { action: "refuse", reason: `This order was already orchestrated (request status ${req.status ?? "?"}, plan composition ${req.planCompositionStatus ?? "?"}). Submitting again would be refused by Salesforce or duplicate fulfillment.` };
  if (req.decompositionStatus === "Completed") return { action: "orchestrate-only", reason: "The order is already decomposed — only orchestration runs." };
  return { action: "refuse", reason: `This order already has a fulfillment request in status ${req.status ?? "?"} (decomposition ${req.decompositionStatus ?? "?"}).` };
}

/* ───────────────────────── Rule hygiene ───────────────────────── */

export interface FalloutRuleRow { id: string; name: string | null; stepType: string | null; errorCode: string | null; integrationDefinitionId: string | null; flowDefinitionName: string | null; retryPolicy: string | null; retriesAllowed: number | null; retryIntervals: string | null; queueId: string | null; createdDate: string | null }
export interface JeopardyRuleRow { id: string; name: string | null; stepType: string | null; flowDefinition: string | null; integrationDefinitionId: string | null; estimatedDuration: number | null; estimatedDurationUnit: string | null; jeopardyThreshold: number | null; jeopardyThresholdUnit: string | null; createdDate: string | null }

/** Rules that match the same steps: identical ones (`duplicates` — every copy after the oldest) and conflicting ones (same match, different settings). */
export function ruleOverlaps<R extends { id: string; createdDate: string | null }>(rules: R[], matchKey: (r: R) => string, settingsKey: (r: R) => string):
  { duplicates: { keep: R; remove: R[] }[]; conflicts: R[][] } {
  const byMatch = new Map<string, R[]>();
  for (const r of rules) { const k = matchKey(r); byMatch.set(k, [...(byMatch.get(k) ?? []), r]); }
  const duplicates: { keep: R; remove: R[] }[] = [];
  const conflicts: R[][] = [];
  for (const group of byMatch.values()) {
    if (group.length < 2) continue;
    const bySettings = new Map<string, R[]>();
    for (const r of group) { const k = settingsKey(r); bySettings.set(k, [...(bySettings.get(k) ?? []), r]); }
    for (const same of bySettings.values()) {
      if (same.length < 2) continue;
      const sorted = [...same].sort((a, b) => (a.createdDate ?? "").localeCompare(b.createdDate ?? "") || a.id.localeCompare(b.id));
      duplicates.push({ keep: sorted[0], remove: sorted.slice(1) });
    }
    if (bySettings.size > 1) conflicts.push(group);
  }
  return { duplicates, conflicts };
}

const k = (...v: unknown[]) => v.map(x => (x === null || x === undefined ? "" : String(x))).join("|");
export const falloutMatchKey = (r: FalloutRuleRow) => k(r.stepType, r.errorCode, r.integrationDefinitionId, r.flowDefinitionName);
export const falloutSettingsKey = (r: FalloutRuleRow) => k(r.retryPolicy, r.retriesAllowed, (r.retryIntervals ?? "").replace(/\s/g, ""), r.queueId);
export const jeopardyMatchKey = (r: JeopardyRuleRow) => k(r.stepType, r.flowDefinition, r.integrationDefinitionId);
export const jeopardySettingsKey = (r: JeopardyRuleRow) => k(r.estimatedDuration, r.estimatedDurationUnit, r.jeopardyThreshold, r.jeopardyThresholdUnit);

/** A decision table is stale when its source rules changed after its last sync (Salesforce reads rules only from the table). */
export function tableStale(lastSync: string | null, sourceLastModified: string | null): boolean {
  if (!sourceLastModified) return false;
  if (!lastSync) return true;
  return Date.parse(sourceLastModified) > Date.parse(lastSync);
}
