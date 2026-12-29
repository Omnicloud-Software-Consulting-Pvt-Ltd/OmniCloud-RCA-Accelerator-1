/**
 * Native publish planning: rules → one Salesforce attribute adjustment row per price-changing combination.
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/native.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateArtifacts } from "./generate";
import { planNativePublish, type NativeAttributeInput } from "./native";
import type { CalculationMode, ProcedureVersion, RuleSpec } from "./types";

const STORAGE = "0tjA00000000001";
const MEMORY = "0tjA00000000002";
const attrs = (overrides: Partial<Record<string, Partial<NativeAttributeInput>>> = {}): NativeAttributeInput[] => [
  { name: "Storage", definitionId: STORAGE, productAttributeDefinitionId: "0v7A00000000001", isPriceImpacting: false, values: ["SSD 256GB", "SSD 512GB", "SSD 1TB"], ...overrides.Storage },
  { name: "Memory", definitionId: MEMORY, productAttributeDefinitionId: "0v7A00000000002", isPriceImpacting: false, values: ["RAM 8GB", "RAM 16GB"], ...overrides.Memory },
  { name: "Processor", definitionId: "0tjA00000000003", productAttributeDefinitionId: "0v7A00000000003", isPriceImpacting: true, values: ["i5", "i7"], ...overrides.Processor },
];
const rule = (id: string, seq: number, attributeName: string, defId: string, value: string, adj: RuleSpec["adjustment"], extra: Partial<RuleSpec> = {}): RuleSpec => ({
  id, sequence: seq, label: `${attributeName} ${value}`, logic: "AND", conditions: [{ kind: "attribute", attributeName, attributeDefinitionId: defId, operator: "eq", values: [value] }], adjustment: adj, sourceText: null, ...extra,
});
const version = (rules: RuleSpec[], mode: CalculationMode = "sequential"): ProcedureVersion => {
  const a = generateArtifacts({ procedureName: "Laptop Combo", productId: "01tA00000000001", productName: "Laptop", rules, version: 1 });
  return { version: 1, createdAt: "", createdBy: null, rules, calculationMode: mode, expressionSet: a.expressionSet, lookupTables: a.lookupTables, validation: { ok: true, issues: [] } as never, changeSummary: { added: [], updated: [], retained: [], removed: [] } as never };
};
const STORAGE_10 = rule("r1", 10, "Storage", STORAGE, "SSD 256GB", { direction: "charge", method: "percent", value: 10 });
const MEMORY_2000 = rule("r2", 20, "Memory", MEMORY, "RAM 16GB", { direction: "charge", method: "amount", value: 2000 });

test("price-impacting flags become exactly the rule attributes; only price-changing combinations get a row", () => {
  const p = planNativePublish({ version: version([STORAGE_10, MEMORY_2000]), attributes: attrs(), referenceListPrice: 1049 });
  assert.equal(p.ok, true, p.blockers.join(" "));
  assert.deepEqual(p.flagChanges.map(f => [f.attributeName, f.to]), [["Storage", true], ["Memory", true], ["Processor", false]]);
  assert.equal(p.combinationsChecked, 6);
  // 256GB (×2 memory) + 16GB with the other two storages = 4 rows; 512GB/1TB with 8GB change nothing.
  assert.equal(p.rows.length, 4);
  for (const r of p.rows) assert.deepEqual(r.selections.map(x => x.attributeName), ["Memory", "Storage"], "every row pins every price-impacting attribute");
  const at = (mem: string, sto: string) => p.rows.find(r => r.selections[0].value === mem && r.selections[1].value === sto);
  assert.deepEqual([at("RAM 8GB", "SSD 256GB")!.adjustmentType, at("RAM 8GB", "SSD 256GB")!.priceChange], ["Percentage", 10]);
  assert.deepEqual([at("RAM 16GB", "SSD 512GB")!.adjustmentType, at("RAM 16GB", "SSD 512GB")!.priceChange], ["Amount", 2000]);
  // The user's quote: 1,049 + 10% (104.90) + 2,000 = 3,153.90, stored as one fixed amount of 2,104.90.
  const both = at("RAM 16GB", "SSD 256GB")!;
  assert.deepEqual([both.adjustmentType, both.priceChange, both.approximate], ["Amount", 2104.9, true]);
  assert.equal(both.adjustmentValue, -2104.9, "Salesforce stores a charge as a negative (discount) value");
  assert.match(p.warnings.join(" "), /list price 1049/);
  assert.match(p.warnings.join(" "), /Processor will stop being price-impacting/);
});

test("percent-only combinations stay exact: sequential compounds, additive sums, discounts are negative", () => {
  const disc = rule("r3", 20, "Memory", MEMORY, "RAM 16GB", { direction: "discount", method: "percent", value: 5 });
  const seq = planNativePublish({ version: version([STORAGE_10, disc], "sequential"), attributes: attrs(), referenceListPrice: null });
  const add = planNativePublish({ version: version([STORAGE_10, disc], "additive"), attributes: attrs(), referenceListPrice: null });
  const pick = (p: typeof seq) => p.rows.find(r => r.selections.every(s => s.value === "RAM 16GB" || s.value === "SSD 256GB"))!;
  assert.equal(pick(seq).priceChange, 4.5); // 1.10 × 0.95 = 1.045
  assert.equal(pick(add).priceChange, 5); // +10 − 5
  assert.equal(seq.rows.find(r => r.selections.some(s => s.value === "SSD 512GB"))!.priceChange, -5);
  assert.equal(seq.ok, true, "percent-only needs no list price");
});

test("priority mode uses only the first matching rule", () => {
  const p = planNativePublish({ version: version([STORAGE_10, MEMORY_2000], "priority"), attributes: attrs(), referenceListPrice: 1049 });
  const both = p.rows.find(r => r.selections.every(s => s.value === "RAM 16GB" || s.value === "SSD 256GB"))!;
  assert.deepEqual([both.adjustmentType, both.priceChange, both.approximate], ["Percentage", 10, false]);
});

test("blocked: quantity conditions, inherited attributes whose flag must change, missing list price for mixed rules", () => {
  const qty = { ...STORAGE_10, conditions: [...STORAGE_10.conditions, { kind: "quantity" as const, operator: "gt" as const, value: 10, scope: "line" as const }] };
  assert.match(planNativePublish({ version: version([qty]), attributes: attrs(), referenceListPrice: 1 }).blockers.join(" "), /can't check quantity/);
  const inherited = planNativePublish({ version: version([STORAGE_10]), attributes: attrs({ Storage: { productAttributeDefinitionId: null } }), referenceListPrice: 1 });
  assert.match(inherited.blockers.join(" "), /inherited from the product classification/);
  assert.match(planNativePublish({ version: version([STORAGE_10, MEMORY_2000]), attributes: attrs(), referenceListPrice: null }).blockers.join(" "), /need the product's list price/);
});

test("no flag change when the rule attributes are already exactly the price-impacting ones", () => {
  const p = planNativePublish({ version: version([STORAGE_10]), attributes: attrs({ Storage: { isPriceImpacting: true }, Processor: { isPriceImpacting: false } }), referenceListPrice: 1 });
  assert.deepEqual(p.flagChanges, []);
  assert.equal(p.rows.length, 1);
  assert.deepEqual(p.rows[0].selections, [{ attributeName: "Storage", definitionId: STORAGE, value: "SSD 256GB" }]);
});
