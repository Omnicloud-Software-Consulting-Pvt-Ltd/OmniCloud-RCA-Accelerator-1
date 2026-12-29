/**
 * Editing a product's existing adjustments from a prompt, with the value forms users type ("256 GB", "if it's 1 TB").
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/editExisting.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { extractProductName, parseIntentsWithRules } from "./intent";
import { findValueByPart, resolveIntent } from "./validate";
import { editableRules, computeChangeSummary, type RequestedRule } from "./existing";
import type { RuleSpec } from "./types";

const attr = (name: string, values: string[]): DiscoveredAttribute => ({ name, label: name, dataType: "Picklist", isPriceImpacting: true, values: values.map(v => ({ value: v, label: v })) });
const STORAGE = attr("Storage", ["SSD Hard Drive 256GB", "SSD Hard Drive 512GB", "SSD Hard Drive 1TB"]);
const MEMORY = attr("Memory", ["RAM 8GB", "RAM 16GB", "RAM 128GB"]);
const ATTRS = [STORAGE, MEMORY];

const requested = (prompt: string): RequestedRule[] => parseIntentsWithRules(prompt, ATTRS, "Laptop").map((it, i) => {
  const r = resolveIntent(it, ATTRS, (i + 1) * 10);
  assert.equal(r.status, "valid", `${it.sourceText}: ${r.issues.map(x => x.message).join("; ")}`);
  return { ...r.rule!, action: it.action };
});

test("a typed size matches the one real value it ends with, on a number boundary", () => {
  assert.equal(findValueByPart("512 GB", STORAGE), "SSD Hard Drive 512GB");
  assert.equal(findValueByPart("1 TB", STORAGE), "SSD Hard Drive 1TB");
  assert.equal(findValueByPart("8 GB", MEMORY), "RAM 8GB", "8GB must not also match 128GB");
  assert.equal(findValueByPart("28 GB", MEMORY), null, "28GB is not a boundary match for 128GB");
  assert.equal(findValueByPart("2 TB", STORAGE), null);
  assert.equal(findValueByPart("GB", STORAGE), null, "needs a number");
});

test("'Create a laptop based pricing procedure' names the product; 'attribute based' does not", () => {
  assert.equal(extractProductName("Create a laptop based pricing procedure where if it's 256 GB then 10% discount"), "laptop");
  assert.equal(extractProductName("Create a Laptop-based pricing configuration"), "Laptop");
  assert.equal(extractProductName("Create an attribute based pricing procedure for Laptop"), "Laptop");
  assert.equal(extractProductName("Create attribute based pricing"), null);
});

test("values named without their attribute ('if it's 256 GB') resolve to the right attribute and real value", () => {
  const rs = requested("Create a laptop based pricing procedure where if it's 256 GB then 10% discount, if it's 512 GB add 15% additional charge, when it's 1 TB then 25 rupees extra");
  assert.deepEqual(rs.map(r => [r.conditions[0].kind === "attribute" && r.conditions[0].values[0], r.adjustment.direction, r.adjustment.method, r.adjustment.value]), [
    ["SSD Hard Drive 256GB", "discount", "percent", 10],
    ["SSD Hard Drive 512GB", "charge", "percent", 15],
    ["SSD Hard Drive 1TB", "charge", "amount", 25],
  ]);
  const [bad] = parseIntentsWithRules("If it's 2 TB add 5%", ATTRS, "Laptop");
  assert.ok(bad.problems.some(p => p.includes("2 TB")), "an unknown size is reported, never invented");
});

test("editing: the prompt changes existing rules with the same conditions and adds the rest; ids and order are kept", () => {
  const existing: RuleSpec[] = requested("If Storage is SSD Hard Drive 256GB, add 10%. If Storage is SSD Hard Drive 512GB, apply a 5% discount. If Memory is RAM 16GB, add ₹2000.")
    .map(({ action: _a, ...r }, i) => { void _a; return { ...r, id: `old${i}`, sequence: (i + 1) * 10 }; });
  const rows = editableRules(existing, requested("if it's 256 GB then 10% discount, if it's 512 GB add 15% additional charge, when it's 1 TB then 25 rupees extra"));
  assert.deepEqual(rows.map(r => [r.origin, r.rule.id.startsWith("old") ? r.rule.id : "new", r.rule.sequence]), [
    ["prompt-change", "old0", 10], ["prompt-change", "old1", 20], ["existing", "old2", 30], ["prompt-new", "new", 40],
  ]);
  assert.deepEqual(rows[0].rule.adjustment, { direction: "discount", method: "percent", value: 10 });
  assert.deepEqual(rows[1].rule.adjustment, { direction: "charge", method: "percent", value: 15 });
  assert.deepEqual(existing[0].adjustment, { direction: "charge", method: "percent", value: 10 }, "the saved rule itself is not mutated");

  const s = computeChangeSummary(existing, rows.map(r => r.rule));
  assert.deepEqual([s.updated.length, s.retained.length, s.added.length, s.removed.length], [2, 1, 1, 0]);
  // The user then removes the RAM rule in the editor.
  const s2 = computeChangeSummary(existing, rows.filter(r => r.rule.id !== "old2").map(r => r.rule));
  assert.equal(s2.removed.length, 1);
});
