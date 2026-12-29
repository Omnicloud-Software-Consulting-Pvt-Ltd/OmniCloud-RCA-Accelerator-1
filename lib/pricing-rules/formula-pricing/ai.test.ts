import test from "node:test";
import assert from "node:assert/strict";
import { FORMULA_SYSTEM_PROMPT, bandsToFormula, extractFormulasWithoutAi, normalizeExtraction, quantityBand } from "./ai";
import { evaluate, parseFormula } from "./formula";

test("normalizeExtraction keeps valid entries in order, drops empty and duplicate ones, strips currency symbols", () => {
  const r = normalizeExtraction({
    formulas: [
      { name: "Monitor markup", formula: "MAX(List Price * 1.12, ₹150)", products: ["Monitor", "Monitor"], appliesToAll: false, meaning: "12% markup, never below 150" },
      { name: "dup", formula: "MAX(List Price * 1.12, ₹150)", products: ["Monitor"] },
      { name: "empty", formula: "  ", products: [] },
      { name: "Bulk", formula: "IF(Quantity >= 20, Net Unit Price * 0.97, Net Unit Price)", products: [], appliesToAll: true, meaning: "3% off from 20" },
      "junk",
    ],
    notes: ["assumed rupees"], unsupported: ["customer-specific price"],
  });
  assert.equal(r.formulas.length, 2);
  assert.deepEqual(r.formulas.map(f => f.name), ["Monitor markup", "Bulk"]);
  assert.equal(r.formulas[0].formula, "MAX(List Price * 1.12, 150)");
  assert.deepEqual(r.formulas[0].products, ["Monitor"]);
  assert.equal(r.formulas[0].appliesToAll, false);
  assert.equal(r.formulas[1].appliesToAll, true);
  assert.deepEqual(r.notes, ["assumed rupees"]);
  assert.deepEqual(r.unsupported, ["customer-specific price"]);
  for (const f of r.formulas) assert.ok(parseFormula(f.formula).ok, f.formula);
});

test("a rule with no product that the AI says is NOT for all products is never treated as 'all products'", () => {
  const r = normalizeExtraction({ formulas: [{ name: "x", formula: "List Price * 1.1", products: [], appliesToAll: false }] });
  assert.equal(r.formulas[0].appliesToAll, false);
});

test("without an AI key: one rule per sentence, product captured after 'for', unreadable sentences reported", () => {
  const r = extractFormulasWithoutAi("18% markup for Monitor. 10% off when quantity is at least 5. Make it cheaper for loyal customers.");
  assert.equal(r.source, "rules");
  assert.equal(r.formulas.length, 2);
  assert.equal(r.formulas[0].formula, "List Price * 1.18");
  assert.deepEqual(r.formulas[0].products, ["Monitor"]);
  assert.equal(r.formulas[1].formula, "IF(Quantity >= 5, List Price * 0.9, List Price)");
  // No product named and "all products" not said → the user must pick products; never silently every product.
  assert.equal(r.formulas[1].appliesToAll, false);
  assert.deepEqual(r.formulas[1].products, []);
  assert.equal(r.unsupported.length, 1);
  assert.match(r.unsupported[0], /loyal customers/);
});

test("without an AI key: 'For <product>:' quantity bands become ONE nested-IF rule for that product", () => {
  const r = extractFormulasWithoutAi("For Northwind 27in 4K Monitor: when quantity is 10 or more give 15% off the list price; when quantity is 5 to 9 take Rs 1,000 off each unit; below 5 keep the list price.");
  assert.equal(r.formulas.length, 1, JSON.stringify(r));
  const f = r.formulas[0];
  assert.deepEqual(f.products, ["Northwind 27in 4K Monitor"]);
  assert.equal(f.appliesToAll, false);
  assert.equal(f.formula, "IF(Quantity >= 10, List Price * 0.85, IF(Quantity >= 5, MAX(List Price - 1000, 0), List Price))");
  assert.deepEqual(r.unsupported, []);
  const parsed = parseFormula(f.formula);
  assert.ok(parsed.ok);
  const at = (q: number) => evaluate(parsed, { ListPrice: 18000, LineItemQuantity: q });
  assert.equal(at(3), 18000); assert.equal(at(5), 17000); assert.equal(at(9), 17000); assert.equal(at(10), 15300);
});

