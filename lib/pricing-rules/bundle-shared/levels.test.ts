import test from "node:test";
import assert from "node:assert/strict";
import { bundleBreakdown, componentKey, extractWithRules, matchComponents, validateAdjustments, validateBundleLevel, type BundleComponent } from "./bundle";

const SUB = "01tSUB000000001AAA";
const comps: BundleComponent[] = [
  { productId: "01tLAP000000001AAA", name: "Business Laptop", code: null, quantity: 1, listPrice: 35000, includedInBundle: false, parentName: "Office Bundle", level: 1 },
  { productId: SUB, name: "Printer Bundle", code: null, quantity: 1, listPrice: 8000, includedInBundle: false, parentName: "Office Bundle", level: 1, isBundle: true },
  { productId: "01tPRN000000001AAA", name: "Printer", code: null, quantity: 1, listPrice: 6000, includedInBundle: false, parentProductId: SUB, parentName: "Printer Bundle", level: 2 },
  { productId: "01tMOU000000001AAA", name: "Wireless Mouse", code: null, quantity: 1, listPrice: 3000, includedInBundle: true, parentName: "Office Bundle", level: 1 },
];

test("whole bundle in a prompt is a bundle-level adjustment, never a component one", () => {
  const x = extractWithRules("For the Office Bundle: the whole bundle 10% off, Business Laptop 20% off");
  assert.deepEqual(x.bundle, { kind: "Percentage", value: 10 });
  assert.deepEqual(x.items.map(i => [i.name, i.kind, i.value]), [["Business Laptop", "Percentage", 20]]);
});

test("nested components are matched with their sub-bundle as parent", () => {
  const m = matchComponents(extractWithRules("For the Office Bundle: Printer ₹5,000 off, Printer Bundle priced at ₹7,000"), comps);
  const printer = m.adjustments.find(a => a.productName === "Printer")!;
  assert.equal(printer.parentProductId, SUB);
  assert.equal(printer.kind, "Amount");
  assert.equal(m.adjustments.find(a => a.productName === "Printer Bundle")!.parentProductId, undefined, "the sub-bundle itself sits directly in the top bundle");
});

test("same product under two parents is two adjustments; same parent twice is a duplicate", () => {
  const a = { productId: "01tPRN000000001AAA", productName: "Printer", kind: "Percentage" as const, value: 10 };
  assert.deepEqual(validateAdjustments([a, { ...a, parentProductId: SUB, parentName: "Printer Bundle" }]), []);
  assert.match(validateAdjustments([a, { ...a, value: 5 }])[0], /more than one adjustment/);
  assert.notEqual(componentKey(a), componentKey({ ...a, parentProductId: SUB }));
});

test("bundle-level only is valid; bad values are refused", () => {
  assert.deepEqual(validateAdjustments([], { kind: "Percentage", value: 10 }), []);
  assert.match(validateAdjustments([])[0], /bundle or at least one component/);
  assert.equal(validateBundleLevel({ kind: "Percentage", value: 120 }).length, 1);
  assert.equal(validateBundleLevel({ kind: "Amount", value: -5 }).length, 1);
});

test("breakdown: only the adjusted component changes; included components stay 0", () => {
  const b = bundleBreakdown(comps, [{ productId: "01tLAP000000001AAA", productName: "Business Laptop", kind: "Percentage", value: 20 }, { productId: "01tMOU000000001AAA", productName: "Wireless Mouse", kind: "Override", value: 100 }]);
  const row = (n: string) => b.rows.find(r => r.name === n)!;
  assert.equal(row("Business Laptop").unitPrice, 28000);
  assert.equal(row("Printer").unitPrice, 6000, "unaffected component keeps its list price");
  assert.equal(row("Wireless Mouse").unitPrice, 0, "included component is 0 whatever the adjustment");
});
