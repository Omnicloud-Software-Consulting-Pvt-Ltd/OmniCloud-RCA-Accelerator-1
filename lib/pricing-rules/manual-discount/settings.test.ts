/**
 * Manual discount prompt → settings (word rules used without an AI key), validation and naming.
 * Run: `npx tsx --test lib/pricing-rules/manual-discount/settings.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, apiNameFor, describeSettings, extractWithRules, readExtraction, readSettings, sameSettings, validateSettings } from "./settings";

test("word rules: percent/amount, products, name, renewals", () => {
  const a = extractWithRules("Create a manual discount procedure for all products that applies both the percentage and the amount discount the sales rep types.");
  assert.equal(a.percent, true); assert.equal(a.amount, true); assert.deepEqual(a.productNames, []); assert.equal(a.includeLastTransaction, false);

  const b = extractWithRules("Percentage discount only, for Gaming Laptop Xtreme and Wireless Mechanical Keyboard. Call it Partner Manual Discount.");
  assert.equal(b.percent, true); assert.equal(b.amount, false);
  assert.deepEqual(b.productNames, ["Gaming Laptop Xtreme", "Wireless Mechanical Keyboard"]);

  const c = extractWithRules("Flat amount discounts only on every product, and also apply them to renewal and amendment lines.");
  assert.equal(c.percent, false); assert.equal(c.amount, true); assert.deepEqual(c.productNames, []); assert.equal(c.includeLastTransaction, true);

  const d = extractWithRules("Manual discount procedure named Sales Rep Discounts");
  assert.equal(d.procedureName, "Sales Rep Discounts"); assert.equal(d.percent, true); assert.equal(d.amount, true);
  assert.match(d.notes.join(" "), /both are on/);

  const e = extractWithRules("Let reps type discounts on quote lines, but don't apply them to renewals.");
  assert.equal(e.includeLastTransaction, false); assert.deepEqual(e.productNames, []);
});

test("AI answers are cleaned up; both off turns both back on", () => {
  const x = readExtraction({ procedureName: " Partner ", percent: false, amount: false, productNames: ["Laptop", "Laptop", 3], includeLastTransaction: "yes" });
  assert.equal(x.procedureName, "Partner"); assert.equal(x.percent, true); assert.equal(x.amount, true);
  assert.deepEqual(x.productNames, ["Laptop"]); assert.equal(x.includeLastTransaction, false);
  assert.match(x.notes.join(" "), /both are back on/);
});

test("settings: read, validate, compare, name, describe", () => {
  const s = readSettings({ procedureName: "Partner Manual Discount", percent: true, amount: false, products: [{ id: "01tQy00000Ye5AHIAZ", name: "Laptop" }, { id: "01tQy00000Ye5AHIAZ", name: "Laptop" }, { bad: 1 }] });
  assert.equal(s.products.length, 1);
  assert.deepEqual(validateSettings(s), []);
  assert.match(validateSettings({ ...s, percent: false }).join(" "), /at least one/);
  assert.match(validateSettings({ ...s, procedureName: " " }).join(" "), /name/);
  assert.match(validateSettings({ ...s, products: [{ id: "001xx", name: "x" }] }).join(" "), /valid Salesforce product/);
  assert.equal(sameSettings(s, { ...s }), true);
  assert.equal(sameSettings(s, { ...s, amount: true }), false);
  assert.equal(apiNameFor("Partner Manual Discount!"), "Partner_Manual_Discount");
  assert.equal(apiNameFor("10% Off"), "MD_10_Off");
  assert.equal(apiNameFor(DEFAULT_SETTINGS.procedureName), "Reusable_Manual_Discount_Pricing_Procedure");
  assert.match(describeSettings(s), /only the Discount \(%\).*on Laptop/);
});
