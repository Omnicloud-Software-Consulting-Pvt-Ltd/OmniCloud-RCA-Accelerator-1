import { test } from "node:test";
import assert from "node:assert/strict";
import type { SalesforceClient } from "@/lib/salesforce/client";
import {
  evaluateReadiness, falloutMatchKey, falloutSettingsKey, resubmitDecision, ruleOverlaps, tableStale, verifyFulfillment,
  type FalloutRuleRow, type ReadinessRule, type ReadinessScenario,
} from "./fulfillmentCheck";

/* The p13 DRO Fiber Internet F2 shape (2026-11-20): one commercial product → two Technical products, scenarios only on those. */
const F2 = { id: "01tF2", name: "DRO Fiber Internet F2", classificationId: null };
const ONT = { id: "01tONT", name: "DRO F2 ONT Device", classificationId: null };
const LINE = { id: "01tLINE", name: "DRO F2 Line Provisioning", classificationId: null };
const rule = (dest: { id: string; name: string }, over: Partial<ReadinessRule> = {}): ReadinessRule => ({
  id: `13U${dest.id}`, name: `F2 - ${dest.name}`, sourceProductId: F2.id, sourceClassificationId: null, destinationProductId: dest.id, destinationName: dest.name,
  destinationRecordType: "Technical", destinationActive: true, conditional: false, ...over,
});
const scenario = (p: { id: string; name: string }, over: Partial<ReadinessScenario> = {}): ReadinessScenario => ({
  id: `1ax${p.id}`, name: `${p.name} (Add)`, productId: p.id, classificationId: null, actions: ["Add"], groupId: "grpF2", groupName: "DRO Fiber F2 Fulfillment", stepCount: 4, conditional: false, ...over,
});
const line = { orderItemId: "802A", productId: F2.id, productName: F2.name, classificationId: null, action: "Add" };
const f2Input = () => ({ lines: [line], rules: [rule(ONT), rule(LINE)], scenarios: [scenario(ONT), scenario(LINE)], products: [F2, ONT, LINE] });

test("F2 readiness: decomposes into both technical products, each with a scenario → ready, 2 fulfillment lines expected", () => {
  const r = evaluateReadiness(f2Input());
  assert.equal(r.ready, true);
  assert.equal(r.decomposes, true);
  assert.equal(r.expectsSteps, true);
  assert.deepEqual(r.expectedFulfillmentLines.map(x => x.productName), ["DRO F2 ONT Device", "DRO F2 Line Provisioning"]);
  assert.equal(r.lines[0].path, "decompose");
});

test("missing scenario on a technical product is an error naming that product (scenario 6: never an empty plan)", () => {
  const input = f2Input();
  input.scenarios = [scenario(ONT)];
  const r = evaluateReadiness(input);
  assert.equal(r.ready, false);
  assert.match(r.lines[0].findings[0].message, /No fulfillment scenario for fulfillment product "DRO F2 Line Provisioning" with action Add/);
});

test("a line with no rule and no scenario is an error, never silently skipped (scenario 5)", () => {
  const r = evaluateReadiness({ lines: [{ ...line, productId: "01tX", productName: "Orphan Product" }], rules: [], scenarios: [], products: [] });
  assert.equal(r.ready, false);
  assert.match(r.lines[0].findings[0].message, /"Orphan Product" has no decomposition rule and no fulfillment scenario/);
});

test("rules into Commercial products (the F1 mistake) and steps-less groups are errors; scenario actions must match", () => {
  const input = f2Input();
  input.rules = [rule(ONT, { destinationRecordType: "Commercial" }), rule(LINE)];
  input.scenarios = [scenario(ONT), scenario(LINE, { stepCount: 0 })];
  const r = evaluateReadiness(input);
  const msgs = r.lines[0].findings.map(f => f.message).join(" | ");
  assert.match(msgs, /a Commercial product — Salesforce only decomposes into Technical products/);
  assert.match(msgs, /runs a step definition group with no steps/);
  const amend = evaluateReadiness({ ...f2Input(), lines: [{ ...line, action: "Amend" }] });
  assert.equal(amend.ready, false, "Add-only scenarios don't cover an Amend line");
  const multi = evaluateReadiness({ ...f2Input(), lines: [{ ...line, action: "Amend" }], scenarios: [scenario(ONT, { actions: ["Add", "Amend"] }), scenario(LINE, { actions: ["Add", "Amend"] })] });
  assert.equal(multi.ready, true);
});

