import { test } from "node:test";
import assert from "node:assert/strict";
import { isNoChangeText, withoutNoChangeIntents } from "./intent";
import type { RuleIntent } from "./validate";

const intent = (sourceText: string, value: number | null): RuleIntent => ({
  id: sourceText, logic: "AND", conditions: [], action: "set", sourceText, problems: [],
  adjustment: { direction: value === null ? null : "charge", method: value === null ? null : "amount", value },
});

test("sentences that only keep the list price are recognised", () => {
  for (const t of ["HD and Black keep the list price", "Black stays at the base price", "no extra charge for Black", "Standard remains unchanged", "HD is sold at the list price"]) assert.equal(isNoChangeText(t), true, t);
  for (const t of ["Resolution 4K adds ₹1,500 to the price", "Lens Color White adds 10%", "Black is 5% off the list price"]) assert.equal(isNoChangeText(t), false, t);
});

test("no-change rules without an amount are dropped; real rules stay", () => {
  const r = withoutNoChangeIntents([intent("Resolution 4K adds ₹1,500", 1500), intent("HD and Black keep the list price", null), intent("HD and Black keep the list price", null)]);
  assert.deepEqual(r.intents.map(i => i.sourceText), ["Resolution 4K adds ₹1,500"]);
  assert.deepEqual(r.dropped, ["HD and Black keep the list price"]);
});

test("a no-change phrase WITH an amount is still a rule (the amount wins)", () => {
  assert.equal(withoutNoChangeIntents([intent("keep the list price but add ₹100", 100)]).intents.length, 1);
});
