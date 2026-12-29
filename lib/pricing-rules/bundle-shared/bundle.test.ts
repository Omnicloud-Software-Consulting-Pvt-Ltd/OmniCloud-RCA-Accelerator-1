/**
 * Reusable Bundle Based Pricing: prompt → component adjustments, matching to real components, prices, procedure design.
 * Run: `npx tsx --test lib/pricing-rules/bundle-shared/bundle.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readReference, renderProcedure } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { bundleBreakdown, componentPrice, includedAdjusted, extractWithRules, matchComponents, readExtraction, validateAdjustments, type BundleComponent } from "./bundle";
import { BUNDLE_SHARED_API_NAME, BUNDLE_SHARED_LABEL, bundleElementOf, bundleLookupOf, bundleScheduleIdOf, designBundleSharedProcedure } from "./design";

const COMPONENTS: BundleComponent[] = [
  { productId: "01t000000000001AAA", name: "Laptop", code: null, quantity: 1, listPrice: 85000 },
  { productId: "01t000000000002AAA", name: "Mouse", code: null, quantity: 1, listPrice: 1500 },
  { productId: "01t000000000003AAA", name: "Warranty", code: null, quantity: 1, listPrice: 5000 },
  { productId: "01t000000000004AAA", name: "Printer Bundle", code: null, quantity: 1, listPrice: 12000 },
];

test("prompt: bundle name and component adjustments (% off, amount off, override)", () => {
  const x = extractWithRules("Bundle based pricing for Laptop Pro Bundle: Warranty 10% off, Mouse ₹500 off, Printer Bundle priced at ₹10,000.");
  assert.equal(x.bundleName, "Laptop Pro Bundle");
  assert.deepEqual(x.items, [{ name: "Warranty", kind: "Percentage", value: 10 }, { name: "Mouse", kind: "Amount", value: 500 }, { name: "Printer Bundle", kind: "Override", value: 10000 }]);
  const m = matchComponents(x, COMPONENTS);
  assert.deepEqual(m.adjustments.map(a => [a.productName, a.kind, a.value]), [["Warranty", "Percentage", 10], ["Mouse", "Amount", 500], ["Printer Bundle", "Override", 10000]]);
  assert.deepEqual(m.notes, []);
});

test("'all components' applies to the rest; unknown components are reported, never invented", () => {
  const x = extractWithRules("For the Laptop Pro Bundle give the Mouse 20% discount, Keyboard 5% off and all other components 5% off");
  const m = matchComponents(x, COMPONENTS);
  assert.deepEqual(m.adjustments.map(a => [a.productName, a.value]), [["Mouse", 20], ["Laptop", 5], ["Warranty", 5], ["Printer Bundle", 5]]);
  assert.match(m.notes.join(" "), /"Keyboard" isn't a component/);
});

test("prices, validation and AI answers", () => {
  assert.equal(componentPrice(5000, { kind: "Percentage", value: 10 }), 4500);
  assert.equal(componentPrice(1500, { kind: "Amount", value: 2000 }), 0);
  assert.equal(componentPrice(12000, { kind: "Override", value: 10000 }), 10000);
  const b = bundleBreakdown(COMPONENTS, [{ productId: "01t000000000003AAA", productName: "Warranty", kind: "Percentage", value: 10 }]);
  assert.equal(b.listTotal, 103500);
  assert.equal(b.total, 103000);
  assert.match(validateAdjustments([]).join(" "), /at least one/);
  assert.match(validateAdjustments([{ productId: "x", productName: "Mouse", kind: "Percentage", value: 150 }]).join(" "), /over 100/);
  const ai = readExtraction({ bundleName: " Laptop Pro Bundle ", items: [{ name: "Mouse", kind: "Amount", value: "300" }, { kind: "Percentage" }], all: { kind: "Percentage", value: 5 } });
  assert.deepEqual([ai.bundleName, ai.items.length, ai.items[0].value, ai.all?.value], ["Laptop Pro Bundle", 1, 300, 5]);
});

const p = (name: string, value: string, type = "Parameter", out = false) => `<parameters><input>${!out}</input><name>${name}</name><output>${out}</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label: string) => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const BUNDLE = p("PriceAdjustmentScheduleId", "BundlePASIdConstant") + p("ProductId", "Product") + p("ParentProductId", "MainItemProduct") + p("RootBundleId", "RootItemProduct") + p("InputUnitPrice", "NetUnitPrice")
  + p("LookUpName", "Bundle Based Adjustment Entries", "Literal") + p("LookUpId", "0lDQy000000EMtbMAG", "Literal") + p("LookUpApiName", "Bundle_Based_Adjustment_Decision_Table", "Literal") + p("HideWaterfall", "false", "Literal") + p("NetUnitPrice", "NetUnitPrice", "Parameter", true);
const REF = `<ExpressionSetDefinition><contextDefinitions>RevSalesTransactionContext</contextDefinitions><versions>
${el("PricingSettings", p("LineItemId", "LineItem"), "Pricing Setting")}
${el("ListPrice", p("Product2Id", "Product") + p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP"), "Price Book Entries")}
${el("BundleDiscount", BUNDLE, "Bundle Based Adjustment Entries")}
${el("Proration", p("EffectiveFrom", "EffectiveFrom"), "Proration")}
${el("SubscriptionPricing", p("Quantity", "LineItemQuantity") + p("ProrationMultiplier", "PricingTermCount"), "Subscription Pricing")}
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
<variables><dataType>Text</dataType><name>BundlePASIdConstant</name><type>Constant</type><value>84XQy000000NsCcMAK</value></variables>
</versions></ExpressionSetDefinition>`;

test("one procedure for every bundle: Bundle Discount on the org's bundle schedule, no product filter", () => {
  const ref = readReference(REF);
  assert.equal(bundleScheduleIdOf(ref), "84XQy000000NsCcMAK");
  assert.deepEqual(bundleLookupOf(bundleElementOf(REF)), { id: "0lDQy000000EMtbMAG", apiName: "Bundle_Based_Adjustment_Decision_Table", name: "Bundle Based Adjustment Entries" });
  const d = designBundleSharedProcedure(ref, REF);
  assert.deepEqual(d.errors, []);
  assert.equal(d.steps.some(s => s.criteria?.some(c => c.field === "Product")), false);
  const step = d.steps.find(s => s.actionType === "BundleDiscount")!;
  const sched = step.params!.find(x => x.name === "PriceAdjustmentScheduleId")!.value;
  assert.equal(d.constants.find(c => c.name === sched)?.value, "84XQy000000NsCcMAK");
  assert.equal(step.params!.find(x => x.name === "ParentProductId")!.value, "MainItemProduct");
  const order = d.steps.map(s => s.name);
  assert.ok(order.indexOf("LookUpListPrice") < order.indexOf("BundleDiscountStep"));
  assert.ok(order.indexOf("BundleDiscountStep") < order.indexOf("QuoteTotal"));
  const xml = renderProcedure({ apiName: BUNDLE_SHARED_API_NAME, label: BUNDLE_SHARED_LABEL, versionNumber: 1, design: d, description: "x", startDate: "2026-12-03T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing" });
  assert.match(xml, /<actionType>BundleDiscount<\/actionType>/);
  assert.match(xml, /<fullName>Reusable_Bundle_Based_Pricing_Procedure_V1<\/fullName>/);
  assert.match(designBundleSharedProcedure(readReference(REF), REF.replace(/<actionType>BundleDiscount<\/actionType>/, "<actionType>X</actionType>")).errors.join(" "), /Bundle Discount step/);
});

test("components included in the bundle price are 0 and their adjustments are flagged", () => {
  const comps = COMPONENTS.map(c => ({ ...c, includedInBundle: c.name !== "Printer Bundle" }));
  const adjs = [{ productId: "01t000000000002AAA", productName: "Mouse", kind: "Amount" as const, value: 2 }, { productId: "01t000000000004AAA", productName: "Printer Bundle", kind: "Percentage" as const, value: 10 }];
  const b = bundleBreakdown(comps, adjs);
  assert.equal(b.rows.find(r => r.name === "Mouse")!.unitPrice, 0);
  assert.equal(b.rows.find(r => r.name === "Mouse")!.included, true);
  assert.equal(b.rows.find(r => r.name === "Printer Bundle")!.unitPrice, 10800);
  assert.deepEqual(includedAdjusted(comps, adjs).map(c => c.name), ["Mouse"]);
});

test("hyphenated names keep their letters (\"BP-A\" is not the word \"a\") and all three discount kinds are read", () => {
  const comps: BundleComponent[] = ["RCA BP-A Laptop", "RCA BP-A Monitor", "RCA BP-A Docking Station", "RCA BP-A Keyboard"].map((name, i) => ({ productId: `01t00000000000${i}AAA`, name, code: null, quantity: 1, listPrice: 100 }));
  const x = extractWithRules("For the RCA BP Basic Kit bundle: the whole bundle ₹100 off, RCA BP-A Laptop price override ₹900, RCA BP-A Monitor 10% off, RCA BP-A Docking Station ₹30 off");
  assert.equal(x.bundleName, "RCA BP Basic Kit bundle");
  assert.deepEqual(x.bundle, { kind: "Amount", value: 100 });
  const m = matchComponents(x, comps);
  assert.deepEqual(m.notes, []);
  assert.deepEqual(m.adjustments.map(a => [a.productName, a.kind, a.value]), [["RCA BP-A Laptop", "Override", 900], ["RCA BP-A Monitor", "Percentage", 10], ["RCA BP-A Docking Station", "Amount", 30]]);
});

test("a name missing a word still matches when exactly one component holds all its words; never when two do", () => {
  const comps: BundleComponent[] = [{ productId: "01t000000000001AAA", name: "Shield for Email", code: null, quantity: 1, listPrice: 10 }, { productId: "01t000000000002AAA", name: "Shield Pro", code: null, quantity: 1, listPrice: 10 }];
  assert.deepEqual(matchComponents({ bundleName: "B", items: [{ name: "Shield Email", kind: "Percentage", value: 5 }], all: null, bundle: null, notes: [] }, comps).adjustments.map(a => a.productName), ["Shield for Email"]);
  assert.equal(matchComponents({ bundleName: "B", items: [{ name: "Shield", kind: "Percentage", value: 5 }], all: null, bundle: null, notes: [] }, comps).adjustments.length, 0);
});