test("direct path: a product without rules is orchestrated by its own scenario; classification scenarios count", () => {
  const plain = { id: "01tP", name: "Plain Product", classificationId: "11BC" };
  const r = evaluateReadiness({ lines: [{ ...line, productId: plain.id, productName: plain.name, classificationId: "11BC" }], rules: [], products: [plain],
    scenarios: [scenario({ id: "x", name: "By class" }, { productId: null, classificationId: "11BC" })] });
  assert.equal(r.ready, true);
  assert.equal(r.decomposes, false);
  assert.equal(r.lines[0].path, "direct");
});

test("verification: the order-166 outcome (NotSubmitted, no lines, 0 steps) is incomplete, never success", () => {
  const expected = evaluateReadiness(f2Input());
  const v = verifyFulfillment(expected, { request: { id: "1Fj", name: "000000017", status: "Fulfilled", decompositionStatus: "NotSubmitted", planCompositionStatus: "Completed", planId: "13V" }, fulfillmentLines: [], stepCount: 0 }, true);
  assert.equal(v.outcome, "incomplete");
  assert.deepEqual(v.missing, ["decomposition", "fulfillment line for DRO F2 ONT Device", "fulfillment line for DRO F2 Line Provisioning", "plan steps"]);
});

test("verification: the order-163 outcome (decomposed, 2 lines, 4 steps) is complete", () => {
  const expected = evaluateReadiness(f2Input());
  const v = verifyFulfillment(expected, {
    request: { id: "1Fj", name: "000000015", status: "Fulfilled", decompositionStatus: "Completed", planCompositionStatus: "Completed", planId: "13V" },
    fulfillmentLines: [{ id: "a", productId: ONT.id, productName: ONT.name, fulfillmentOrderId: "0a3a", fulfillmentOrderNumber: "FO-0007" }, { id: "b", productId: LINE.id, productName: LINE.name, fulfillmentOrderId: "0a3b", fulfillmentOrderNumber: "FO-0008" }],
    stepCount: 4,
  }, true);
  assert.equal(v.outcome, "complete");
  assert.ok(v.checks.every(c => c.ok));
});

test("duplicate submission: refused once a plan exists; orchestrate-only after a completed decomposition; Rejected allows a new submit", () => {
  assert.equal(resubmitDecision(null).action, "submit");
  assert.equal(resubmitDecision({ status: "Rejected", decompositionStatus: "NotStarted", planCompositionStatus: "NotStarted", planId: null }).action, "submit");
  assert.equal(resubmitDecision({ status: "Fulfilled", decompositionStatus: "NotSubmitted", planCompositionStatus: "Completed", planId: "13V" }).action, "refuse");
  assert.equal(resubmitDecision({ status: "Fulfilling", decompositionStatus: "Completed", planCompositionStatus: "NotStarted", planId: null }).action, "orchestrate-only");
});

test("rule overlaps: p13's two identical AutoTask fallout rules → keep the oldest; a different policy for the same steps is a conflict", () => {
  const fr = (id: string, created: string, over: Partial<FalloutRuleRow> = {}): FalloutRuleRow => ({ id, name: id, stepType: "AutoTask", errorCode: null, integrationDefinitionId: null, flowDefinitionName: null, retryPolicy: "Immediate", retriesAllowed: 2, retryIntervals: null, queueId: "00GQ", createdDate: created, ...over });
  const r = ruleOverlaps([fr("000000007", "2026-11-19T12:56:01Z"), fr("000000006", "2026-11-19T12:45:05Z"), fr("CALL", "2026-11-03T00:00:00Z", { stepType: "Callout", errorCode: "401" })], falloutMatchKey, falloutSettingsKey);
  assert.equal(r.duplicates.length, 1);
  assert.equal(r.duplicates[0].keep.id, "000000006");
  assert.deepEqual(r.duplicates[0].remove.map(x => x.id), ["000000007"]);
  assert.equal(r.conflicts.length, 0);
  const c = ruleOverlaps([fr("A", "2026-01-01"), fr("B", "2026-01-02", { retriesAllowed: 3 })], falloutMatchKey, falloutSettingsKey);
  assert.equal(c.duplicates.length, 0);
  assert.equal(c.conflicts.length, 1);
});

