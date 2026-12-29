import type { SalesforceClient } from "@/lib/salesforce/client";
import { hasObject, idList, n, s, selectFor } from "@/lib/usage/server/soql";
import { refreshLookupTables } from "@/lib/usage/server/decisionTables";
import {
  evaluateReadiness, falloutMatchKey, falloutSettingsKey, jeopardyMatchKey, jeopardySettingsKey, resubmitDecision, ruleOverlaps, scenarioActions, tableStale, verifyFulfillment,
  type ActualFulfillment, type FalloutRuleRow, type JeopardyRuleRow, type Readiness, type ReadinessProduct, type ReadinessRule, type ReadinessScenario, type Verification,
} from "@/lib/dro/fulfillmentCheck";
import type { DroSubmitOptions, DroSubmitResult } from "@/lib/dro/orchestration";
import type { DroOrderRow } from "@/lib/dro/types";
import { DroInputError } from "./route";
import { orderStatus, submitToOrchestration } from "./runtime";
import { appUsageApiFromClient, hasRlmAppUsage } from "@/lib/salesforce/appUsage";

/**
 * DRO verified submit for ORDERS. Reads (read-only) what every order line will do in DRO, submits with the action sequence that
 * actually decomposes (decomposeSalesTransaction, then orchestrateSalesTransaction — the latter alone never decomposes: p13 orders
 * 00000162 / 00000166), and reads back the fulfillment request, fulfillment order lines, plan and step count before reporting.
 */

type Row = Record<string, unknown>;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/* ───────────────────────── Readiness ───────────────────────── */

