/** Run: npx tsx --test lib/pricing-rules/formula-pricing/analysis.test.ts */
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeRules, describeFormula, previewLine } from "./analysis";
import type { FormulaRule } from "./design";

const LAPTOP = { id: "01tdL00000AAAAAAAA", name: "OmniCloud E2E Laptop 001" };
const MOUSE = { id: "01tdL00000BBBBBBBB", name: "Wireless Mouse" };

test("describeFormula reads basis, kind, conditions, amounts and quantity dependency from the formula itself", () => {
  const d = describeFormula("IF(Quantity >= 10, List Price * 0.9, List Price)");
  assert.equal(d.ok, true);
  assert.equal(d.basis, "List Price");
  assert.equal(d.kind, "Conditional");
  assert.deepEqual(d.conditions, ["Quantity >= 10"]);
  assert.equal(d.quantityDependent, true);
  assert.deepEqual(d.amounts, []); // 0.9 is a multiplier, 10 a quantity threshold — not currency amounts
  assert.deepEqual(d.inputs.sort(), ["List Price", "Quantity"]);
  assert.equal(d.output, "Net Unit Price");

  const markup = describeFormula("List Price * 1.10");
  assert.equal(markup.kind, "Markup"); assert.equal(markup.percent, 10); assert.equal(markup.buildsOnEarlier, false);
  const disc = describeFormula("Net Unit Price * 0.90");
  assert.equal(disc.kind, "Discount"); assert.equal(disc.percent, -10); assert.equal(disc.basis, "Net Unit Price"); assert.equal(disc.buildsOnEarlier, true);
  assert.equal(describeFormula("MIN(List Price * 1.20, 1100)").kind, "Cap");
  assert.deepEqual(describeFormula("MIN(List Price * 1.20, 1100)").amounts, [1100]);
  assert.equal(describeFormula("MAX(List Price * 0.70, 1600)").kind, "Floor");
  assert.equal(describeFormula("List Price + 25").kind, "Fixed amount added");
  assert.equal(describeFormula("MAX(List Price - 75, 0)").kind, "Fixed amount off");
  assert.equal(describeFormula("Unit Cost * 1.25").basis, "Unit Cost");
  // The outermost operation decides the kind: a MIN inside a subtraction is a quantity-based step-down, not a cap.
  assert.equal(describeFormula("List Price - MIN(Quantity, 20) * 2").kind, "Quantity-based");
  assert.equal(describeFormula("ROUND(MAX(Net Unit Price, List Price * 0.85), 2)").kind, "Floor");
  assert.equal(describeFormula("MIN(IF(Quantity > 5, List Price * 0.9, List Price), 500)").kind, "Cap");
  assert.equal(describeFormula("Foo * 2").ok, false);
});

// The live p18 situation the user reported: markup → discount on markup → the same markup again → a List Price rule.
const P18: FormulaRule[] = [
  { id: "r4", name: "Laptop 10% Markup", formula: "List Price * 1.10", products: [LAPTOP] },
  { id: "r5", name: "Laptop 10% Discount on Markup", formula: "Net Unit Price * 0.90", products: [LAPTOP] },
  { id: "r6", name: "Laptop 10% Markup", formula: "List Price * 1.10", products: [LAPTOP] },
  { id: "r8", name: "Laptop Qty>=2 5% Discount", formula: "IF(Quantity >= 2, List Price * 0.95, List Price)", products: [LAPTOP] },
  { id: "r9", name: "Mouse cap", formula: "MIN(List Price * 1.20, 1100)", products: [MOUSE] },
];

test("analyzeRules finds the duplicate and every rule a later List Price rule throws away", () => {
  const a = analyzeRules(P18);
  assert.deepEqual(a.duplicates.map(d => d.positions), [[1, 3]]);
  // #1 and #2 have no effect on the final price: #3 starts again from List Price; #3 in turn is replaced by #4.
  assert.deepEqual(a.overrides.map(o => [o.position, o.byPosition]), [[1, 3], [2, 3], [3, 4]]);
  // A later rule that builds on Net Unit Price (#2 on #1) never counts as replacing it.
  assert.ok(!a.overrides.some(o => o.ruleId === "r4" && o.byId === "r5"));
  const laptop = a.chains.find(c => c.product === LAPTOP.name)!;
  assert.deepEqual(laptop.rules.map(r => r.position), [1, 2, 3, 4]);
});

test("a disabled rule is neither built, duplicated nor overriding", () => {
  const rules = P18.map(r => (r.id === "r6" || r.id === "r8" ? { ...r, enabled: false } : r));
  const a = analyzeRules(rules);
  assert.deepEqual(a.duplicates, []);
  assert.deepEqual(a.overrides, []);
});

test("previewLine runs the chain in order: exactly what the user expected vs what the list does", () => {
  const intended = previewLine(P18.slice(0, 2), { productId: LAPTOP.id, quantity: 1, listPrice: 60000 });
  assert.deepEqual(intended.steps.map(s => s.result), [66000, 59400]);
  assert.equal(intended.finalUnitPrice, 59400);
  const all = previewLine(P18, { productId: LAPTOP.id, quantity: 1, listPrice: 60000 });
  assert.equal(all.finalUnitPrice, 60000); // #8's "otherwise List Price" wins: why quote 00000069 showed 60,000
  const two = previewLine(P18, { productId: LAPTOP.id, quantity: 2, listPrice: 60000 });
  assert.equal(two.finalUnitPrice, 57000);
  assert.equal(two.lineTotal, 114000);
  const mouse = previewLine(P18, { productId: MOUSE.id, quantity: 3, listPrice: 1000 });
  assert.deepEqual(mouse.steps.map(s => s.name), ["Mouse cap"]);
  assert.equal(mouse.finalUnitPrice, 1100);
  // A product no rule names gets only all-product rules (none here): price unchanged.
  assert.equal(previewLine(P18, { productId: "01tdL00000CCCCCCCC", quantity: 1, listPrice: 50 }).steps.length, 0);
  // Net Unit Price before the formulas (after the org's standard discounts) feeds Net Unit Price rules.
  assert.equal(previewLine([{ id: "x", name: "x", formula: "Net Unit Price * 0.5", products: [] }], { productId: null, quantity: 1, listPrice: 100, netUnitPrice: 80 }).finalUnitPrice, 40);
});