test("decision table is stale when rules changed after its last sync (p13: synced 11-11, AutoTask rules 11-19)", () => {
  assert.equal(tableStale("2026-11-11T11:08:37.000+0000", "2026-11-19T12:56:01.000+0000"), true);
  assert.equal(tableStale("2026-11-20T08:00:00.000+0000", "2026-11-19T12:56:01.000+0000"), false);
  assert.equal(tableStale(null, "2026-11-19T12:56:01.000+0000"), true);
});

/* ───────────── Server: the verified submit sequence against a fake org ───────────── */

type F = { name: string; type?: string; relationshipName?: string; referenceTo?: string[] };
const ref = (name: string, to: string): F => ({ name, type: "reference", relationshipName: name.replace(/Id$/, ""), referenceTo: [to] });
const SCHEMA: Record<string, F[]> = {
  OrderItem: [{ name: "Id" }, ref("Product2Id", "Product2"), ref("OrderActionId", "OrderAction")],
  OrderAction: [{ name: "Type" }],
  Product2: [{ name: "Id" }, { name: "Name" }, { name: "IsActive" }, ref("RecordTypeId", "RecordType")],
  RecordType: [{ name: "DeveloperName" }],
  ProductFulfillmentDecompRule: ["Name", "SourceProductId", "DestinationProductId", "ExecuteOnRuleId", "ConditionData"].map(name => name === "DestinationProductId" ? ref(name, "Product2") : { name }),
  ProductFulfillmentScenario: [{ name: "Name" }, { name: "ProductId" }, { name: "Action" }, { name: "ScenarioRuleId" }, { name: "ConditionData" }, { ...ref("FulfillmentStepDefnGroupId", "FulfillmentStepDefinitionGroup"), relationshipName: "FulfillmentStepDefnGroup" }],
  FulfillmentStepDefinitionGroup: [{ name: "Name" }],
  SalesTransactionFulfillReq: ["Name", "Status", "DecompositionStatus", "PlanCompositionStatus", "PlanId", "CreatedDate", "ReferenceObjectId"].map(name => ({ name })),
  Order: [{ name: "OrderNumber" }, { name: "Status" }],
  FulfillmentOrderLineItem: [{ name: "Id" }], FulfillmentStep: [{ name: "Id" }], FulfillmentStepDefinition: [{ name: "Id" }],
};