export async function readinessForOrder(client: SalesforceClient, orderId: string): Promise<{ readiness: Readiness; request: ActualFulfillment["request"]; resubmit: ReturnType<typeof resubmitDecision> }> {
  if (!orderId.startsWith("801")) throw new DroInputError("The readiness check works on orders (801…).");
  const oi = await selectFor(client, "OrderItem", ["Product2Id", "ServiceDate"], { Product2Id: ["Name"], OrderActionId: ["Type"] });
  const lineRows = await client.queryAll<Row>(`SELECT ${oi.select} FROM OrderItem WHERE OrderId = ${idList([orderId])} LIMIT 500`);
  const productIds = [...new Set(lineRows.map(r => s(r, "Product2Id")).filter((x): x is string => !!x))];

  const pq = await selectFor(client, "Product2", ["Name", "IsActive", "BasedOnId", "DecompositionScope", "IsAssetizable"], { RecordTypeId: ["DeveloperName"] });
  const readProducts = async (ids: string[]) => ids.length ? client.queryAll<Row>(`SELECT ${pq.select} FROM Product2 WHERE Id IN (${idList(ids)})`) : [];
  const toProduct = (r: Row): ReadinessProduct => ({ id: s(r, "Id")!, name: s(r, "Name"), classificationId: pq.has("BasedOnId") ? s(r, "BasedOnId") : null });
  const commercial = await readProducts(productIds);
  const classIds = [...new Set(commercial.map(r => (pq.has("BasedOnId") ? s(r, "BasedOnId") : null)).filter((x): x is string => !!x))];

  let ruleRows: Row[] = [];
  let rq: Awaited<ReturnType<typeof selectFor>> | null = null;
  if (await hasObject(client, "ProductFulfillmentDecompRule")) {
    rq = await selectFor(client, "ProductFulfillmentDecompRule", ["Name", "SourceProductId", "SourceProductClassificationId", "DestinationProductId", "ExecuteOnRuleId", "ConditionData"], { DestinationProductId: ["Name"] });
    const where = [productIds.length ? `SourceProductId IN (${idList(productIds)})` : null, classIds.length && rq.has("SourceProductClassificationId") ? `SourceProductClassificationId IN (${idList(classIds)})` : null].filter(Boolean).join(" OR ");
    if (where) ruleRows = await client.queryAll<Row>(`SELECT ${rq.select} FROM ProductFulfillmentDecompRule WHERE ${where} LIMIT 2000`);
  }
  // Enrichment rules Salesforce can't execute fail the WHOLE decomposition (DRO_INTERNAL_ERROR) — catch them before submitting.
  const enrichProblems = new Map<string, string[]>();
  if (ruleRows.length && await hasObject(client, "ProductDecompEnrichmentRule")) {
    const eq = await selectFor(client, "ProductDecompEnrichmentRule", ["Name", "DecompositionRuleId", "SourceType", "DestinationType", "SourceContextTag", "DestinationContextTag", "SourceApiName", "DestinationApiName"]);
    if (eq.has("SourceContextTag")) {
      for (const e of await client.queryAll<Row>(`SELECT ${eq.select} FROM ProductDecompEnrichmentRule WHERE DecompositionRuleId IN (${idList(ruleRows.map(r => s(r, "Id")!))}) LIMIT 2000`)) {
        const missing = [s(e, "SourceType") === "Field" && !s(e, "SourceContextTag") ? "source" : null, s(e, "DestinationType") === "Field" && !s(e, "DestinationContextTag") ? "destination" : null].filter(Boolean);
        if (!missing.length) continue;
        const k = s(e, "DecompositionRuleId")!;
        enrichProblems.set(k, [...(enrichProblems.get(k) ?? []), `enrichment ${s(e, "Name") ?? s(e, "Id")} (${s(e, "SourceApiName") ?? "?"} → ${s(e, "DestinationApiName") ?? "?"}) is a Field mapping with no ${missing.join(" / ")} context tag — Salesforce fails the whole decomposition (DRO_INTERNAL_ERROR). Add the context tag(s) on Decomposition Enrichment Rules.`]);
      }
    }
  }
  const destIds = [...new Set(ruleRows.map(r => s(r, "DestinationProductId")).filter((x): x is string => !!x))];
  const destinations = await readProducts(destIds.filter(id => !productIds.includes(id)));
  const allProducts = [...commercial, ...destinations];
  const productRow = new Map(allProducts.map(r => [s(r, "Id")!, r]));
  const rtRel = pq.rel("RecordTypeId");

  const rules: ReadinessRule[] = ruleRows.map(r => {
    const dest = productRow.get(s(r, "DestinationProductId") ?? "");
    return {
      id: s(r, "Id")!, name: s(r, "Name"), sourceProductId: s(r, "SourceProductId"), sourceClassificationId: rq!.has("SourceProductClassificationId") ? s(r, "SourceProductClassificationId") : null,
      destinationProductId: s(r, "DestinationProductId"), destinationName: dest ? s(dest, "Name") : null,
      destinationRecordType: dest && rtRel ? ((dest[rtRel] as Row | null)?.DeveloperName as string | undefined) ?? null : null,
      destinationActive: dest ? (dest.IsActive as boolean | undefined) ?? null : null,
      destinationScope: dest && pq.has("DecompositionScope") ? s(dest, "DecompositionScope") : null,
      conditional: !!s(r, "ExecuteOnRuleId") || !!s(r, "ConditionData"),
      enrichmentProblems: enrichProblems.get(s(r, "Id")!) ?? [],
    };
  });

  const targetIds = [...new Set([...productIds, ...destIds])];
  const targetClassIds = [...new Set(allProducts.map(r => (pq.has("BasedOnId") ? s(r, "BasedOnId") : null)).filter((x): x is string => !!x))];
  let scenarios: ReadinessScenario[] = [];
  if (await hasObject(client, "ProductFulfillmentScenario")) {
    const sq = await selectFor(client, "ProductFulfillmentScenario", ["Name", "ProductId", "ProductClassificationId", "Action", "FulfillmentStepDefnGroupId", "ScenarioRuleId", "ConditionData"], { FulfillmentStepDefnGroupId: ["Name"] });
    const where = [targetIds.length ? `ProductId IN (${idList(targetIds)})` : null, targetClassIds.length && sq.has("ProductClassificationId") ? `ProductClassificationId IN (${idList(targetClassIds)})` : null].filter(Boolean).join(" OR ");
    const rows = where ? await client.queryAll<Row>(`SELECT ${sq.select} FROM ProductFulfillmentScenario WHERE ${where} LIMIT 2000`) : [];
    const groupIds = [...new Set(rows.map(r => s(r, "FulfillmentStepDefnGroupId")).filter((x): x is string => !!x))];
    const counts = new Map<string, number>();
    if (groupIds.length) {
      for (const a of (await client.query<Row>(`SELECT StepDefinitionGroupId g, COUNT(Id) c FROM FulfillmentStepDefinition WHERE StepDefinitionGroupId IN (${idList(groupIds)}) GROUP BY StepDefinitionGroupId`)).records) counts.set(s(a, "g")!, n(a, "c") ?? 0);
    }
    const gRel = sq.rel("FulfillmentStepDefnGroupId");
    scenarios = rows.map(r => ({
      id: s(r, "Id")!, name: s(r, "Name"), productId: s(r, "ProductId"), classificationId: sq.has("ProductClassificationId") ? s(r, "ProductClassificationId") : null,
      actions: scenarioActions(s(r, "Action")), groupId: s(r, "FulfillmentStepDefnGroupId"), groupName: gRel ? ((r[gRel] as Row | null)?.Name as string | undefined) ?? null : null,
      stepCount: counts.get(s(r, "FulfillmentStepDefnGroupId") ?? "") ?? 0, conditional: !!s(r, "ScenarioRuleId") || !!s(r, "ConditionData"),
    }));
  }

  const pRel = oi.rel("Product2Id");
  const aRel = oi.rel("OrderActionId");
  const readiness = evaluateReadiness({
    lines: lineRows.map(r => {
      const pid = s(r, "Product2Id") ?? "";
      const p = productRow.get(pid);
      return { orderItemId: s(r, "Id")!, productId: pid, productName: pRel ? ((r[pRel] as Row | null)?.Name as string | undefined) ?? null : null,
        classificationId: p && pq.has("BasedOnId") ? s(p, "BasedOnId") : null, action: aRel ? ((r[aRel] as Row | null)?.Type as string | undefined) ?? null : null,
        startDate: oi.has("ServiceDate") ? s(r, "ServiceDate") : undefined, assetizable: p && pq.has("IsAssetizable") ? (p.IsAssetizable as boolean | undefined) ?? null : null };
    }),
    rules, scenarios, products: allProducts.map(toProduct),
  });
  // Read-only: no Revenue Lifecycle usage assignment → Salesforce runs the plan but refuses the assets (p15 order 00000121,
  // RevenueTransactionErrorLog AssetizationFailed). Submitting through the app adds it first, so this is a warning, not a blocker.
  if (readiness.lines.length && (await hasRlmAppUsage(appUsageApiFromClient(client), orderId)) === false) {
    readiness.lines[0].findings.push({ severity: "warning", message: "The order has no Revenue Lifecycle Management usage assignment — without it Salesforce runs the plan but refuses to create the assets. Submitting from this page adds it first." });
    readiness.warnings++;
  }
  const request = await readRequest(client, orderId);
  return { readiness, request, resubmit: resubmitDecision(request) };
}

