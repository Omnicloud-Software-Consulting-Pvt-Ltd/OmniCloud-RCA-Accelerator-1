/**
 * Attribute-Based Pricing Procedure Combination: interpreter, validation, generation, engine, diff/merge, store.
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/attributeCombination.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { extractProductName, parseIntentsWithRules, sanitizeAiOutput, singularize, splitClauses } from "./intent";
import { resolveIntent, validateRules, type RuleIntent } from "./validate";
import { generateArtifacts } from "./generate";
import { calculate } from "./engine";
import { computeChangeSummary, diffRules, mergeRules, type RequestedRule } from "./existing";
import { conditionSignature, expressionText } from "./expression";
import { parseRules, SchemaError } from "./schema";
import { AbpcStore } from "./server/store";
import type { EvaluationContext, RuleSpec } from "./types";

const attr = (name: string, id: string, values: string[], extra: Partial<DiscoveredAttribute> = {}): DiscoveredAttribute => ({
  name, label: name, dataType: "Picklist", isPriceImpacting: true, values: values.map(v => ({ value: v, label: v })), attributeDefinitionId: id, ...extra,
});
const LAPTOP: DiscoveredAttribute[] = [
  attr("SSD", "0tjA000000000001", ["128 GB", "256 GB", "512 GB", "1 TB"]),
  attr("RAM", "0tjA000000000002", ["8 GB", "16 GB", "32 GB"]),
  attr("Processor", "0tjA000000000003", ["Intel i5", "Intel i7", "Intel i9"]),
];
const NO_256: DiscoveredAttribute[] = [attr("SSD", "0tjA000000000001", ["128 GB", "512 GB", "1 TB"]), LAPTOP[1], LAPTOP[2]];

function toRules(prompt: string, attrs = LAPTOP): { rules: RuleSpec[]; intents: RuleIntent[]; invalid: ReturnType<typeof resolveIntent>[] } {
  const intents = parseIntentsWithRules(prompt, attrs, "Laptop");
  const res = intents.map((it, i) => resolveIntent(it, attrs, (i + 1) * 10));
  return { intents, rules: res.filter(r => r.rule).map(r => r.rule!), invalid: res.filter(r => r.status === "invalid") };
}
const ctx = (o: Partial<EvaluationContext> & { attrs?: Record<string, string> }): EvaluationContext => ({
  basePrice: 50000, quantity: 1, quoteQuantity: o.quantity ?? 1, lineDiscountPercent: 0, attributesById: {},
  attributesByName: Object.fromEntries(Object.entries(o.attrs ?? {}).map(([k, v]) => [k.toLowerCase(), v])), ...o,
});
function build(rules: RuleSpec[], mode: "sequential" | "additive" | "priority" = "sequential") {
  const a = generateArtifacts({ procedureName: "Laptop Attribute Pricing Combination", productId: "01tA0000000000001", productName: "Laptop", rules, version: 1 });
  return { ...a, price: (c: EvaluationContext) => calculate({ expressionSet: a.expressionSet, lookupTables: a.lookupTables, calculationMode: mode, ctx: c }) };
}

/* ── Interpretation ── */

test("product name is read from the prompt, and plurals fall back to singular", () => {
  assert.equal(extractProductName("Create an attribute-based pricing configuration for Laptop. If SSD is 256 GB, apply an additional 10% charge."), "Laptop");
  assert.equal(extractProductName("For laptops with 512 GB SSD, apply a 5% discount."), "laptops");
  assert.equal(extractProductName("If Laptop has 512 GB SSD and 16 GB RAM, apply a 5% discount."), "Laptop");
  assert.equal(extractProductName("If it has 16 GB RAM, add ₹2,000"), null);
  assert.equal(extractProductName("For Studio Headphones: if Wireless is checked, add 1500."), "Studio Headphones");
  assert.equal(extractProductName("For the Laptop, if RAM is 16 GB add 200"), "Laptop");
  assert.equal(extractProductName("For Laptop Pro X1 when Storage is 1TB add 10%"), "Laptop Pro X1");
  assert.equal(singularize("laptops"), "laptop");
  assert.equal(singularize("batteries"), "battery");
});

test("clauses: sentences split, decimals and currency abbreviations don't", () => {
  assert.deepEqual(splitClauses("For Laptop with 16 GB RAM, add Rs. 2,000. For Laptop with Intel i7, apply a 5.5% discount."), ["For Laptop with 16 GB RAM, add ₹2,000", "For Laptop with Intel i7, apply a 5.5% discount"]);
});

