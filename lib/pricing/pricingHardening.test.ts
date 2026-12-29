/**
 * MOCKED tests (no Salesforce): failure classification, saved-vs-expected reconciliation (currency precision, tax), and the
 * default-procedure guard. Real-org behaviour is covered by the app E2E runs, not here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyPricingFailure, diagnoseWithApi, diagnosisText } from "./server/pricingDiagnosis";
import { reconcileQuote, type ExpectedLine, type SavedLine } from "./reconcile";
import { procedureDependencies, protectedFrom, removalWarnings } from "./server/defaultProcedureGuard";
import { SETUP_SELECTION_NOTE } from "./setupSelectionNote";
import type { PricingSetupApi, PricingSetupHealth } from "./pricingSetupHealth";

type Row = Record<string, unknown>;
const health = (over: Partial<PricingSetupHealth> = {}): PricingSetupHealth => ({ ok: true, recipe: null, defaultProcedure: null, inactiveTables: [], problems: [], ...over } as PricingSetupHealth);
const DEFAULT_ERR = "There was an error retrieving the default pricing procedure.";

/* ── classification ── */

test("inactive recipe decision table is a confirmed decision-tables cause", () => {
  const d = classifyPricingFailure(DEFAULT_ERR, health({ ok: false, inactiveTables: [{ id: "0lD1", apiName: "DT1", label: null, status: "Inactive", components: [] }], problems: ["Decision table DT1 is Inactive."] }), []);
  assert.equal(d.category, "decision-tables");
  assert.equal(d.confirmed, true);
});

test("missing recipe default procedure is a confirmed recipe cause", () => {
  const d = classifyPricingFailure(DEFAULT_ERR, health({ ok: false, problems: ["The default pricing procedure no longer exists."] }), []);
  assert.equal(d.category, "recipe");
  assert.equal(d.confirmed, true);
});

test("a plan routing to a deleted procedure is a confirmed plan cause", () => {
  const d = classifyPricingFailure(DEFAULT_ERR, health(), ["Procedure plan P routes to X, which no longer exists."]);
  assert.equal(d.category, "plan");
  assert.equal(d.confirmed, true);
});

test("healthy org + default-procedure error = Setup selection, never claimed as confirmed", () => {
  const d = classifyPricingFailure(DEFAULT_ERR, health({ ok: false, setupSelectionMissing: true, problems: ["Choose one in Setup."] }), []);
  assert.equal(d.category, "default-selection");
  assert.equal(d.confirmed, false);
  assert.match(diagnosisText({ ...d, salesforceMessage: DEFAULT_ERR }), /Likely cause/);
});

test("tax, persistence and other errors are classified but not confirmed; execution adds no text", () => {
  assert.equal(classifyPricingFailure("Tax calculation failed for line 1", health(), []).category, "tax");
  assert.equal(classifyPricingFailure("Prices were NOT confirmed as saved", health(), []).category, "persistence");
  const other = classifyPricingFailure("Something else broke", health(), []);
  assert.equal(other.category, "execution");
  assert.equal(diagnosisText({ ...other, salesforceMessage: "x" }), "");
});

test("diagnosis never throws when the org can't be read", async () => {
  const api: PricingSetupApi = { query: async () => { throw new Error("offline"); } };
  const d = await diagnoseWithApi(api, DEFAULT_ERR);
  assert.equal(d.salesforceMessage, DEFAULT_ERR);
  assert.ok(["execution", "default-selection", "recipe"].includes(d.category));
});

/* ── reconciliation ── */

const exp = (id: string, list: number, unit: number, total: number, adjustments: ExpectedLine["adjustments"] = []): ExpectedLine => ({ id, product: id, listPrice: list, netUnitPrice: unit, netTotalPrice: total, adjustments });
const sav = (id: string, qty: number, list: number, unit: number, total: number): SavedLine => ({ id, product: id, quantity: qty, listPrice: list, netUnitPrice: unit, netTotalPrice: total, totalPrice: total, subtotal: list * qty, totalAdjustmentAmount: total - list * qty, discount: null });
const noTax = { canCalculate: false, reason: "no tax engine" };

test("matching saved quote reconciles at the currency's precision", () => {
  const r = reconcileQuote({
    expected: [exp("0QL1", 100, 90, 180, [{ technique: "Volume Discount", amount: -20 }]), exp("0QL2", 50, 50, 50)],
    saved: [sav("0QL1", 2, 100, 90.004, 180.001), sav("0QL2", 1, 50, 50, 50)],
    quote: { subtotal: 250, totalPrice: 230.001, grandTotal: 230.001, tax: null }, decimals: 2, tax: noTax,
  });
  assert.equal(r.ok, true, JSON.stringify(r.mismatches));
  assert.ok(r.checked >= 12);
  assert.deepEqual(r.techniques, [{ line: "0QL1 (0QL1)", technique: "Volume Discount", amount: -20 }]);
});

test("a saved price that differs by one currency unit is a mismatch", () => {
  const r = reconcileQuote({ expected: [exp("0QL1", 100, 90, 90)], saved: [sav("0QL1", 1, 100, 90.01, 90.01)], quote: { subtotal: 100, totalPrice: 90.01, grandTotal: 90.01, tax: null }, decimals: 2, tax: noTax });
  assert.equal(r.ok, false);
  assert.ok(r.mismatches.some(m => m.field === "NetUnitPrice"));
});

test("zero-decimal currency rounds to whole units", () => {
  const r = reconcileQuote({ expected: [exp("0QL1", 1000, 900.4, 900.4)], saved: [sav("0QL1", 1, 1000, 900, 900)], quote: { subtotal: 1000, totalPrice: 900, grandTotal: 900, tax: null }, decimals: 0, tax: noTax });
  assert.equal(r.ok, true, JSON.stringify(r.mismatches));
});