/* ───────────────────────── Read back ───────────────────────── */

async function readRequest(client: SalesforceClient, orderId: string): Promise<ActualFulfillment["request"]> {
  if (!(await hasObject(client, "SalesTransactionFulfillReq"))) return null;
  const q = await selectFor(client, "SalesTransactionFulfillReq", ["Name", "Status", "DecompositionStatus", "PlanCompositionStatus", "PlanId", "CreatedDate"]);
  const r = (await client.query<Row>(`SELECT ${q.select} FROM SalesTransactionFulfillReq WHERE ReferenceObjectId = ${idList([orderId])} ORDER BY CreatedDate DESC LIMIT 1`)).records[0];
  return r ? { id: s(r, "Id")!, name: s(r, "Name"), status: s(r, "Status"), decompositionStatus: s(r, "DecompositionStatus"), planCompositionStatus: s(r, "PlanCompositionStatus"), planId: s(r, "PlanId") } : null;
}

export async function readActual(client: SalesforceClient, orderId: string): Promise<ActualFulfillment> {
  const request = await readRequest(client, orderId);
  let fulfillmentLines: ActualFulfillment["fulfillmentLines"] = [];
  if (await hasObject(client, "FulfillmentOrderLineItem")) {
    const rows = await client.queryAll<Row>(`SELECT Id, Product2Id, Product2.Name, FulfillmentOrderId, FulfillmentOrder.FulfillmentOrderNumber, Action FROM FulfillmentOrderLineItem WHERE FulfillmentOrder.OrderId = ${idList([orderId])} LIMIT 2000`);
    fulfillmentLines = rows.map(r => ({ id: s(r, "Id")!, productId: s(r, "Product2Id"), productName: ((r.Product2 as Row | null)?.Name as string | undefined) ?? null,
      fulfillmentOrderId: s(r, "FulfillmentOrderId"), fulfillmentOrderNumber: ((r.FulfillmentOrder as Row | null)?.FulfillmentOrderNumber as string | undefined) ?? null, action: s(r, "Action") }));
  }
  let stepCount: number | null = null;
  if (request?.planId) stepCount = n((await client.query<Row>(`SELECT COUNT(Id) c FROM FulfillmentStep WHERE FulfillmentPlanId = ${idList([request.planId])}`)).records[0] ?? {}, "c") ?? 0;
  return { request, fulfillmentLines, stepCount };
}