function fakeOrg(opts: { decomposeCreatesLines: boolean }) {
  const calls: string[] = [];
  let req: Record<string, unknown> | null = null;
  let lines: Record<string, unknown>[] = [];
  let steps = 0;
  const ok = (extra: Record<string, unknown> = {}) => ({ status: 200, json: [{ isSuccess: true, errors: [], outputValues: { submitStatus: "SUCCESS", requestId: "r1", ...extra } }], rawText: "" });
  const rows = (soql: string): Record<string, unknown>[] => {
    if (/FROM OrderItem/.test(soql)) return [{ Id: "802A", Product2Id: F2.id, Product2: { Name: F2.name }, OrderAction: { Type: "Add" } }];
    if (/FROM Product2/.test(soql)) return [F2, ONT, LINE].filter(p => soql.includes(p.id)).map(p => ({ Id: p.id, Name: p.name, IsActive: true, RecordType: { DeveloperName: p === F2 ? "Commercial" : "Technical" } }));
    if (/FROM ProductFulfillmentDecompRule/.test(soql)) return [ONT, LINE].map(d => ({ Id: `13U${d.id}`, Name: `F2 - ${d.name}`, SourceProductId: F2.id, DestinationProductId: d.id }));
    if (/FROM ProductFulfillmentScenario/.test(soql)) return [ONT, LINE].map(d => ({ Id: `1ax${d.id}`, Name: d.name, ProductId: d.id, Action: "Add", FulfillmentStepDefnGroupId: "grp", FulfillmentStepDefnGroup: { Name: "DRO Fiber F2 Fulfillment" } }));
    if (/FROM FulfillmentStepDefinition /.test(soql)) return [{ g: "grp", c: 4 }];
    if (/FROM SalesTransactionFulfillReq/.test(soql)) return req ? [req] : [];
    if (/FROM FulfillmentOrderLineItem/.test(soql)) return lines;
    if (/FROM FulfillmentStep /.test(soql)) return [{ c: steps }];
    if (/FROM Order /.test(soql)) return [{ Id: "801A", OrderNumber: "00000999", Status: "Activated" }];
    return [];
  };
  const client = {
    apiVersion: "v66.0", cacheScope: `fc-${Math.random()}`, instanceUrl: "https://fake.my.salesforce.com",
    describeSObjects: async () => ({ sobjects: Object.keys(SCHEMA).map(name => ({ name, label: name, labelPlural: name, createable: true, queryable: true })) }),
    describeObject: async (name: string) => ({ name, label: name, fields: (SCHEMA[name] ?? []).map(f => ({ type: "string", ...f })) }),
    query: async (soql: string) => ({ totalSize: 0, done: true, records: rows(soql) }),
    queryAll: async (soql: string) => rows(soql),
    requestWithDiagnostics: async (url: string) => {
      if (url.endsWith("/services/data/")) return { status: 200, json: [{ version: "66.0" }], rawText: "" };
      if (url.includes("decomposeSalesTransaction")) {
        calls.push("decompose");
        req = { Id: "1FjA", Name: "000000999", Status: "Fulfilling", DecompositionStatus: "Completed", PlanCompositionStatus: "NotStarted", PlanId: null };
        if (opts.decomposeCreatesLines) lines = [ONT, LINE].map((d, i) => ({ Id: `0a4${i}`, Product2Id: d.id, Product2: { Name: d.name }, FulfillmentOrderId: `0a3${i}`, FulfillmentOrder: { FulfillmentOrderNumber: `FO-00${i}` } }));
        return ok();
      }
      if (url.includes("orchestrateSalesTransaction")) {
        calls.push("orchestrate");
        steps = lines.length ? 4 : 0;
        req = { ...(req ?? { Id: "1FjA", Name: "000000999", DecompositionStatus: "NotSubmitted" }), Status: "Fulfilled", PlanCompositionStatus: "Completed", PlanId: "13VA" };
        return ok({ fulfillmentPlanId: "13VA" });
      }
      throw new Error(`unexpected ${url}`);
    },
  } as unknown as SalesforceClient;
  return { client, calls };
}

test("verified submit (F2): decompose → read back 2 fulfillment lines → orchestrate → 4 steps → complete", async () => {
  const { submitVerified } = await import("./server/fulfillment");
  const { client, calls } = fakeOrg({ decomposeCreatesLines: true });
  const r = await submitVerified(client, { salesTransactionId: "801A00000000001" }, { timeoutMs: 10, pollMs: 1 });
  assert.deepEqual(calls, ["decompose", "orchestrate"]);
  assert.equal(r.verification.outcome, "complete");
  assert.equal(r.actual.fulfillmentLines.length, 2);
  assert.equal(r.actual.stepCount, 4);
});

test("verified submit stops BEFORE orchestrating when decomposition created no fulfillment lines (no empty plan)", async () => {
  const { submitVerified } = await import("./server/fulfillment");
  const { client, calls } = fakeOrg({ decomposeCreatesLines: false });
  const r = await submitVerified(client, { salesTransactionId: "801A00000000001" }, { timeoutMs: 10, pollMs: 1 });
  assert.deepEqual(calls, ["decompose"]);
  assert.equal(r.verification.outcome, "incomplete");
  assert.match(r.verification.missing.join(), /fulfillment line for DRO F2 ONT Device/);
});