test("Test 1: 'If SSD is 256 GB, apply an additional 10% charge' → one SSD == 256 GB +10% rule", () => {
  const { rules, invalid } = toRules("Create an attribute-based pricing configuration for Laptop. If SSD is 256 GB, apply an additional 10% charge.");
  assert.equal(invalid.length, 0);
  assert.equal(rules.length, 1, "the 'Create a configuration' sentence is not a rule");
  assert.deepEqual(rules[0].conditions, [{ kind: "attribute", attributeName: "SSD", attributeDefinitionId: "0tjA000000000001", operator: "eq", values: ["256 GB"] }]);
  assert.deepEqual(rules[0].adjustment, { direction: "charge", method: "percent", value: 10 });
});

test("blueprint example prompt → three rules with the right types (value-before-attribute, 'it has', currency)", () => {
  const { rules, invalid } = toRules("Create an attribute-based pricing configuration for Laptop. If the laptop has a 256 GB SSD, apply an additional 10% charge. If it has a 512 GB SSD, apply a 5% discount. If it has 16 GB RAM, apply an additional ₹2,000.");
  assert.equal(invalid.length, 0);
  assert.deepEqual(rules.map(r => expressionText(r.logic, r.conditions)), ['SSD == "256 GB"', 'SSD == "512 GB"', 'RAM == "16 GB"']);
  assert.deepEqual(rules.map(r => r.adjustment), [
    { direction: "charge", method: "percent", value: 10 },
    { direction: "discount", method: "percent", value: 5 },
    { direction: "charge", method: "amount", value: 2000 },
  ]);
});

test("Test 4: 2 TB SSD isn't a configured value → validation failure with the available values, and no rule", () => {
  const { rules, invalid } = toRules("For Laptop with 2 TB SSD, apply a 10% discount.");
  assert.equal(rules.length, 0);
  const issue = invalid[0].issues.find(i => i.area === "attribute")!;
  assert.match(issue.message, /2 TB SSD is not currently available/);
  assert.deepEqual(issue.availableValues, ["128 GB", "256 GB", "512 GB", "1 TB"]);
});

test("Section 7: 256 GB missing from the product → flagged with alternatives 128 GB / 512 GB / 1 TB", () => {
  const { rules, invalid } = toRules("For laptops with 256 GB SSD, apply an additional 10% charge.", NO_256);
  assert.equal(rules.length, 0);
  assert.deepEqual(invalid[0].issues[0].availableValues, ["128 GB", "512 GB", "1 TB"]);
});

test("Test 5: '512 GB SSD and 16 GB RAM' → one AND rule that only matches when both hold", () => {
  const { rules } = toRules("If Laptop has 512 GB SSD and 16 GB RAM, apply a 5% discount.");
  assert.equal(rules.length, 1);
  assert.equal(expressionText(rules[0].logic, rules[0].conditions), 'SSD == "512 GB" AND RAM == "16 GB"');
  const { price } = build(rules);
  assert.equal(price(ctx({ attrs: { SSD: "512 GB", RAM: "16 GB" } })).finalUnitPrice, 47500);
  assert.equal(price(ctx({ attrs: { SSD: "512 GB", RAM: "8 GB" } })).finalUnitPrice, 50000);
  assert.equal(price(ctx({ attrs: { SSD: "256 GB", RAM: "16 GB" } })).finalUnitPrice, 50000);
});

test("Test 6: fixed ₹2,000 charge and 5% Intel i7 discount stored with the right types and calculated", () => {
  const { rules } = toRules("For Laptop with 16 GB RAM, add ₹2,000. For Laptop with Intel i7, apply a 5% discount.");
  assert.deepEqual(rules.map(r => [expressionText(r.logic, r.conditions), r.adjustment.method, r.adjustment.direction, r.adjustment.value]), [
    ['RAM == "16 GB"', "amount", "charge", 2000],
    ['Processor == "Intel i7"', "percent", "discount", 5],
  ]);
  const b = build(rules).price(ctx({ attrs: { RAM: "16 GB", Processor: "Intel i7" } }));
  // Sequential: 50,000 + 2,000 = 52,000; then −5% of 52,000 = −2,600 → 49,400.
  assert.deepEqual(b.components.map(c => c.amount), [2000, -2600]);
  assert.equal(b.finalUnitPrice, 49400);
});

test("quantity condition: 'more than 10 laptops with 512 GB SSD' → Quantity > 10 AND SSD == 512 GB", () => {
  const { rules } = toRules("Apply a 10% discount if the customer purchases more than 10 laptops with 512 GB SSD.");
  assert.equal(expressionText(rules[0].logic, rules[0].conditions), 'SSD == "512 GB" AND Quantity > 10');
  const { price } = build(rules);
  assert.equal(price(ctx({ quantity: 11, attrs: { SSD: "512 GB" } })).finalUnitPrice, 45000);
  assert.equal(price(ctx({ quantity: 10, attrs: { SSD: "512 GB" } })).finalUnitPrice, 50000);
});

