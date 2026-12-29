/**
 * Every Salesforce attribute data type in native publishing: the typed condition value field, and free-entry attributes
 * (text/number/date…, no picklist) published for the values the rules name.
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/dataTypes.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { conditionValueFields } from "./checkbox";
import { generateArtifacts } from "./generate";
import { planNativePublish } from "./native";
import type { ProcedureVersion, RuleSpec } from "./types";

test("condition value field per data type", () => {
  assert.deepEqual(conditionValueFields("Number", "15"), { DoubleValue: 15 });
  assert.deepEqual(conditionValueFields("Currency", "1,500"), { DoubleValue: 1500 });
  assert.deepEqual(conditionValueFields("Percent", "30%"), { DoubleValue: 30 });
  assert.deepEqual(conditionValueFields("Date", "2026-12-25"), { DateValue: "2026-12-25" });
  assert.deepEqual(conditionValueFields("Datetime", "2026-12-25T10:00:00Z"), { DateTimeValue: "2026-12-25T10:00:00.000Z" });
  assert.deepEqual(conditionValueFields("Text", "Gold"), { StringValue: "Gold" });
  // A value that isn't of the type stays text, so Salesforce reports the mismatch.
  assert.deepEqual(conditionValueFields("Number", "large"), { StringValue: "large" });
  assert.deepEqual(conditionValueFields("Date", "Christmas"), { StringValue: "Christmas" });
});

const rule = (id: string, attributeName: string, definitionId: string, value: string, adj: RuleSpec["adjustment"], seq: number): RuleSpec => ({
  id, sequence: seq, label: `${attributeName} ${value}`, logic: "AND", sourceText: "",
  conditions: [{ kind: "attribute", attributeName, attributeDefinitionId: definitionId, operator: "eq", values: [value] }],
  adjustment: adj,
});

test("free-entry attributes are published for the values the rules name, with a warning", () => {
  const rs = [
    rule("r1", "Color", "0tjA00000000001", "Blue", { direction: "charge", method: "percent", value: 10 }, 10),
    rule("r2", "Engraving", "0tjA00000000002", "Gold", { direction: "charge", method: "percent", value: 5 }, 20),
  ];
  const a = generateArtifacts({ procedureName: "P", productId: "01tA0000000KIT", productName: "Kit", rules: rs, version: 1 });
  const version = { version: 1, createdAt: "", createdBy: null, rules: rs, calculationMode: "sequential", expressionSet: a.expressionSet, lookupTables: a.lookupTables, validation: {} as never, changeSummary: {} as never } as ProcedureVersion;
  const plan = planNativePublish({ version, referenceListPrice: 1000, attributes: [
    { name: "Color", definitionId: "0tjA00000000001", productAttributeDefinitionId: "0v7A1", isPriceImpacting: true, values: ["Red", "Blue"] },
    { name: "Engraving", definitionId: "0tjA00000000002", productAttributeDefinitionId: "0v7A2", isPriceImpacting: true, values: [] },
  ] });
  assert.equal(plan.ok, true, plan.blockers.join(" | "));
  // Red+Gold (+5%) and Blue+Gold (+15.5%); no row for an engraving the rules don't name.
  const rows = plan.rows.map(r => [r.selections.map(s => s.value).join("+"), r.adjustmentType, r.priceChange]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  assert.deepEqual(rows, [["Blue+Gold", "Percentage", 15.5], ["Red+Gold", "Percentage", 5]]);
  assert.ok(plan.warnings.some(w => /Engraving \(Gold\) has no fixed list of values/.test(w)));
});

test("a free-entry attribute only used with 'is not' can't be published", () => {
  const r = rule("r1", "Engraving", "0tjA00000000002", "Gold", { direction: "charge", method: "amount", value: 5 }, 10);
  r.conditions = [{ ...r.conditions[0], operator: "neq" } as RuleSpec["conditions"][number]];
  const a = generateArtifacts({ procedureName: "P", productId: "01tA0000000KIT", productName: "Kit", rules: [r], version: 1 });
  const version = { version: 1, createdAt: "", createdBy: null, rules: [r], calculationMode: "sequential", expressionSet: a.expressionSet, lookupTables: a.lookupTables, validation: {} as never, changeSummary: {} as never } as ProcedureVersion;
  const plan = planNativePublish({ version, referenceListPrice: 1000, attributes: [{ name: "Engraving", definitionId: "0tjA00000000002", productAttributeDefinitionId: "0v7A2", isPriceImpacting: true, values: [] }] });
  assert.equal(plan.ok, false);
  assert.match(plan.blockers.join(" "), /no fixed list of values/);
});

test("only picklists keep discovered values; checkboxes get true/false; free-entry types get none", async () => {
  const { normalizeAttributeValues } = await import("./checkbox");
  const a = (name: string, dataType: string, values: string[]) => ({ name, label: name, dataType, isPriceImpacting: true, values: values.map(v => ({ value: v, label: v })), source: "DIRECT" as const, attributeDefinitionId: undefined, productAttributeDefinitionId: null, isActive: true, isRequired: false, defaultValue: null });
  // Free-entry attributes come back from discovery with junk "values" (their AttributeAdjustmentCondition records).
  const out = normalizeAttributeValues([a("Color", "Picklist", ["Red", "Blue"]), a("Gift", "Checkbox", []), a("Size", "Number", ["AAC-1", "AAC-2"]), a("Ship", "Date", ["AAC-3"]), a("Engraving", "Text", ["AAC-4"])]);
  assert.deepEqual(out.map(x => [x.name, x.values.map(v => v.value)]), [["Color", ["Red", "Blue"]], ["Gift", ["true", "false"]], ["Size", []], ["Ship", []], ["Engraving", []]]);
});

test("values match the way Salesforce stores typed attributes on quote lines", async () => {
  const { normalizeValue } = await import("./expression");
  assert.equal(normalizeValue("15.0"), normalizeValue("15"));
  assert.equal(normalizeValue("500.0"), normalizeValue("500"));
  assert.equal(normalizeValue("2026-12-25T10:00:00.000Z"), normalizeValue("2026-12-25T10:00:00Z"));
  assert.equal(normalizeValue("2026-12-25"), normalizeValue("2026-12-25 "));
  assert.equal(normalizeValue("256 GB"), normalizeValue("256GB"));
  assert.notEqual(normalizeValue("15.5"), normalizeValue("15"));
});

test("an override with a bare number (no currency symbol) is read", async () => {
  const { parseAdjustment } = await import("./intent");
  for (const c of ["If Gift Wrap is checked, override the price to 1500", "If Gift Wrap is checked, set the price to 1,500", "If Gift Wrap is checked, price it at 1500"]) {
    const a = parseAdjustment(c, false);
    assert.deepEqual([a.method, a.value, a.problems], ["override", 1500, []], c);
  }
});
