/**
 * Reusable Manual Discount Pricing Procedure: one procedure for every product, applying the discount typed on the line.
 * Run: `npx tsx --test lib/pricing-rules/manual-discount/design.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readReference, renderProcedure } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { MANUAL_API_NAME, MANUAL_LABEL, designManualDiscountProcedure, readOptions } from "./design";

const p = (name: string, value: string, type = "Parameter", out = false) => `<parameters><input>${!out}</input><name>${name}</name><output>${out}</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label: string) => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const MANUAL = p("AdjustmentType", "AmountStringConstant") + p("AdjustmentValue", "ItemDiscountAmount") + p("Quantity", "LineItemQuantity") + p("InputUnitPrice", "NetUnitPrice") + p("HideWaterfall", "false", "Literal") + p("NetUnitPrice", "NetUnitPrice", "Parameter", true);
const REF = `<ExpressionSetDefinition><contextDefinitions>RevSalesTransactionContext</contextDefinitions><versions>
${el("PricingSettings", p("LineItemId", "LineItem"), "Pricing Setting")}
${el("ListPrice", p("Product2Id", "Product") + p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP"), "Price Book Entries")}
${el("ManualDiscount", p("AdjustmentType", "AmountStringConstant") + p("AdjustmentValue", "ItemContractDiscountValue"), "Contract Discount")}
${el("ManualDiscount", MANUAL, "Manual Discount")}
${el("Proration", p("EffectiveFrom", "EffectiveFrom"), "Proration")}
${el("SubscriptionPricing", p("Quantity", "LineItemQuantity") + p("ProrationMultiplier", "PricingTermCount"), "Subscription Pricing")}
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
<variables><dataType>Text</dataType><name>PercentageStringConstant</name><type>Constant</type><value>Percentage</value></variables>
<variables><dataType>Text</dataType><name>AmountStringConstant</name><type>Constant</type><value>Amount</value></variables>
</versions></ExpressionSetDefinition>`;

test("one procedure for every product: no product filter, percent then amount from the line, grouped like the default procedure", () => {
  const d = designManualDiscountProcedure(readReference(REF), { percent: true, amount: true });
  assert.deepEqual(d.errors, []);
  assert.equal(d.steps.some(s => s.criteria?.some(c => c.field === "Product")), false);
  const manual = d.steps.filter(s => s.actionType === "ManualDiscount");
  assert.deepEqual(manual.map(s => s.name), ["LineDiscountPercent", "LineDiscountAmount"]);
  assert.ok(manual.every(s => s.parent === "ManualLineDiscount"));
  const value = (name: string) => manual.find(s => s.name === name)!.params!.find(x => x.name === "AdjustmentValue")!.value;
  assert.equal(value("LineDiscountPercent"), "ItemDiscountPercentage");
  assert.equal(value("LineDiscountAmount"), "ItemDiscountAmount");
  const filter = d.steps.find(s => s.kind === "filter" && s.parent === "ManualLineDiscount")!;
  assert.deepEqual(filter.criteria, [{ field: "ItemPricingSource", operator: "NotEquals", value: "'LastTransaction'" }]);
  // The contract discount element isn't used.
  assert.ok(!JSON.stringify(d.steps).includes("ItemContractDiscountValue"));
  // List price first, totals after the discount.
  const order = d.steps.map(s => s.name);
  assert.ok(order.indexOf("LookUpListPrice") < order.indexOf("LineDiscountPercent"));
  assert.ok(order.indexOf("LineDiscountAmount") < order.indexOf("QuoteTotal"));
});

test("percent only / amount only / neither", () => {
  const ref = readReference(REF);
  assert.deepEqual(designManualDiscountProcedure(ref, { percent: true, amount: false }).steps.filter(s => s.actionType === "ManualDiscount").map(s => s.name), ["LineDiscountPercent"]);
  assert.deepEqual(designManualDiscountProcedure(ref, { percent: false, amount: true }).steps.filter(s => s.actionType === "ManualDiscount").map(s => s.name), ["LineDiscountAmount"]);
  assert.match(designManualDiscountProcedure(ref, { percent: false, amount: false }).errors.join(" "), /at least one/);
});

test("renders as its own expression set with the reusable name", () => {
  const design = designManualDiscountProcedure(readReference(REF), { percent: true, amount: true });
  const xml = renderProcedure({ apiName: MANUAL_API_NAME, label: MANUAL_LABEL, versionNumber: 1, design, description: "x", startDate: "2026-12-02T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing" });
  assert.match(xml, /<fullName>Reusable_Manual_Discount_Pricing_Procedure_V1<\/fullName>/);
  assert.match(xml, /<sourceFieldName>ItemPricingSource<\/sourceFieldName>/);
  assert.doesNotMatch(xml, /<sourceFieldName>Product<\/sourceFieldName>/);
});

test("options default to both", () => {
  assert.deepEqual(readOptions({}), { percent: true, amount: true });
  assert.deepEqual(readOptions({ options: { amount: false } }), { percent: true, amount: false });
});

test("chosen products: product OR filter AND not-last-transaction; other products keep only list price and totals", () => {
  const products = [{ id: "01tQy00000Ye5AHIAZ", name: "Gaming Laptop Xtreme" }, { id: "01tQy00000YeIqfIAF", name: "Wireless Mechanical Keyboard" }];
  const d = designManualDiscountProcedure(readReference(REF), { percent: true, amount: false, products }, "Partner Manual Discount");
  assert.deepEqual(d.errors, []);
  const filter = d.steps.find(s => s.kind === "filter" && s.parent === "ManualLineDiscount")!;
  assert.deepEqual(filter.criteria!.map(c => c.field), ["Product", "Product", "ItemPricingSource"]);
  assert.equal(filter.conditionLogic, "(1 OR 2) AND 3");
  const one = designManualDiscountProcedure(readReference(REF), { percent: true, amount: true, products: products.slice(0, 1) });
  assert.equal(one.steps.find(s => s.kind === "filter" && s.parent === "ManualLineDiscount")!.conditionLogic, "1 AND 2");
  const xml = renderProcedure({ apiName: "Partner_Manual_Discount", label: "Partner Manual Discount", versionNumber: 1, design: d, description: "x", startDate: "2026-12-02T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing" });
  assert.match(xml, /<conditionLogic>\(1 OR 2\) AND 3<\/conditionLogic>/);
});

test("renewal and amendment lines too: products without the last-transaction criterion; every product needs no group", () => {
  const products = [{ id: "01tQy00000Ye5AHIAZ", name: "Gaming Laptop Xtreme" }, { id: "01tQy00000YeIqfIAF", name: "Wireless Mechanical Keyboard" }];
  const d = designManualDiscountProcedure(readReference(REF), { percent: true, amount: true, products, includeLastTransaction: true });
  const filter = d.steps.find(s => s.kind === "filter" && s.parent === "ManualLineDiscount")!;
  assert.deepEqual(filter.criteria!.map(c => c.field), ["Product", "Product"]);
  assert.equal(filter.conditionLogic, "1 OR 2");
  const all = designManualDiscountProcedure(readReference(REF), { percent: true, amount: true, includeLastTransaction: true });
  assert.deepEqual(all.errors, []);
  assert.equal(all.steps.some(s => s.name === "ManualLineDiscount"), false);
  assert.ok(all.steps.filter(s => s.actionType === "ManualDiscount").every(s => !s.parent));
});