test("unclear direction and missing amount are reported, never guessed", () => {
  const { invalid } = toRules("If it has 16 GB RAM, apply ₹2,000.");
  assert.match(invalid[0].issues.map(i => i.message).join(" "), /discount or an additional charge/);
  const none = toRules("For Laptop with 32 GB RAM, apply a discount.");
  assert.match(none.invalid[0].issues.map(i => i.message).join(" "), /No price adjustment/);
});

test("'Intel i7 or Intel i9' → IN list; contradictory 'and' on one attribute → problem", () => {
  const { rules } = toRules("For Laptop with Intel i7 or Intel i9 processor, apply a 3% discount.");
  assert.equal(expressionText(rules[0].logic, rules[0].conditions), 'Processor IN ("Intel i7", "Intel i9")');
  const bad = toRules("For Laptop with 8 GB RAM and 16 GB RAM, apply a 3% discount.");
  assert.equal(bad.rules.length, 0);
});

test("AI output is sanitized to the same intent shape", () => {
  const out = sanitizeAiOutput({ product: "Laptop", rules: [{ logic: "AND", conditions: [{ type: "attribute", attribute: "SSD", operator: "eq", values: ["256 GB"] }, { type: "quantity", operator: "zz", value: 3 }], adjustment: { direction: "charge", method: "percent", value: -10 }, action: "set", sourceText: "x" }] });
  assert.equal(out.productName, "Laptop");
  assert.equal(out.intents[0].conditions.length, 1, "malformed quantity condition dropped");
  assert.equal(out.intents[0].adjustment.value, 10, "magnitude only");
});

/* ── Generation ── */

test("lookup table only when an attribute has 2+ single-value rules; combinations stay expressions", () => {
  const { rules } = toRules("If SSD is 256 GB, apply an additional 10% charge. If SSD is 512 GB, apply a 5% discount. If it has 16 GB RAM, add ₹2,000. If Laptop has 1 TB SSD and 32 GB RAM, apply a 4% discount.");
  const a = build(rules);
  assert.equal(a.lookupTables.length, 1);
  assert.equal(a.lookupTables[0].name, "Laptop SSD Pricing");
  assert.deepEqual(a.lookupTables[0].rows.map(r => r.inputs.SSD), ["256 GB", "512 GB"]);
  assert.deepEqual(a.expressionSet.steps.map(s => s.kind), ["lookup", "expression", "expression"]);
  assert.equal(a.expressionSet.validationStatus, "Validated");
  assert.deepEqual(a.expressionSet.inputAttributes.map(i => i.name).sort(), ["RAM", "SSD"]);
  // Lookup results are consumed by the engine.
  const b = a.price(ctx({ attrs: { SSD: "256GB", RAM: "16 GB" } }));
  assert.deepEqual(b.components.map(c => [c.source, c.amount]), [["lookup", 5000], ["expression", 2000]]);
  assert.equal(b.finalUnitPrice, 57000);
});

test("a single rule needs no lookup table", () => {
  const a = build(toRules("If SSD is 256 GB, apply an additional 10% charge.").rules);
  assert.equal(a.lookupTables.length, 0);
  assert.equal(a.expressionSet.steps.length, 1);
});

/* ── Calculation semantics ── */

const BLUEPRINT_LINE = () => toRules("If SSD is 256 GB, apply an additional 10% charge. If it has 16 GB RAM, add ₹2,000. For Laptop with Intel i7, apply a 3% discount.").rules;

test("sequential: 50,000 +10% → 55,000; +2,000 → 57,000; −3% of 57,000 → 55,290", () => {
  const b = build(BLUEPRINT_LINE(), "sequential").price(ctx({ attrs: { SSD: "256 GB", RAM: "16 GB", Processor: "Intel i7" } }));
  assert.deepEqual(b.components.map(c => c.amount), [5000, 2000, -1710]);
  assert.equal(b.finalUnitPrice, 55290);
  assert.equal(b.basePrice + b.components.reduce((s, c) => s + c.amount, 0), b.finalUnitPrice, "breakdown adds up");
});

test("additive: every rule from the base → +5,000 +2,000 −1,500 = 55,500", () => {
  const b = build(BLUEPRINT_LINE(), "additive").price(ctx({ attrs: { SSD: "256 GB", RAM: "16 GB", Processor: "Intel i7" } }));
  assert.deepEqual(b.components.map(c => c.amount), [5000, 2000, -1500]);
  assert.equal(b.finalUnitPrice, 55500);
});