/** Re-read the request until `done` says Salesforce has finished the phase (or the time runs out). */
async function waitFor(client: SalesforceClient, orderId: string, done: (r: ActualFulfillment["request"]) => boolean, timeoutMs: number, pollMs: number): Promise<ActualFulfillment["request"]> {
  const end = Date.now() + timeoutMs;
  let last = await readRequest(client, orderId);
  while (!done(last) && Date.now() < end) { await sleep(pollMs); last = await readRequest(client, orderId); }
  return last;
}

/* ───────────────────────── Verified submit ───────────────────────── */

type Stage = { id: "decompose" | "orchestrate"; result: (DroSubmitResult & { apiVersion: string; action: string }) | null; skipped: string | null; requestAfter: ActualFulfillment["request"] };
export interface VerifiedSubmit {
  mode: "verified"; readiness: Readiness; stages: Stage[]; actual: ActualFulfillment; verification: Verification; order: DroOrderRow | null;
  /** The last action's result — what older callers (announceSubmit) read. */
  result: DroSubmitResult & { apiVersion: string; action: string };
}

const FINISHED = /^(Completed|Failed|Error|Rejected)$/i;

export async function submitVerified(client: SalesforceClient, o: Omit<DroSubmitOptions, "mode">, timing = { timeoutMs: 90_000, pollMs: 3_000 }): Promise<VerifiedSubmit> {
  const orderId = o.salesTransactionId;
  const { readiness, request, resubmit } = await readinessForOrder(client, orderId);
  if (!readiness.ready) {
    const msgs = readiness.lines.flatMap(l => l.findings.filter(f => f.severity === "error").map(f => f.message));
    throw new DroInputError(`Not submitted — this order wouldn't fulfil completely: ${msgs.slice(0, 3).join(" ")}${msgs.length > 3 ? ` (+${msgs.length - 3} more)` : ""}${readiness.lines.length ? "" : "The order has no order products."}`);
  }
  if (resubmit.action === "refuse") throw new DroInputError(`Not submitted — ${resubmit.reason}`);

  const intake = o.intakeRequestType ?? "Synchronous";
  const stages: Stage[] = [];
  const needDecompose = readiness.decomposes && resubmit.action === "submit";

  if (needDecompose) {
    const d = await submitToOrchestration(client, { ...o, mode: "decompose", intakeRequestType: intake });
    const after = d.result.success ? await waitFor(client, orderId, r => FINISHED.test(r?.decompositionStatus ?? ""), timing.timeoutMs, timing.pollMs) : await readRequest(client, orderId);
    stages.push({ id: "decompose", result: d.result, skipped: null, requestAfter: after });
    const actual = await readActual(client, orderId);
    const v = verifyFulfillment(readiness, actual, false);
    if (!d.result.success || v.outcome !== "complete") {
      // Orchestrating now would compose an empty or partial plan — stop and report exactly what's missing.
      return { mode: "verified", readiness, stages, actual, verification: v, order: await orderStatus(client, orderId).catch(() => null), result: d.result };
    }
  } else {
    stages.push({ id: "decompose", result: null, skipped: readiness.decomposes ? (resubmit.action === "orchestrate-only" ? resubmit.reason : "Not needed.") : "No order line has decomposition rules — the order lines are orchestrated directly.", requestAfter: request });
  }

  const orch = await submitToOrchestration(client, { ...o, mode: "orchestrate", intakeRequestType: intake });
  const after = orch.result.success ? await waitFor(client, orderId, r => !!r?.planId && FINISHED.test(r?.planCompositionStatus ?? ""), timing.timeoutMs, timing.pollMs) : await readRequest(client, orderId);
  stages.push({ id: "orchestrate", result: orch.result, skipped: null, requestAfter: after });
  const actual = await readActual(client, orderId);
  const verification = verifyFulfillment(readiness, actual, true);
  if (!orch.result.success) verification.outcome = "failed";
  return { mode: "verified", readiness, stages, actual, verification, order: orch.order ?? (await orderStatus(client, orderId).catch(() => null)), result: orch.result };
}

