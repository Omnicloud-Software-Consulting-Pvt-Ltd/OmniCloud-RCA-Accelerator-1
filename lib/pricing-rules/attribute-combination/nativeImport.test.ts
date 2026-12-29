/**
 * Importing Salesforce's native attribute adjustments as editable rules.
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/nativeImport.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { importNativeRows, nativeAdjustment } from "./nativeImport";
import { computeChangeSummary } from "./existing";
import { generateArtifacts } from "./generate";
import { calculate } from "./engine";

const ATTRS = [
  { name: "Storage", attributeDefinitionId: "0tjA00000000001AAA", values: ["SSD 256GB", "SSD 512GB", "SSD 1TB"] },
  { name: "Memory", attributeDefinitionId: "0tjA00000000002AAA", values: ["RAM 8GB", "RAM 16GB"] },
];

test("Salesforce signs: positive = discount, negative = charge, Override = price", () => {
  assert.deepEqual(nativeAdjustment("Percentage", 10), { direction: "discount", method: "percent", value: 10 });
  assert.deepEqual(nativeAdjustment("Percentage", -15), { direction: "charge", method: "percent", value: 15 });
  assert.deepEqual(nativeAdjustment("Amount", -25), { direction: "charge", method: "amount", value: 25 });
  assert.deepEqual(nativeAdjustment("Override", 900), { direction: "charge", method: "override", value: 900 });
  assert.equal(nativeAdjustment("Amount", 0), null);
  assert.equal(nativeAdjustment(null, 5), null);
});

test("native rows become AND rules on the product's real attribute values; unknown attributes/values are skipped", () => {
  const r = importNativeRows([
    { ruleId: "1aaA00000000001", adjustmentType: "Percentage", adjustmentValue: 10, conditions: [{ attribute: "Storage", attributeDefinitionId: "0tjA00000000001", operator: "equals", value: "ssd 256gb" }, { attribute: "Memory", attributeDefinitionId: null, operator: "equals", value: "RAM 8GB" }] },
    { ruleId: "1aaA00000000002", adjustmentType: "Amount", adjustmentValue: -25, conditions: [{ attribute: "Storage", attributeDefinitionId: null, operator: "equals", value: "SSD 1TB" }] },
    { ruleId: "1aaA00000000003", adjustmentType: "Amount", adjustmentValue: -5, conditions: [{ attribute: "Colour", attributeDefinitionId: null, operator: "equals", value: "Red" }] },
    { ruleId: "1aaA00000000004", adjustmentType: "Amount", adjustmentValue: -5, conditions: [{ attribute: "Storage", attributeDefinitionId: null, operator: "equals", value: "SSD 2TB" }] },
  ], ATTRS);
  assert.equal(r.calculationMode, "priority");
  assert.equal(r.rules.length, 2);
  assert.deepEqual(r.rules[0].conditions.map(c => c.kind === "attribute" ? c.values[0] : ""), ["SSD 256GB", "RAM 8GB"]);
  assert.deepEqual(r.rules[0].adjustment, { direction: "discount", method: "percent", value: 10 });
  assert.deepEqual(r.rules[1].adjustment, { direction: "charge", method: "amount", value: 25 });
  assert.equal(r.skipped.length, 2);
  assert.ok(new Set(r.rules.map(x => x.id)).size === 2 && r.rules.every(x => /^[A-Za-z0-9_\-]{1,64}$/.test(x.id)));
});

test("imported rules price like Salesforce (one matching combination) and edits show in the change summary", () => {
  const { rules } = importNativeRows([
    { ruleId: "1aaA00000000001", adjustmentType: "Percentage", adjustmentValue: 10, conditions: [{ attribute: "Storage", attributeDefinitionId: null, operator: "equals", value: "SSD 256GB" }] },
    { ruleId: "1aaA00000000002", adjustmentType: "Percentage", adjustmentValue: -15, conditions: [{ attribute: "Storage", attributeDefinitionId: null, operator: "equals", value: "SSD 512GB" }] },
  ], ATTRS);
  const a = generateArtifacts({ procedureName: "P", productId: "01tA0000000LAP", productName: "Laptop", rules, version: 1 });
  const price = (storage: string) => calculate({ expressionSet: a.expressionSet, lookupTables: a.lookupTables, calculationMode: "priority", ctx: { basePrice: 1000, quantity: 1, quoteQuantity: 1, lineDiscountPercent: 0, attributesById: {}, attributesByName: { storage } } }).finalUnitPrice;
  assert.equal(price("SSD 256GB"), 900);
  assert.equal(price("SSD 512GB"), 1150);

  // The user edits 512 GB to +20% and removes 256 GB.
  const edited = [{ ...rules[1], adjustment: { direction: "charge" as const, method: "percent" as const, value: 20 } }];
  const s = computeChangeSummary(rules, edited);
  assert.equal(s.updated.length, 1);
  assert.equal(s.removed.length, 1);
});
