/**
 * Override adjustments (set the unit price) and product-only prompts.
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/override.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { parseIntentsWithRules } from "./intent";
import { resolveIntent, validateRules } from "./validate";
import { generateArtifacts } from "./generate";
import { calculate } from "./engine";
import { adjustmentText } from "./expression";
import { parseRules } from "./schema";
import { planNativePublish } from "./native";
import type { CalculationMode, ProcedureVersion, RuleSpec } from "./types";

const attr = (name: string, id: string, values: string[]): DiscoveredAttribute => ({ name, label: name, dataType: "Picklist", isPriceImpacting: true, values: values.map(v => ({ value: v, label: v })), attributeDefinitionId: id });
const ATTRS = [attr("Storage", "0tjA00000000001", ["SSD 256GB", "SSD 512GB"]), attr("Memory", "0tjA00000000002", ["RAM 8GB", "RAM 16GB"])];
const rules = (prompt: string): RuleSpec[] => parseIntentsWithRules(prompt, ATTRS, "Laptop").map((it, i) => resolveIntent(it, ATTRS, (i + 1) * 10).rule!).filter(Boolean);
const price = (rs: RuleSpec[], mode: CalculationMode, attrs: Record<string, string>, base = 1049) => {
  const a = generateArtifacts({ procedureName: "P", productId: "01tA0000000LAP", productName: "Laptop", rules: rs, version: 1 });
  return calculate({ expressionSet: a.expressionSet, lookupTables: a.lookupTables, calculationMode: mode, ctx: { basePrice: base, quantity: 1, quoteQuantity: 1, lineDiscountPercent: 0, attributesById: {}, attributesByName: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), v])) } });
};

test("a prompt that only names the product produces no rules (the app then lists the attributes to price)", () => {
  assert.deepEqual(parseIntentsWithRules("Create attribute based pricing procedure for Laptop", ATTRS, "Laptop"), []);
  assert.deepEqual(parseIntentsWithRules("Create attribute basing pricing procedure for this particular product Laptop.", ATTRS, "Laptop"), []);
});

test("'override the price to ₹900' becomes an override rule", () => {
  const [r] = rules("For Laptop with RAM 8GB, override the price to ₹900.");
  assert.deepEqual(r.adjustment, { direction: "charge", method: "override", value: 900 });
  assert.equal(adjustmentText(r.adjustment, "₹"), "= ₹900");
  assert.ok(validateRules([r], { attributes: ATTRS, calculationMode: "sequential", productId: "01tA0000000LAP", basePrice: 1049 }).ok);
  assert.equal(parseRules([r])[0].adjustment.method, "override", "the schema accepts override");
});

test("engine: an override sets the running price; later rules apply to it in sequential mode", () => {
  const rs = rules("For Laptop with RAM 8GB, override the price to ₹900. If storage is SSD 256GB, add 10%.");
  const b = price(rs, "sequential", { Memory: "RAM 8GB", Storage: "SSD 256GB" });
  assert.equal(b.components[0].amount, -149);
  assert.equal(b.finalUnitPrice, 990); // 900 + 10%
  assert.equal(price(rs, "priority", { Memory: "RAM 8GB", Storage: "SSD 256GB" }).finalUnitPrice, 900);
});

test("native publish: an override combination is an exact Salesforce Override row (the price), not a negated discount", () => {
  const rs = rules("For Laptop with RAM 8GB, override the price to ₹900. If storage is SSD 256GB, add 10%.");
  const a = generateArtifacts({ procedureName: "P", productId: "01tA0000000LAP", productName: "Laptop", rules: rs, version: 1 });
  const version = { version: 1, createdAt: "", createdBy: null, rules: rs, calculationMode: "sequential", expressionSet: a.expressionSet, lookupTables: a.lookupTables, validation: {} as never, changeSummary: {} as never } as ProcedureVersion;
  const plan = planNativePublish({ version, referenceListPrice: 1049, attributes: [
    { name: "Storage", definitionId: "0tjA00000000001", productAttributeDefinitionId: "0v7A1", isPriceImpacting: true, values: ["SSD 256GB", "SSD 512GB"] },
    { name: "Memory", definitionId: "0tjA00000000002", productAttributeDefinitionId: "0v7A2", isPriceImpacting: true, values: ["RAM 8GB", "RAM 16GB"] },
  ] });
  const row = plan.rows.find(r => r.selections.some(s => s.value === "RAM 8GB") && r.selections.some(s => s.value === "SSD 256GB"))!;
  assert.deepEqual([row.adjustmentType, row.adjustmentValue, row.approximate], ["Override", 990, false]);
  const only8 = plan.rows.find(r => r.selections.some(s => s.value === "RAM 8GB") && r.selections.some(s => s.value === "SSD 512GB"))!;
  assert.deepEqual([only8.adjustmentType, only8.adjustmentValue], ["Override", 900]);
});