/* ───────────────────────── Rule health (fallout / jeopardy) ───────────────────────── */

const RULE_TABLE_SOURCES = ["FulfillmentFalloutRule", "FulfillmentStepJeopardyRule"] as const;

export interface RuleHealth {
  tables: { id: string; apiName: string; label: string | null; sourceObject: string; lastSync: string | null; sourceLastModified: string | null; stale: boolean; refreshStatus: string | null }[];
  fallout: { duplicates: { keep: FalloutRuleRow; remove: FalloutRuleRow[] }[]; conflicts: FalloutRuleRow[][] };
  jeopardy: { duplicates: { keep: JeopardyRuleRow; remove: JeopardyRuleRow[] }[]; conflicts: JeopardyRuleRow[][] };
}

export async function ruleHealth(client: SalesforceClient): Promise<RuleHealth> {
  let fallout: FalloutRuleRow[] = [];
  if (await hasObject(client, "FulfillmentFalloutRule")) {
    const q = await selectFor(client, "FulfillmentFalloutRule", ["Name", "StepType", "ErrorCode", "IntegrationDefinitionId", "FlowDefinitionName", "RetryPolicy", "RetriesAllowed", "RetryIntervals", "FalloutQueueId", "CreatedDate"]);
    fallout = (await client.queryAll<Row>(`SELECT ${q.select} FROM FulfillmentFalloutRule LIMIT 2000`)).map(r => ({
      id: s(r, "Id")!, name: s(r, "Name"), stepType: s(r, "StepType"), errorCode: s(r, "ErrorCode"), integrationDefinitionId: s(r, "IntegrationDefinitionId"), flowDefinitionName: s(r, "FlowDefinitionName"),
      retryPolicy: s(r, "RetryPolicy"), retriesAllowed: n(r, "RetriesAllowed"), retryIntervals: s(r, "RetryIntervals"), queueId: s(r, "FalloutQueueId"), createdDate: s(r, "CreatedDate"),
    }));
  }
  let jeopardy: JeopardyRuleRow[] = [];
  if (await hasObject(client, "FulfillmentStepJeopardyRule")) {
    const q = await selectFor(client, "FulfillmentStepJeopardyRule", ["Name", "StepType", "FlowDefinition", "IntegrationDefinitionId", "EstimatedDuration", "EstimatedDurationUnit", "JeopardyThreshold", "JeopardyThresholdUnit", "CreatedDate"]);
    jeopardy = (await client.queryAll<Row>(`SELECT ${q.select} FROM FulfillmentStepJeopardyRule LIMIT 2000`)).map(r => ({
      id: s(r, "Id")!, name: s(r, "Name"), stepType: s(r, "StepType"), flowDefinition: s(r, "FlowDefinition"), integrationDefinitionId: s(r, "IntegrationDefinitionId"),
      estimatedDuration: n(r, "EstimatedDuration"), estimatedDurationUnit: s(r, "EstimatedDurationUnit"), jeopardyThreshold: n(r, "JeopardyThreshold"), jeopardyThresholdUnit: s(r, "JeopardyThresholdUnit"), createdDate: s(r, "CreatedDate"),
    }));
  }

  const tables: RuleHealth["tables"] = [];
  if (await hasObject(client, "DecisionTable")) {
    const q = await selectFor(client, "DecisionTable", ["DeveloperName", "MasterLabel", "SourceObject", "LastSyncDate", "RefreshStatus", "Status"]);
    if (q.has("SourceObject")) {
      const rows = (await client.query<Row>(`SELECT ${q.select} FROM DecisionTable WHERE SourceObject IN (${RULE_TABLE_SOURCES.map(x => `'${x}'`).join(",")})${q.has("Status") ? " AND Status = 'Active'" : ""}`)).records;
      for (const r of rows) {
        const src = s(r, "SourceObject")!;
        let changed: string | null = null;
        try { changed = s((await client.query<Row>(`SELECT MAX(LastModifiedDate) m FROM ${src}`)).records[0] ?? {}, "m"); } catch { /* not queryable */ }
        tables.push({ id: s(r, "Id")!, apiName: s(r, "DeveloperName")!, label: s(r, "MasterLabel"), sourceObject: src, lastSync: s(r, "LastSyncDate"), sourceLastModified: changed, stale: tableStale(s(r, "LastSyncDate"), changed), refreshStatus: s(r, "RefreshStatus") });
      }
    }
  }
  return { tables, fallout: ruleOverlaps(fallout, falloutMatchKey, falloutSettingsKey), jeopardy: ruleOverlaps(jeopardy, jeopardyMatchKey, jeopardySettingsKey) };
}