test("many-to-one: two lines into an Order-scope technical product expect ONE fulfillment line; line-scope products one per line", () => {
  const Y1 = { id: "01tY1", name: "Y1", classificationId: null }, Y2 = { id: "01tY2", name: "Y2", classificationId: null };
  const SETUP = { id: "01tSET", name: "Order Setup", classificationId: null };
  const r = evaluateReadiness({
    lines: [{ ...line, orderItemId: "802a", productId: Y1.id, productName: "Y1" }, { ...line, orderItemId: "802b", productId: Y2.id, productName: "Y2" }],
    rules: [rule(SETUP, { id: "r1", sourceProductId: Y1.id, destinationScope: "Order" }), rule(SETUP, { id: "r2", sourceProductId: Y2.id, destinationScope: "Order" }), rule(ONT, { id: "r3", sourceProductId: Y2.id, destinationScope: "OrderLineItem" })],
    scenarios: [scenario(SETUP), scenario(ONT)], products: [Y1, Y2, SETUP, ONT],
  });
  assert.deepEqual(r.expectedFulfillmentLines.map(x => x.productName), ["Order Setup", "DRO F2 ONT Device"]);
});

test("recoverStep: a retry can carry a corrected, ACTIVE flow for an Auto Task — refused for other actions / types / inactive flows", async () => {
  const { recoverStep } = await import("./server/runtime");
  const updates: unknown[] = [];
  let step: Record<string, unknown> = { Id: "13W1", State: "FatallyFailed", StepType: "AutoTask", ExecutionMessage: "Flow not found", FulfillmentPlanId: "13V", FlowDefinitionName: "Missing_Flow" };
  const client = {
    query: async (soql: string) => ({ records: /FlowDefinitionView/.test(soql) ? (soql.includes("Good_Flow") ? [{ ApiName: "Good_Flow", IsActive: true }] : soql.includes("Old_Flow") ? [{ ApiName: "Old_Flow", IsActive: false }] : []) : [step] }),
    updateRecord: async (_o: string, _id: string, f: Record<string, unknown>) => { updates.push(f); step = { ...step, ...f, State: "InProgress" }; },
  } as unknown as SalesforceClient;
  await assert.rejects(recoverStep(client, "13W100000000001", "retry", { flowDefinitionName: "Nope_Flow" }), /doesn't exist/);
  await assert.rejects(recoverStep(client, "13W100000000001", "retry", { flowDefinitionName: "Old_Flow" }), /no active version/);
  await assert.rejects(recoverStep(client, "13W100000000001", "skip", { flowDefinitionName: "Good_Flow" }), /only be given when retrying an Auto Task/);
  assert.equal(updates.length, 0, "nothing written for a refused fix");
  const r = await recoverStep(client, "13W100000000001", "retry", { flowDefinitionName: "Good_Flow" });
  assert.deepEqual(updates, [{ State: "Ready", FlowDefinitionName: "Good_Flow" }]);
  assert.deepEqual([r.flowBefore, r.flowAfter], ["Missing_Flow", "Good_Flow"]);
});

test("fulfillment order value: unpriced technical lines (0 totals) are reported next to the commercial order's value", async () => {
  const { fulfillmentOrderValue } = await import("./server/fulfillmentOrderValue");
  const client = {
    query: async (soql: string) => ({ records:
      /CurrencyIsoCode/.test(soql) ? [{ CurrencyIsoCode: "USD" }]
      : /FROM FulfillmentOrder /.test(soql) ? [{ Id: "0a3A", FulfillmentOrderNumber: "FO-0016", OrderId: "801A00000000001", TotalAmount: 0, TotalProductAmount: 0, TotalTaxAmount: 0 }]
      : /FROM Order /.test(soql) ? [{ Id: "801A00000000001", OrderNumber: "00000172", TotalAmount: 900, OrderItems: { records: [{ Product2: { Name: "DRO Wi-Fi Mesh W1" }, Quantity: 1, UnitPrice: 900, TotalPrice: 900 }] } }]
      : [] }),
    queryAll: async () => [{ Id: "0a4A", Product2: { Name: "DRO W1 Mesh Router" }, Quantity: 1, UnitPrice: 0, TotalPrice: 0 }],
  } as unknown as SalesforceClient;
  const v = await fulfillmentOrderValue(client, "0a3A00000000001");
  assert.equal(v.unpriced, true);
  assert.equal(v.fulfillmentOrder.totalAmount, 0);
  assert.equal(v.order?.totalAmount, 900);
  assert.equal(v.order?.lines[0].product, "DRO Wi-Fi Mesh W1");
});

test("assetizable line with no Start Date is an error (p14 order 00000137: plan Completed, AssetizationStatus Failed, no asset)", () => {
  const missing = evaluateReadiness({ ...f2Input(), lines: [{ ...line, startDate: null, assetizable: true }] });
  assert.equal(missing.ready, false);
  assert.ok(missing.lines[0].findings.some(f => f.severity === "error" && /no Start Date/.test(f.message)));
  assert.equal(evaluateReadiness({ ...f2Input(), lines: [{ ...line, startDate: "2026-11-20", assetizable: true }] }).ready, true);
  assert.equal(evaluateReadiness({ ...f2Input(), lines: [{ ...line, startDate: null, assetizable: false }] }).ready, true, "non-assetizable lines don't need one");
  assert.equal(evaluateReadiness(f2Input()).ready, true, "not read (older callers) → no finding");
});

test("an enrichment rule Salesforce can't run blocks submit (p14 order 00000138: Field mapping without context tags → DRO_INTERNAL_ERROR)", () => {
  const input = f2Input();
  input.rules = [rule(ONT, { enrichmentProblems: ["enrichment PDE-000000007 (Description → Description) is a Field mapping with no source / destination context tag"] }), rule(LINE)];
  const r = evaluateReadiness(input);
  assert.equal(r.ready, false);
  assert.match(r.lines[0].findings.find(f => f.severity === "error")!.message, /PDE-000000007.*context tag/);
});

test("enrichment rule validation: Field mappings need context tags; lookups / expression sets need their definitions", async () => {
  const { enrichmentRuleIssues } = await import("@/lib/billing/server/rules");
  assert.deepEqual(enrichmentRuleIssues({ SourceType: "Field", SourceApiName: "Description", DestinationType: "Field", DestinationApiName: "Description", CalculationMethod: "Ad-verbatim" }).map(i => i.field), ["SourceContextTag", "DestinationContextTag"]);
  assert.deepEqual(enrichmentRuleIssues({ SourceType: "Field", SourceContextTag: "EffectiveFrom", DestinationType: "Field", DestinationContextTag: "FulfillmentItemEffectiveFrom", CalculationMethod: "Ad-verbatim" }), []);
  assert.deepEqual(enrichmentRuleIssues({ SourceType: "Attribute", SourceAttributeDefinitionId: "0tj1", DestinationType: "Attribute", DestinationAttributeDefinitionId: "0tj2", CalculationMethod: "Static-Lookup" }).map(i => i.field), ["ListMappingGroupId"]);
});

test("price-only amendment (p14 order 00000141): all fulfillment lines NOCHANGE + 0 steps is complete, not 'missing plan steps'", () => {
  const exp = evaluateReadiness({ ...f2Input(), lines: [{ ...line, action: "Amend" }], scenarios: [scenario(ONT, { actions: ["Amend"] }), scenario(LINE, { actions: ["Amend"] })] });
  const req = { id: "1Fj9", name: "000000009", status: "Fulfilling", decompositionStatus: "Completed", planCompositionStatus: "Completed", planId: "13V8" };
  const fl = (p: { id: string; name: string }, action: string) => ({ id: `0a4${p.id}`, productId: p.id, productName: p.name, fulfillmentOrderId: "0a3", fulfillmentOrderNumber: "FO-1", action });
  assert.equal(verifyFulfillment(exp, { request: req, fulfillmentLines: [fl(ONT, "NOCHANGE"), fl(LINE, "NOCHANGE")], stepCount: 0 }, true).outcome, "complete");
  assert.equal(verifyFulfillment(exp, { request: req, fulfillmentLines: [fl(ONT, "AMEND"), fl(LINE, "NOCHANGE")], stepCount: 0 }, true).outcome, "incomplete", "real change lines still need steps");
});
