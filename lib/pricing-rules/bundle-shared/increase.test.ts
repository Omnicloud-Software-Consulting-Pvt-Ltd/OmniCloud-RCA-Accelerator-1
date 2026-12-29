import test from "node:test";
import assert from "node:assert/strict";
import { componentPrice, describeAdjustment, extractWithRules, validateAdjustments } from "./bundle";

test("prompt rules read increases as negative values", () => {
  const x = extractWithRules("For the Laptop Max Bundle: LM Laptop 10% increase, LM Laptop Bag ₹50 more, LM Wireless Mouse priced at ₹120, LM Keyboard 5% off, LM Stand ₹30 off");
  assert.equal(x.bundleName, "Laptop Max Bundle");
  assert.deepEqual(x.items.map(i => [i.name, i.kind, i.value]), [
    ["LM Laptop", "Percentage", -10], ["LM Laptop Bag", "Amount", -50], ["LM Wireless Mouse", "Override", 120], ["LM Keyboard", "Percentage", 5], ["LM Stand", "Amount", 30],
  ]);
});

test("increase prices and labels", () => {
  assert.equal(componentPrice(1000, { kind: "Percentage", value: -10 }), 1100);
  assert.equal(componentPrice(200, { kind: "Amount", value: -50 }), 250);
  assert.equal(describeAdjustment({ kind: "Amount", value: -50 }, "₹"), "₹50 increase");
  assert.equal(describeAdjustment({ kind: "Percentage", value: 10 }), "10% off");
  assert.match(validateAdjustments([{ productId: "a", productName: "A", kind: "Amount", value: -20 }])[0], /Price Override/);
  assert.match(validateAdjustments([{ productId: "a", productName: "A", kind: "Percentage", value: -10 }])[0], /Price Override/);
  assert.equal(validateAdjustments([{ productId: "a", productName: "A", kind: "Override", value: -1 }]).length, 1);
});