/**
 * WRITES. Deletes only rules that are, when re-read now, exact duplicates of an older rule (same match AND same settings — the oldest is
 * always kept), then asks Salesforce to refresh the rule decision tables (DRO reads fallout / jeopardy rules only from those tables).
 */
export async function fixRuleHealth(client: SalesforceClient, opts: { removeIds: string[]; refresh: boolean }): Promise<{ removed: { id: string; name: string | null; sobject: string }[]; refused: string[]; refreshed: Awaited<ReturnType<typeof refreshLookupTables>>; health: RuleHealth }> {
  const before = await ruleHealth(client);
  const removable = new Map<string, { id: string; name: string | null; sobject: string }>();
  for (const d of before.fallout.duplicates) for (const r of d.remove) removable.set(r.id, { id: r.id, name: r.name, sobject: "FulfillmentFalloutRule" });
  for (const d of before.jeopardy.duplicates) for (const r of d.remove) removable.set(r.id, { id: r.id, name: r.name, sobject: "FulfillmentStepJeopardyRule" });
  const removed: { id: string; name: string | null; sobject: string }[] = [];
  const refused: string[] = [];
  for (const id of opts.removeIds) {
    const r = removable.get(id);
    if (!r) { refused.push(id); continue; }
    await client.deleteRecord(r.sobject, id);
    removed.push(r);
  }
  const refreshed = opts.refresh || removed.length ? await refreshLookupTables(client, before.tables.map(t => t.apiName)) : [];
  return { removed, refused, refreshed, health: await ruleHealth(client) };
}
