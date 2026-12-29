import test from "node:test";
import assert from "node:assert/strict";
import { desiredOptions, planMatches, type PlanState } from "./server/quoteRouting";

const F = "OmniCloud_Pricing_Procedure__c";

test("routing is mutually exclusive: one option per combined procedure, then the default for blank or anything else", () => {
  const o = desiredOptions(["Combo_A", "Combo_B"], "Org_Default", F);
  assert.deepEqual(o.map(x => [x.procedure, x.logic, x.criteria.map(c => `${c.operator}:${c.value ?? ""}`).join(",")]), [
    ["Combo_A", "1", "Equals:Combo_A"],
    ["Combo_B", "1", "Equals:Combo_B"],
    ["Org_Default", "1 OR (2 AND 3)", "IsNull:,NotEquals:Combo_A,NotEquals:Combo_B"],
  ]);
  // No combined procedure yet: the plan prices every quote with the default.
  assert.deepEqual(desiredOptions([], "Org_Default", F).map(x => [x.procedure, x.logic]), [["Org_Default", "1"]]);
});

test("planMatches accepts the exact plan and names every difference", () => {
  const want = desiredOptions(["Combo_A"], "Org_Default", F);
  const ok: PlanState = {
    definitionId: "x", developerName: "p", ours: true, otherQuotePlans: [],
    version: { id: "v", active: true, contextDefinition: "c", readMapping: "m" }, section: { id: "s", resolution: "RuleBased" },
    options: [
      { id: "1", priority: 1, procedure: "Combo_A", criteriaLogic: "1", criteria: [{ sequence: 1, operator: "Equals", field: F, value: "Combo_A" }] },
      { id: "2", priority: 2, procedure: "Org_Default", criteriaLogic: "1 OR (2)", criteria: [{ sequence: 1, operator: "IsNull", field: F, value: null }, { sequence: 2, operator: "NotEquals", field: F, value: "Combo_A" }] },
    ],
  };
  assert.deepEqual(planMatches(ok, want, F), []);
  const wrong = { ...ok, options: [{ ...ok.options[0], procedure: "Org_Default" }, ok.options[1]] };
  assert.ok(planMatches(wrong, want, F).some(p => /Option 1 runs Org_Default/.test(p)));
  assert.ok(planMatches({ ...ok, section: { id: "s", resolution: "Default" } }, want, F).some(p => /isn't rule-based/.test(p)));
});
