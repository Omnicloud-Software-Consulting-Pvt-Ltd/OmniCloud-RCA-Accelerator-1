import test from "node:test";
import assert from "node:assert/strict";
import { autoSelectComponents } from "./autoSelect";
import type { BundleComponent } from "@/lib/quotes/types";

const comp = (id: string, o: Partial<BundleComponent> = {}) => ({ productId: id, groupId: null, group: null, isDefault: true, isRequired: true, ...o }) as unknown as BundleComponent;

test("ungrouped components: fixed ones always included; optional non-default ones are left for the seller", () => {
  const picked = autoSelectComponents([
    comp("fixed"),
    comp("noFlags", { isDefault: false, isRequired: false }),
    comp("optional", { isDefault: false, isRequired: false, isOptional: true }),
    comp("optionalDefault", { isDefault: true, isRequired: false, isOptional: true }),
  ], []).map(c => c.productId);
  assert.deepEqual(picked, ["fixed", "noFlags", "optionalDefault"]);
});

test("a group with minimum 0 adds nothing unless a component is default/required", () => {
  const g = { id: "g0", name: "Optional Components", min: 0, max: null } as never;
  const one = autoSelectComponents([comp("footrest", { groupId: "g0", group: g, isDefault: false, isRequired: false })], [g]).map(c => c.productId);
  assert.deepEqual(one, []);
  const flagged = autoSelectComponents([comp("lamp", { groupId: "g0", group: g, isDefault: true, isRequired: false }), comp("seat", { groupId: "g0", group: g, isDefault: false, isRequired: false })], [g]).map(c => c.productId);
  assert.deepEqual(flagged, ["lamp"]);
});
