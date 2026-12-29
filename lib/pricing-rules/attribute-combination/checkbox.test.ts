import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { checkboxLabel, checkboxValueFor, conditionValueFields, isCheckboxType, normalizeCheckboxAttributes } from "./checkbox";

test("Salesforce condition value field follows the attribute's data type", () => {
  assert.deepEqual(conditionValueFields("Checkbox", "true"), { BooleanValue: "True" });
  assert.deepEqual(conditionValueFields("Checkbox", "false"), { BooleanValue: "False" });
  assert.deepEqual(conditionValueFields("Picklist", "White"), { StringValue: "White" });
  assert.deepEqual(conditionValueFields(null, "White"), { StringValue: "White" });
});
import { findValue, resolveIntent } from "./validate";

const attr = (name: string, dataType: string, values: string[]): DiscoveredAttribute => ({
  name, label: name, dataType, isPriceImpacting: false, values: values.map(v => ({ value: v, label: v })), source: "DIRECT",
  attributeDefinitionId: "0tjQy000000L45nIAC", productAttributeDefinitionId: null, isActive: true, isRequired: false, defaultValue: null,
});

test("checkbox types and words", () => {
  assert.equal(isCheckboxType("Checkbox"), true);
  assert.equal(isCheckboxType("Boolean"), true);
  assert.equal(isCheckboxType("Picklist"), false);
  for (const w of ["checked", "Checked", "ticked", "yes", "on", "true", "selected"]) assert.equal(checkboxValueFor(w), "true", w);
  for (const w of ["unchecked", "not checked", "unticked", "no", "off", "false"]) assert.equal(checkboxValueFor(w), "false", w);
  assert.equal(checkboxValueFor("Black"), null);
  assert.equal(checkboxLabel("true"), "Checked");
  assert.equal(checkboxLabel("Black"), "Black");
});

test("a checkbox's discovered junk values are replaced by true/false; other attributes are untouched", () => {
  const [wireless, color] = normalizeCheckboxAttributes([attr("Wireless", "Checkbox", ["00000002", "00000009"]), attr("Color", "Picklist", ["Black", "White"])]);
  assert.deepEqual(wireless.values.map(v => v.value), ["true", "false"]);
  assert.deepEqual(color.values.map(v => v.value), ["Black", "White"]);
});

test("\"Wireless is checked\" resolves to the stored value true", () => {
  const [wireless] = normalizeCheckboxAttributes([attr("Wireless", "Checkbox", [])]);
  assert.equal(findValue("checked", wireless), "true");
  assert.equal(findValue("unchecked", wireless), "false");
  assert.equal(findValue("maybe", wireless), null);
  const r = resolveIntent({ id: "r1", logic: "AND", conditions: [{ kind: "attribute", attribute: "Wireless", operator: "eq", values: ["checked"] }], adjustment: { direction: "charge", method: "amount", value: 1500 }, action: "set", sourceText: "if Wireless is checked, add 1500", problems: [] }, [wireless], 1);
  assert.equal(r.status, "valid");
  const c = r.rule!.conditions[0];
  assert.equal(c.kind === "attribute" ? c.values[0] : null, "true");
});
