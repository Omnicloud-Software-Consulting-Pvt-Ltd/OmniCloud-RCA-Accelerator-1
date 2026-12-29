/**
 * Proportional bundle components follow the bundle's quantity.
 * Run: `npx tsx --test lib/quotes/bundles/proportionalQuantity.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyProportionalQuantities, type ComponentRule } from "./proportionalQuantity";

const item = (index: number, parentIndex: number | null, quantity: number, relatedComponentId: string | null, name: string) => ({ index, parentIndex, draft: { quantity, relatedComponentId, product: { name } } });
const rule = (quantity: number, scaleMethod: string, quantityEditable = false): ComponentRule => ({ quantity, scaleMethod, quantityEditable });

test("Laptop Accessories × 100: proportional components become 100, constant ones stay", () => {
  const flat = [item(0, null, 100, null, "Laptop Accessories"), item(1, 0, 1, "0dSAAA000000001", "USB C hub"), item(2, 0, 1, "0dSAAA000000002", "Headset"), item(3, 0, 1, "0dSAAA000000003", "Manual")];
  const rules = new Map([["0dSAAA000000001", rule(1, "Proportional")], ["0dSAAA000000002", rule(2, "Proportional")], ["0dSAAA000000003", rule(1, "Constant")]]);
  const changes = applyProportionalQuantities(flat, rules);
  assert.deepEqual(flat.map(f => f.draft.quantity), [100, 100, 200, 1]);
  assert.equal(changes.length, 2);
});

test("nested bundles scale from their own parent; editable components keep the user's per-bundle quantity; re-running changes nothing", () => {
  const flat = [item(0, null, 3, null, "Outer"), item(1, 0, 1, "0dSAAA000000004", "Inner bundle"), item(2, 1, 2, "0dSAAA000000005", "Leaf")];
  const rules = new Map([["0dSAAA000000004", rule(2, "Proportional")], ["0dSAAA000000005", rule(1, "Proportional", true)]]);
  applyProportionalQuantities(flat, rules);
  assert.deepEqual(flat.map(f => f.draft.quantity), [3, 6, 12]);
  const again = applyProportionalQuantities([item(0, null, 3, null, "Outer"), item(1, 0, 6, "0dSAAA000000004", "Inner bundle")], rules);
  assert.deepEqual(again, []);
});
