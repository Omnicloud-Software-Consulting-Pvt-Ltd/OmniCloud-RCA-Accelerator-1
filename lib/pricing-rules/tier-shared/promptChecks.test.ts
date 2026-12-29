/**
 * Prompt → bands must never silently change the quantity or discount (p18 2026-12-09: "quantity 1 and above 10% off" was
 * read as "11 and above: 0% off"). Run: `npx tsx --test lib/pricing-rules/tier-shared/promptChecks.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractWithRules, promptBandChecks } from "./tiers";

test("'quantity 1 and above 10% off' → from 1, no maximum, 10%", () => {
  for (const prompt of ["RCA Bundle Adjustment Validation 002: quantity 1 and above 10% off", "For Laptop: quantity 1 and above, 10% discount"]) {
    const x = extractWithRules(prompt);
    assert.deepEqual(x.tiers, [{ from: 1, to: null, kind: "Percentage", value: 10 }], prompt);
    assert.deepEqual(promptBandChecks(prompt, x.tiers), [], prompt);
  }
});

test("a product name before a colon is read", () => {
  assert.equal(extractWithRules("RCA Bundle Adjustment Validation 002: quantity 1 and above 10% off").productName, "RCA Bundle Adjustment Validation 002");
});

test("'above N' is still a quantity when N isn't a percent", () => {
  assert.deepEqual(extractWithRules("For Laptop: above 20 units 15% off").tiers, [{ from: 21, to: null, kind: "Percentage", value: 15 }]);
  assert.deepEqual(extractWithRules("For Laptop: 1-10 5%, 11-20 10%, above 20 15%").tiers.map(t => [t.from, t.to, t.value]), [[1, 10, 5], [11, 20, 10], [21, null, 15]]);
});

test("bands that don't match the prompt are flagged, never passed", () => {
  const prompt = "Validation 002: quantity 1 and above 10% off";
  assert.ok(promptBandChecks(prompt, [{ from: 11, to: null, kind: "Percentage", value: 0 }]).some(p => /no discount/.test(p)));
  assert.ok(promptBandChecks(prompt, [{ from: 1, to: null, kind: "Percentage", value: 15 }]).some(p => /15%/.test(p)));
  assert.ok(promptBandChecks(prompt, [{ from: 5, to: null, kind: "Percentage", value: 10 }]).some(p => /start quantity 5/.test(p)));
  assert.deepEqual(promptBandChecks("", [{ from: 5, to: null, kind: "Percentage", value: 10 }]), [], "rows typed by hand (no prompt) aren't checked");
});