test("no tax capability: saved tax must be zero; tax present is a mismatch", () => {
  const base = { expected: [exp("0QL1", 10, 10, 10)], saved: [sav("0QL1", 1, 10, 10, 10)], decimals: 2, tax: noTax };
  assert.equal(reconcileQuote({ ...base, quote: { subtotal: 10, totalPrice: 10, grandTotal: 10, tax: null } }).ok, true);
  const taxed = reconcileQuote({ ...base, quote: { subtotal: 10, totalPrice: 10, grandTotal: 11, tax: 1 } });
  assert.ok(taxed.mismatches.some(m => m.field === "Tax (none expected)"));
});

test("tax-capable org: tax isn't recomputed, it is listed as not checked (never fabricated)", () => {
  const r = reconcileQuote({ expected: [exp("0QL1", 10, 10, 10)], saved: [sav("0QL1", 1, 10, 10, 10)], quote: { subtotal: 10, totalPrice: 10, grandTotal: 11.3, tax: 1.3 }, decimals: 2, tax: { canCalculate: true, reason: "1 engine" } });
  assert.ok(r.notChecked.some(n => n.field === "Tax"));
  assert.ok(r.findings.some(f => f.field === "GrandTotal" && f.ok));
});

test("lines missing on either side are reported as not checked", () => {
  const r = reconcileQuote({ expected: [exp("0QL1", 10, 10, 10), exp("0QL9", 5, 5, 5)], saved: [sav("0QL1", 1, 10, 10, 10), sav("0QL2", 1, 3, 3, 3)], quote: { subtotal: 13, totalPrice: 13, grandTotal: 13, tax: null }, decimals: 2, tax: noTax });
  assert.ok(r.notChecked.some(n => n.scope.startsWith("0QL9") && /not found/.test(n.reason)));
  assert.ok(r.notChecked.some(n => n.scope.startsWith("0QL2") && /in-memory/.test(n.reason)));
});

test("nothing comparable is never reported as ok", () => {
  const r = reconcileQuote({ expected: [], saved: [], quote: { subtotal: null, totalPrice: null, grandTotal: null, tax: null }, decimals: 2, tax: { canCalculate: true, reason: "" } });
  assert.equal(r.ok, false);
});

/* ── default-procedure guard ── */

test("recipe default and plan catch-all are protected; plain routes are listed as routes", () => {
  const p = protectedFrom("Default_Proc", [{ plan: "Plan_A", procedure: "Default_Proc" }], [{ plan: "Plan_A", procedure: "Default_Proc" }, { plan: "Plan_A", procedure: "Custom_Proc" }]);
  const d = p.find(x => x.apiName === "Default_Proc")!;
  assert.equal(d.reasons.length, 2);
  assert.match(p.find(x => x.apiName === "Custom_Proc")!.reasons[0], /routed by/);
});

test("removal warnings name the dependency and always include the Setup-selection note", () => {
  const deps = { recipeDefault: "Default_Proc", planDefaults: [], planRoutes: [], protected: protectedFrom("Default_Proc", [], []) };
  const w = removalWarnings(deps, ["Default_Proc"], "delete");
  assert.match(w[0], /Default_Proc is the active pricing recipe's default procedure/);
  assert.equal(w.at(-1), SETUP_SELECTION_NOTE);
  assert.deepEqual(removalWarnings(deps, ["Unrelated"], "deactivate"), [SETUP_SELECTION_NOTE]);
  assert.deepEqual(removalWarnings(deps, [], "delete"), []);
});

test("dependencies are read from the org (no names assumed)", async () => {
  const api: PricingSetupApi = {
    query: async <T,>(soql: string) => {
      let rows: Row[] = [];
      if (/FROM PricingRecipe/.test(soql)) rows = [{ DefaultPricingProcedureId: "9QA000000000001AAA" }];
      else if (/FROM ExpressionSet WHERE/.test(soql)) rows = [{ ApiName: "Org_Default" }];
      else if (/FROM ProcedurePlanOption/.test(soql)) rows = [
        { Id: "1FY000000000001AAA", ExpressionSetApiName: "Routed_One", ProcedurePlanSection: { ProcedurePlanVersion: { ProcedurePlanDefinition: { DeveloperName: "Plan_X" } } } },
        { Id: "1FY000000000002AAA", ExpressionSetApiName: "Plan_Default", ProcedurePlanSection: { ProcedurePlanVersion: { ProcedurePlanDefinition: { DeveloperName: "Plan_X" } } } },
      ];
      else if (/FROM ProcedurePlanCriterion/.test(soql)) rows = [{ ProcedurePlanOptionId: "1FY000000000002AAA" }];
      return rows as T[];
    },
  };
  const d = await procedureDependencies(api);
  assert.equal(d.recipeDefault, "Org_Default");
  assert.deepEqual(d.planDefaults, [{ plan: "Plan_X", procedure: "Plan_Default" }]);
  assert.deepEqual(d.protected.map(p => p.apiName).sort(), ["Org_Default", "Plan_Default", "Routed_One"]);
});

test("a component included in its bundle's price is expected to save Subtotal 0", () => {
  const line: SavedLine = { ...sav("0QL1", 1, 150, 0, 0), subtotal: 0, totalAdjustmentAmount: 0, includedInBundle: true };
  const r = reconcileQuote({ expected: [exp("0QL1", 150, 0, 0)], saved: [line], quote: { subtotal: 0, totalPrice: 0, grandTotal: 0, tax: null }, decimals: 2, tax: noTax });
  assert.equal(r.ok, true, JSON.stringify(r.mismatches));
  assert.ok(r.findings.some(f => f.field === "Subtotal" && f.source === "included in the bundle price"));
});