test("priority: only the lowest-sequence match applies, the others are shown as skipped", () => {
  const b = build(BLUEPRINT_LINE(), "priority").price(ctx({ attrs: { SSD: "256 GB", RAM: "16 GB", Processor: "Intel i7" } }));
  assert.deepEqual(b.components.map(c => c.applied), [true, false, false]);
  assert.equal(b.finalUnitPrice, 55000);
});

test("manual line discount is kept and applied after the procedure; totals use quantity", () => {
  const b = build(BLUEPRINT_LINE()).price(ctx({ quantity: 2, lineDiscountPercent: 10, attrs: { SSD: "256 GB" } }));
  assert.equal(b.adjustedUnitPrice, 55000);
  assert.equal(b.finalUnitPrice, 49500);
  assert.equal(b.finalTotalPrice, 99000);
});

test("a line matched by attribute Id works even if the name differs", () => {
  const rules = toRules("If SSD is 256 GB, apply an additional 10% charge.").rules;
  const b = build(rules).price(ctx({ attributesById: { "0tjA000000000001": "256 GB" } }));
  assert.equal(b.finalUnitPrice, 55000);
});

test("discounts below zero are reported as an error", () => {
  const rules: RuleSpec[] = [{ id: "a", sequence: 10, label: "x", logic: "AND", conditions: [{ kind: "attribute", attributeName: "SSD", attributeDefinitionId: null, operator: "eq", values: ["256 GB"] }], adjustment: { direction: "discount", method: "amount", value: 60000 }, sourceText: null }];
  assert.equal(build(rules).price(ctx({ attrs: { SSD: "256 GB" } })).errors.length, 1);
});

/* ── Validation ── */

test("validation: duplicate sequence, conflicting conditions, >100% discount, unknown values all fail", () => {
  const base = toRules("If SSD is 256 GB, apply an additional 10% charge.").rules[0];
  const rules: RuleSpec[] = [
    base,
    { ...base, id: "b", adjustment: { direction: "discount", method: "percent", value: 5 } },
    { ...base, id: "c", sequence: 30, conditions: [{ kind: "attribute", attributeName: "RAM", attributeDefinitionId: null, operator: "eq", values: ["64 GB"] }], adjustment: { direction: "discount", method: "percent", value: 120 } },
  ];
  const r = validateRules(rules, { attributes: LAPTOP, calculationMode: "sequential", productId: "01t", basePrice: 50000 });
  assert.equal(r.ok, false);
  const text = r.issues.map(i => i.message).join("\n");
  assert.match(text, /Sequence 10 is used by more than one rule/);
  assert.match(text, /conflicts with rule 10/);
  assert.match(text, /more than 100%/);
  assert.match(text, /"64 GB" is not a configured value of RAM/);
  assert.equal(r.areas.attribute, "Failed");
});

test("validation passes a clean rule set", () => {
  const r = validateRules(BLUEPRINT_LINE(), { attributes: LAPTOP, calculationMode: "sequential", productId: "01t", basePrice: 50000 });
  assert.equal(r.ok, true, r.issues.map(i => i.message).join("; "));
});

/* ── Existing configuration: detect, update, add ── */

const existingRules = (): RuleSpec[] => toRules("If SSD is 256 GB, apply an additional 5% charge. If it has 16 GB RAM, add ₹1,000. For Laptop with Intel i7, apply a 3% discount.").rules;
const req = (prompt: string): RequestedRule[] => {
  const intents = parseIntentsWithRules(prompt, LAPTOP, "Laptop");
  return intents.map((it, i) => ({ ...resolveIntent(it, LAPTOP, (i + 1) * 10).rule!, action: it.action }));
};

test("Test 3: 'Change the additional charge for 256 GB SSD to 10%' → an update of only that rule, after confirmation", () => {
  const existing = existingRules();
  const requested = req("Change the additional charge for 256 GB SSD to 10%.");
  assert.equal(requested[0].action, "update");
  assert.equal(requested[0].adjustment.value, 10);
  const diff = diffRules(existing, requested);
  assert.equal(diff.rows[0].classification, "update");
  assert.equal(diff.rows[0].existing!.adjustment.value, 5, "current value is shown");
  assert.equal(diff.retained.length, 2);

  const { rules, changeSummary } = mergeRules(existing, diff, {});
  assert.equal(rules.length, 3);
  assert.equal(rules.find(r => r.id === existing[0].id)!.adjustment.value, 10);
  assert.deepEqual(rules.slice(1), existing.slice(1), "unrelated rules preserved exactly");
  assert.equal(changeSummary.updated.length, 1);
  assert.equal(changeSummary.retained.length, 2);
  // Reflected in calculation
  assert.equal(build(rules).price(ctx({ attrs: { SSD: "256 GB" } })).finalUnitPrice, 55000);
});

