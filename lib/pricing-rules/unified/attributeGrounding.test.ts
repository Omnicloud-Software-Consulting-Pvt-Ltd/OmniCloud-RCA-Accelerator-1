import { test } from "node:test";
import assert from "node:assert/strict";
import { groundAttributeConditions } from "./attributeGrounding";

const attrs = [
  { name: "Motor_Power", label: "Motor Power", values: ["2 HP", "3 HP"] },
  { name: "Frame_Color", label: "Frame Color", values: ["Black", "Silver"] },
  { name: "Seat_Color", label: "Seat Color", values: ["Black", "Red"] },
];

test("a shortened attribute name is grounded when exactly one attribute matches with that value", () => {
  const g = groundAttributeConditions([{ attribute: "Motor", value: "3 HP" }, { attribute: "Frame", value: "silver" }], attrs);
  assert.deepEqual(g.conditions.map(c => c.attribute), ["Motor_Power", "Frame_Color"]);
  assert.equal(g.notes.length, 2);
});

test("exact names are left alone", () => {
  const g = groundAttributeConditions([{ attribute: "Motor Power", value: "3 HP" }], attrs);
  assert.equal(g.conditions[0].attribute, "Motor Power");
  assert.equal(g.notes.length, 0);
});

test("ambiguous or value-less matches are never guessed", () => {
  // "Color" + Black matches Frame Color and Seat Color → left as typed.
  assert.equal(groundAttributeConditions([{ attribute: "Color", value: "Black" }], attrs).conditions[0].attribute, "Color");
  // "Motor" with a value the attribute doesn't have → left as typed.
  assert.equal(groundAttributeConditions([{ attribute: "Motor", value: "5 HP" }], attrs).conditions[0].attribute, "Motor");
  // "Engine" isn't a word of any attribute.
  assert.equal(groundAttributeConditions([{ attribute: "Engine", value: "3 HP" }], attrs).conditions[0].attribute, "Engine");
});

test("a value written with the attribute's name is grounded to the real value, only when unambiguous", () => {
  const a = [{ name: "Boiler_Type", label: "Boiler Type", values: ["Single", "Dual"] }, { name: "SC Espresso Machine Finish", label: "SC Espresso Machine Finish", values: ["Steel", "Matte Black"] }];
  const g = groundAttributeConditions([{ attribute: "Boiler Type", value: "Dual Boiler" }, { attribute: "Finish", value: "Matte Black" }], a);
  assert.deepEqual(g.conditions, [{ attribute: "Boiler Type", value: "Dual" }, { attribute: "SC Espresso Machine Finish", value: "Matte Black" }]);
  // Extra words that aren't the attribute's name are never dropped.
  assert.equal(groundAttributeConditions([{ attribute: "Boiler Type", value: "Dual Premium" }], a).conditions[0].value, "Dual Premium");
});
