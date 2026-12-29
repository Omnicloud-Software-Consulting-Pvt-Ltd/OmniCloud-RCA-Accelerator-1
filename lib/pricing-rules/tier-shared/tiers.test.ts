/**
 * Reusable Tier Based Pricing: prompt → tiers (word rules), validation, slab pricing.
 * Run: `npx tsx --test lib/pricing-rules/tier-shared/tiers.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractWithRules, readExtraction, slabPrice, tierNotes, validateTiers, type TierRow } from "./tiers";

const LAPTOP: TierRow[] = [
  { from: 1, to: 10, kind: "Percentage", value: 10 },
  { from: 11, to: 20, kind: "Percentage", value: 20 },
  { from: 21, to: null, kind: "Percentage", value: 25 },
];

test("the user's laptop prompt: 1–10 10%, 11–20 20%, '20 more' = 21+ 25%", () => {
  const x = extractWithRules("I create tier based pricing procedure for Laptop where if the quantity is 1 to 10, then give 10% discount. If it's between 11 to 20, then give 20% discount. If it's 20 more, give 25% discount.");
  assert.equal(x.productName, "Laptop");
  assert.deepEqual(x.tiers, LAPTOP);
});

test("keyboard prompt with 'above 20'", () => {
  const x = extractWithRules("Tier based pricing for Wireless Mechanical Keyboard: 1 to 20 units 10% discount, above 20 give 3% discount");
  assert.equal(x.productName, "Wireless Mechanical Keyboard");
  assert.deepEqual(x.tiers, [{ from: 1, to: 20, kind: "Percentage", value: 10 }, { from: 21, to: null, kind: "Percentage", value: 3 }]);
});

test("amount off and override prices; shared boundary unit goes to the first tier", () => {
  const x = extractWithRules("For Gaming Laptop Xtreme: 1-10 ₹2,000 off, 10-20 ₹5000 off, 21+ priced at ₹70,000 each");
  assert.deepEqual(x.tiers, [
    { from: 1, to: 10, kind: "Amount", value: 2000 },
    { from: 11, to: 20, kind: "Amount", value: 5000 },
    { from: 21, to: null, kind: "Override", value: 70000 },
  ]);
  assert.match(x.notes.join(" "), /two tiers/);
});

test("quantity 25 on the laptop: 10 + 10 + 5 units at their own tier's price", () => {
  const r = slabPrice(85000, 25, LAPTOP);
  assert.deepEqual(r.bands.map(b => [b.from, b.to, b.unitPrice, b.subtotal]), [[1, 10, 76500, 765000], [11, 20, 68000, 680000], [21, 25, 63750, 318750]]);
  assert.equal(r.total, 1763750);
  assert.equal(r.averageUnitPrice, 70550);
  assert.equal(slabPrice(85000, 3, LAPTOP).total, 229500);
  const gap = slabPrice(100, 12, [{ from: 5, to: 8, kind: "Override", value: 50 }]);
  assert.deepEqual(gap.bands.map(b => [b.from, b.to, b.unitPrice]), [[1, 4, 100], [5, 8, 50], [9, 12, 100]]);
});

test("validation and notes", () => {
  assert.deepEqual(validateTiers(LAPTOP), []);
  assert.match(validateTiers([{ from: 1, to: 10, kind: "Percentage", value: 10 }, { from: 5, to: 20, kind: "Percentage", value: 5 }]).join(" "), /overlap/);
  assert.match(validateTiers([{ from: 1, to: null, kind: "Percentage", value: 10 }, { from: 5, to: 20, kind: "Percentage", value: 5 }]).join(" "), /only the last tier/);
  assert.match(validateTiers([{ from: 1, to: 10, kind: "Percentage", value: 120 }]).join(" "), /over 100/);
  assert.match(validateTiers([]).join(" "), /at least one/);
  assert.match(tierNotes([{ from: 1, to: 10, kind: "Percentage", value: 10 }]).join(" "), /above 10/);
});

test("AI answers are cleaned up and sorted", () => {
  const x = readExtraction({ productName: " Laptop ", tiers: [{ from: 11, to: 20, kind: "Amount", value: "500" }, { from: 1, to: 10, kind: "Weird", value: 5 }, { from: "x" }] });
  assert.equal(x.productName, "Laptop");
  assert.deepEqual(x.tiers, [{ from: 1, to: 10, kind: "Percentage", value: 5 }, { from: 11, to: 20, kind: "Amount", value: 500 }]);
});

test("an AI 'Override' for '₹20 discount per unit' is corrected to Amount off; real overrides stay", async () => {
  const { correctOverrides } = await import("./tiers");
  const prompt = "Laptop Bag tiers: Quantity 1–5: ₹0 discount per unit, Quantity 6–10: ₹20 discount per unit. Do not modify the existing base price.";
  const ai = { productName: "Laptop Bag", notes: [], tiers: [{ from: 1, to: 5, kind: "Percentage" as const, value: 0 }, { from: 6, to: null, kind: "Override" as const, value: 20 }] };
  assert.deepEqual(correctOverrides(ai, prompt).tiers.map(t => t.kind), ["Percentage", "Amount"]);
  assert.deepEqual(correctOverrides(ai, "6 and above priced at ₹20 each").tiers.map(t => t.kind), ["Percentage", "Override"]);
});

test("rows that don't fit the list price block Create (negative price, override above list)", async () => {
  const { priceFitErrors } = await import("./tiers");
  const tiers = [{ from: 1, to: 5, kind: "Amount" as const, value: 2000 }, { from: 6, to: 15, kind: "Percentage" as const, value: 10 }, { from: 16, to: null, kind: "Override" as const, value: 70000 }];
  const errs = priceFitErrors(tiers, [{ name: "One Time", listPrice: 1049 }], "₹");
  assert.equal(errs.length, 2);
  assert.match(errs[0], /below 0/);
  assert.match(errs[1], /raise the price/);
  assert.deepEqual(priceFitErrors(tiers, [{ name: "One Time", listPrice: 100000 }]), []);
});
