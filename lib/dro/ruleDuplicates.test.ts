import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicateRuleIssues } from "./ruleDuplicates";

// p15 2026-11-26 shapes: fallout 000000007 = Callout / 503 / DROOrderFulfillmentServiceErrorCodeSTG; jeopardy 000000007 = Callout on Asynchronous.
const existing = {
  fallout: [{ name: "000000007", stepType: "Callout", errorCode: "503", integrationDefinitionId: "0z2STG", flowDefinitionName: null, retryPolicy: "Immediate", retriesAllowed: 3, retryIntervals: null }],
  jeopardy: [{ name: "000000007", stepType: "Callout", flowDefinition: null, integrationDefinitionId: "0z2ASYNC", estimatedDuration: 2, estimatedDurationUnit: "Minutes", jeopardyThreshold: 1, jeopardyThresholdUnit: "Minutes" }],
};
const ids = { DROOrderFulfillmentServiceErrorCodeSTG: "0z2STG", DROOrderFulfillmentServiceAsynchronous: "0z2ASYNC", DROBillingService: "0z2BILL" };
const fr = (o: object) => ({ stepType: "Callout", errorCode: "503", retryPolicy: "Immediate", retriesAllowed: 2, falloutQueue: "DRO Fulfilment Queue", integrationDefinition: "DROOrderFulfillmentServiceErrorCodeSTG", ...o });
const jr = (o: object) => ({ stepType: "Callout", integrationDefinition: "DROOrderFulfillmentServiceAsynchronous", estimatedDuration: 3, estimatedDurationUnit: "Minutes", jeopardyThreshold: 1, jeopardyThresholdUnit: "Minutes", ...o });

test("a second fallout rule for the same step type + code + integration is an error naming the existing rule", () => {
  const issues = duplicateRuleIssues({ falloutRules: [fr({})], jeopardyRules: [] }, ids, existing);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "error");
  assert.match(issues[0].message, /000000007/);
});

test("a different code or integration is not a duplicate; an unresolved integration is left to the name check", () => {
  assert.equal(duplicateRuleIssues({ falloutRules: [fr({ errorCode: "408" }), fr({ integrationDefinition: "DROBillingService" }), fr({ integrationDefinition: "Unknown" })], jeopardyRules: [] }, ids, existing).length, 0);
});

test("a repeated jeopardy rule only warns", () => {
  const issues = duplicateRuleIssues({ falloutRules: [], jeopardyRules: [jr({}), jr({ stepType: "ManualTask", integrationDefinition: null })] }, ids, existing);
  assert.deepEqual(issues.map(i => i.severity), ["warning"]);
});
