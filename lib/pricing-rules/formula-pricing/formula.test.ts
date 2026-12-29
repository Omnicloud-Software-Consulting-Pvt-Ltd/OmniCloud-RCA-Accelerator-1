/**
 * Formula-Based Pricing formulas. Run: `npx tsx --test lib/pricing-rules/formula-pricing/formula.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { displayFormula, evaluate, formulaFromWords, parseFormula, type ParsedFormula } from "./formula";

const ok = (s: string) => { const f = parseFormula(s); assert.ok(f.ok, `${s}: ${"error" in f ? f.error : ""}`); return f as ParsedFormula; };

test("plain names translate to Salesforce tags", () => {
  assert.equal(ok("List Price * 1.18").tags, "ListPrice * 1.18");
  assert.equal(ok("list price + ₹500").tags, "ListPrice + 500");
  assert.equal(ok("Unit Cost * (1 + 25%)").tags, "ItemUnitCost__std * (1 + 0.25)");
  assert.equal(ok("IF(Quantity >= 10, List Price * 0.9, List Price)").tags, "IF(LineItemQuantity >= 10, ListPrice * 0.9, ListPrice)");
  assert.equal(ok("MAX(List Price - 500, 0)").tags, "MAX(ListPrice - 500, 0)");
  assert.equal(ok("ListPrice * PricingTermCount").tags, "ListPrice * PricingTermCount");
  assert.deepEqual(ok("Net Unit Price - Discount Amount").variables, ["NetUnitPrice", "ItemDiscountAmount"]);
});

test("brackets kept where they matter", () => {
  assert.equal(ok("(List Price + 100) * 2").tags, "(ListPrice + 100) * 2");
  assert.equal(ok("List Price - (100 - 50)").tags, "ListPrice - (100 - 50)");
  assert.equal(ok("List Price * 2 + 100").tags, "ListPrice * 2 + 100");
});

test("errors in plain words", () => {
  const bad = (s: string, r: RegExp) => { const f = parseFormula(s); assert.equal(f.ok, false); assert.match((f as { error: string }).error, r); };
  bad("", /Enter a formula/);
  bad("List Price * Weight", /"Weight" isn't a value/);
  bad("List Price * (2", /bracket/);
  bad("IF(Quantity > 5, 1)", /IF takes 3/);
  bad("Quantity > 5", /yes\/no/);
  bad("List Price * ", /ends too early/);
});

test("evaluate on sample or given values", () => {
  assert.equal(evaluate(ok("List Price * 1.18"), { ListPrice: 1000 }), 1180);
  const q = ok("IF(Quantity >= 10, List Price * 0.9, List Price)");
  assert.equal(evaluate(q, { ListPrice: 1000, LineItemQuantity: 10 }), 900);
  assert.equal(evaluate(q, { ListPrice: 1000, LineItemQuantity: 9 }), 1000);
  assert.equal(evaluate(ok("ROUND(List Price / 3, 2)"), { ListPrice: 100 }), 33.33);
  assert.equal(evaluate(ok("MAX(List Price - 1500, 0)"), { ListPrice: 1000 }), 0);
});

test("sentences → formulas", () => {
  assert.deepEqual(formulaFromWords("18% markup on list price")?.formula, "List Price * 1.18");
  assert.deepEqual(formulaFromWords("10% off when quantity is at least 5")?.formula, "IF(Quantity >= 5, List Price * 0.9, List Price)");
  assert.deepEqual(formulaFromWords("cost plus 25%")?.formula, "Unit Cost * 1.25");
  assert.deepEqual(formulaFromWords("add ₹500 surcharge")?.formula, "List Price + 500");
  assert.deepEqual(formulaFromWords("₹200 off")?.formula, "MAX(List Price - 200, 0)");
  assert.equal(formulaFromWords("make it nice"), null);
  // Every generated formula parses.
  for (const s of ["18% markup", "10% off when quantity over 3", "cost plus 25%", "add 500", "200 off", "times 2"]) ok(formulaFromWords(s)!.formula);
});

test("display form", () => {
  assert.equal(displayFormula("IF(LineItemQuantity >= 10, ListPrice * 0.9, ListPrice)"), "IF(Quantity >= 10, List Price * 0.9, List Price)");
});