test("Test 2: a plain 'set' that hits an existing rule is a conflict and keeps the existing rule by default", () => {
  const existing = existingRules();
  const diff = diffRules(existing, req("If SSD is 256 GB, apply an additional 12% charge. If SSD is 512 GB, apply a 5% discount."));
  assert.deepEqual(diff.rows.map(r => r.classification), ["conflict", "new"]);
  const kept = mergeRules(existing, diff, {});
  assert.equal(kept.rules.find(r => r.id === existing[0].id)!.adjustment.value, 5, "nothing overwritten without confirmation");
  assert.equal(kept.rules.length, 4);
  assert.equal(kept.rules[3].sequence, 40, "new rule appended after the existing ones");
  const replaced = mergeRules(existing, diff, { [diff.rows[0].requested.id]: "apply" });
  assert.equal(replaced.rules.find(r => r.id === existing[0].id)!.adjustment.value, 12);
});

test("identical requested rule is 'unchanged' and adds nothing", () => {
  const existing = existingRules();
  const diff = diffRules(existing, req("If SSD is 256 GB, apply an additional 5% charge."));
  assert.equal(diff.rows[0].classification, "unchanged");
  assert.equal(mergeRules(existing, diff, {}).rules.length, 3);
});

test("change summary by id: edited adjustment, removed rule, added rule", () => {
  const base = existingRules();
  const final = [{ ...base[0], adjustment: { ...base[0].adjustment, value: 7 } }, base[1], { ...base[2], id: "new1", sequence: 40 }];
  const s = computeChangeSummary(base, final);
  assert.equal(s.updated.length, 1);
  assert.equal(s.retained.length, 1);
  assert.equal(s.added.length, 1);
  assert.equal(s.removed.length, 1);
});

test("condition signature ignores condition order", () => {
  const a = toRules("If Laptop has 512 GB SSD and 16 GB RAM, apply a 5% discount.").rules[0];
  assert.equal(conditionSignature("AND", a.conditions), conditionSignature("AND", [...a.conditions].reverse()));
});

/* ── Request schema ── */

test("schema rejects malformed client rules", () => {
  assert.throws(() => parseRules([{ id: "x", sequence: 10, conditions: [{ kind: "attribute", attributeName: "SSD", operator: "like", values: ["1"] }], adjustment: { direction: "charge", method: "percent", value: 1 } }]), SchemaError);
  assert.throws(() => parseRules([{ id: "x y", sequence: 10, conditions: [], adjustment: { direction: "charge", method: "percent", value: 1 } }]), SchemaError);
  const ok = parseRules(BLUEPRINT_LINE());
  assert.equal(ok.length, 3);
});

/* ── Store ── */

test("store: atomic per-org persistence survives a new instance (refresh), and a throwing update writes nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abpc-"));
  const org = "00Dg500000KSpiPEAT";
  const s1 = new AbpcStore(dir);
  await s1.update(org, d => { d.applications.push({ id: "a1" } as never); });
  await assert.rejects(s1.update(org, d => { d.applications.push({ id: "a2" } as never); throw new Error("boom"); }));
  const s2 = new AbpcStore(dir);
  assert.deepEqual((await s2.load(org)).applications.map(a => a.id), ["a1"]);
  await assert.rejects(s2.load("bad id"));
});

test("a product name that contains an attribute name isn't read as a condition (\"For Cloud Storage: if Storage is 1 TB\")", () => {
  const STORAGE = [attr("Storage", "0tjA000000000009", ["SSD Hard Drive 512GB", "SSD Hard Drive 1TB", "Cloud Storage Enterprise - 2 TB"])];
  const intents = parseIntentsWithRules("For Cloud Storage: if Storage is 1 TB, apply a 10% discount.", STORAGE, "Cloud Storage");
  assert.equal(intents.length, 1);
  const r = resolveIntent(intents[0], STORAGE, 10);
  assert.equal(r.status, "valid", JSON.stringify(r.issues));
  const c = r.rule!.conditions[0];
  assert.deepEqual(c.kind === "attribute" ? [c.attributeName, c.values] : null, ["Storage", ["SSD Hard Drive 1TB"]]);
  assert.equal(intents[0].sourceText.includes("Cloud Storage"), true, "the rule keeps the sentence as written");
});
