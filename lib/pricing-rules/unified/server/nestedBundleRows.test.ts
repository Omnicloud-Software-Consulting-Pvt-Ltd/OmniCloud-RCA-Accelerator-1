import { test } from "node:test";
import assert from "node:assert/strict";
import { inheritNestedBundleRows, type NativeRowPlan } from "./generator";
import type { AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";

const KIT = "01t000000000KITAAA", SUITE = "01t00000000SUITAAA", DESK = "01t00000000DESKAAA", CHAIR = "01t0000000CHAIRAAA";

const bundlePlan = (id: string, name: string, adjustments: NonNullable<NativeRowPlan["bundle"]>["adjustments"]): NativeRowPlan => ({
  opId: name, technique: "bundle", title: name, products: [], bands: [], attribute: null, summary: "", problems: [],
  bundle: { id, name, adjustments, whole: null, replaces: 0 },
});

/** Org structure: Kit sits inside Suite; Suite has no parent. */
const ctx = {
  client: {
    query: async (soql: string) => {
      if (!soql.includes("FROM ProductRelatedComponent")) throw new Error("unexpected query " + soql);
      const records = soql.includes(KIT.slice(0, 15)) || soql.includes(KIT) ? [{ ParentProductId: SUITE, ParentProduct: { Name: "Suite" }, ChildProductId: KIT }] : [];
      return { totalSize: records.length, done: true, records };
    },
  },
} as unknown as AbpcContext;

test("a sub-bundle's component rule is also written under the bundle that contains it (prompt has a rule for that bundle)", async () => {
  const kit = bundlePlan(KIT, "Kit", [{ productId: DESK, productName: "Desk", kind: "Percentage", value: 5 }]);
  const suite = bundlePlan(SUITE, "Suite", [{ productId: CHAIR, productName: "Chair", kind: "Percentage", value: 15 }]);
  const r = await inheritNestedBundleRows(ctx, [kit, suite]);
  assert.equal(r.added.length, 0);
  assert.deepEqual(suite.bundle!.adjustments.map(a => [a.productName, a.parentProductId ?? null, a.value]), [["Chair", null, 15], ["Desk", KIT, 5]]);
  assert.match(r.notes[0], /Kit sits inside Suite/);
});

test("an explicit rule for the same component inside the outer bundle wins over the inherited one", async () => {
  const kit = bundlePlan(KIT, "Kit", [{ productId: DESK, productName: "Desk", kind: "Percentage", value: 5 }]);
  const suite = bundlePlan(SUITE, "Suite", [{ productId: DESK, productName: "Desk", parentProductId: KIT, parentName: "Kit", kind: "Percentage", value: 8 }]);
  const r = await inheritNestedBundleRows(ctx, [kit, suite]);
  assert.deepEqual(suite.bundle!.adjustments.map(a => a.value), [8]);
  assert.equal(r.notes.length, 0);
});

test("a bundle nobody contains adds nothing", async () => {
  const suite = bundlePlan(SUITE, "Suite", [{ productId: CHAIR, productName: "Chair", kind: "Percentage", value: 15 }]);
  const r = await inheritNestedBundleRows(ctx, [suite]);
  assert.equal(r.added.length, 0);
  assert.equal(r.notes.length, 0);
});