test("without an AI key: other band wordings, 'otherwise', 'all products', and gaps reported", () => {
  const a = extractFormulasWithoutAi("On the Desk Lamp - 20 units or more: 10% off. Otherwise keep the list price.");
  assert.equal(a.formulas.length, 1);
  assert.deepEqual(a.formulas[0].products, ["Desk Lamp"]);
  assert.equal(a.formulas[0].formula, "IF(Quantity >= 20, List Price * 0.9, List Price)");
  const b = extractFormulasWithoutAi("For all products: over 50 units take 8% off; between 10 and 30 units take 3% off");
  assert.equal(b.formulas.length, 1);
  assert.equal(b.formulas[0].appliesToAll, true);
  assert.equal(b.formulas[0].formula, "IF(Quantity > 50, List Price * 0.92, IF(Quantity >= 10, List Price * 0.97, List Price))");
  assert.ok(b.notes.some(n => /aren't covered/.test(n)), JSON.stringify(b.notes));
  const c = extractFormulasWithoutAi("For Cable Kit: 2 to 4 units sell at 450");
  assert.equal(c.formulas[0].formula, "IF(Quantity > 4, List Price, IF(Quantity >= 2, 450, List Price))");
});

test("quantityBand reads common wordings and ignores percentages", () => {
  assert.deepEqual(quantityBand("quantity is 10 or more")?.lo, 10);
  assert.deepEqual([quantityBand("5 to 9 units")?.lo, quantityBand("5 to 9 units")?.hi], [5, 9]);
  assert.equal(quantityBand("below 5")?.hi, 5);
  assert.equal(quantityBand("below 5")?.hiInc, false);
  assert.equal(quantityBand("otherwise")?.otherwise, true);
  assert.equal(quantityBand("10% to 20% markup"), null);
  assert.equal(bandsToFormula([]).formula, "List Price");
});

test("the AI instructions list exactly the card's values and functions", () => {
  for (const v of ["List Price", "Net Unit Price", "Quantity", "Unit Cost", "Discount Percent"]) assert.match(FORMULA_SYSTEM_PROMPT, new RegExp(`- ${v}:`));
  assert.match(FORMULA_SYSTEM_PROMPT, /IF, MIN, MAX, ROUND, ABS/);
});

test("without an AI key: caps, floors, per-unit add-ons, rounding, chaining and unsupported context", () => {
  const one = (p: string) => extractFormulasWithoutAi(p);
  const cases: [string, string, string][] = [
    ["For Northwind USB-C Dock: 20% markup but never more than 7,500.", "MIN(List Price * 1.2, 7500)", "Northwind USB-C Dock"],
    ["For Northwind Ergonomic Chair: 30% off but never below 9,000.", "MAX(List Price * 0.7, 9000)", "Northwind Ergonomic Chair"],
    ["For Northwind Standing Desk: add Rs 1,500 per unit for assembly.", "List Price + 1500", "Northwind Standing Desk"],
    ["For Northwind Desk Lamp: 7% markup, rounded to whole rupees.", "ROUND(List Price * 1.07, 0)", "Northwind Desk Lamp"],
    ["For Desk Lamp: 7% markup rounded to the nearest 10", "ROUND(List Price * 1.07 / 10, 0) * 10", "Desk Lamp"],
    ["For Northwind Ergonomic Chair: when quantity is 4 or more take a further 5% off on top of the earlier price.", "IF(Quantity >= 4, Net Unit Price * 0.95, Net Unit Price)", "Northwind Ergonomic Chair"],
    ["For Northwind Webcam Pro: 15% discount at list price.", "List Price * 0.85", "Northwind Webcam Pro"],
    ["For Northwind Standing Desk: 8% off at least 3 units but never below 22,000.", "IF(Quantity >= 3, MAX(List Price * 0.92, 22000), List Price)", "Northwind Standing Desk"],
  ];
  for (const [prompt, formula, product] of cases) {
    const r = one(prompt);
    assert.equal(r.formulas.length, 1, prompt + " → " + JSON.stringify(r));
    assert.equal(r.formulas[0].formula, formula, prompt);
    assert.deepEqual(r.formulas[0].products, [product], prompt);
    assert.ok(parseFormula(formula).ok, formula);
  }
  const mumbai = one("10% off for customers in Mumbai.");
  assert.equal(mumbai.formulas.length, 0);
  assert.match(mumbai.unsupported[0], /customers/);
  const down = one("For Northwind Desk Lamp: 5% markup rounded down.");
  assert.equal(down.formulas.length, 0);
  assert.match(down.unsupported[0], /rounding down/);
});

test("rule names start with the product; Amounts lists every percentage in nested formulas", async () => {
  const r = extractFormulasWithoutAi("For Northwind Webcam Pro: add a 12% markup.");
  assert.equal(r.formulas[0].name, "Northwind Webcam Pro: add a 12% markup");
  const { describeFormula } = await import("./analysis");
  const d = describeFormula("IF(Quantity >= 10, List Price * 0.85, IF(Quantity >= 5, MAX(List Price - 1000, 0), List Price))");
  assert.deepEqual(d.percents, [-15]);
  assert.deepEqual(d.amounts, [1000]);
  assert.deepEqual(describeFormula("List Price * 1.12").percents, [12]);
});

test("termUnitWarning flags month-style Subscription Term thresholds on yearly products only", async () => {
  const { termUnitWarning } = await import("./ai");
  assert.match(termUnitWarning("IF(Subscription Term >= 36, List Price * 0.9, List Price)", "Northwind Cloud Backup", "Annual") ?? "", /counted in years.*Subscription Term >= 3/);
  assert.equal(termUnitWarning("IF(Subscription Term >= 3, List Price * 0.9, List Price)", "Backup", "Annual"), null);
  assert.equal(termUnitWarning("IF(Subscription Term >= 36, List Price * 0.9, List Price)", "API Access", "Months"), null);
  assert.equal(termUnitWarning("IF(Quantity >= 36, List Price * 0.9, List Price)", "Backup", "Annual"), null);
});
