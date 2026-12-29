/**
 * Reusable Tier Based Pricing Procedure: one procedure for every product, Tier Discount on the org's tier schedule.
 * Run: `npx tsx --test lib/pricing-rules/tier-shared/design.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readReference, renderProcedure } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { TIER_SHARED_API_NAME, TIER_SHARED_LABEL, designTierSharedProcedure, tierLookupOf, tierScheduleIdOf } from "./design";

const p = (name: string, value: string, type = "Parameter", out = false) => `<parameters><input>${!out}</input><name>${name}</name><output>${out}</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label: string) => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const TIER = p("PriceAdjustmentScheduleId", "TierPASIdConstant") + p("Product2Id", "Product") + p("ProductSellingModelId", "ProductSellingModel") + p("Quantity", "LineItemQuantity") + p("InputUnitPrice", "NetUnitPrice")
  + p("LookUpName", "Tiered Adjustment Entries", "Literal") + p("LookUpId", "0lDQy000000EMtZMAW", "Literal") + p("LookUpApiName", "Tiered_Adjustment_Tier_Decision_Table", "Literal") + p("HideWaterfall", "false", "Literal") + p("NetUnitPrice", "NetUnitPrice", "Parameter", true);
const REF = `<ExpressionSetDefinition><contextDefinitions>RevSalesTransactionContext</contextDefinitions><versions>
${el("PricingSettings", p("LineItemId", "LineItem"), "Pricing Setting")}
${el("ListPrice", p("Product2Id", "Product") + p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP"), "Price Book Entries")}
${el("VolumeTierDiscount", TIER, "Tier Discount")}
${el("Proration", p("EffectiveFrom", "EffectiveFrom"), "Proration")}
${el("SubscriptionPricing", p("Quantity", "LineItemQuantity") + p("ProrationMultiplier", "PricingTermCount"), "Subscription Pricing")}
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
<variables><dataType>Text</dataType><name>TierPASIdConstant</name><type>Constant</type><value>84XQy000000NsCdMAK</value></variables>
</versions></ExpressionSetDefinition>`;

test("one procedure for every product: Tier Discount on the org's tier schedule, no product filter", () => {
  const ref = readReference(REF);
  assert.equal(tierScheduleIdOf(ref), "84XQy000000NsCdMAK");
  assert.deepEqual(tierLookupOf(ref), { id: "0lDQy000000EMtZMAW", apiName: "Tiered_Adjustment_Tier_Decision_Table", name: "Tiered Adjustment Entries" });
  const d = designTierSharedProcedure(ref);
  assert.deepEqual(d.errors, []);
  assert.equal(d.steps.some(s => s.criteria?.some(c => c.field === "Product")), false);
  const tier = d.steps.find(s => s.actionType === "VolumeTierDiscount")!;
  assert.equal(tier.parent, "AllProductsTierDiscount");
  const sched = tier.params!.find(x => x.name === "PriceAdjustmentScheduleId")!.value;
  assert.equal(d.constants.find(c => c.name === sched)?.value, "84XQy000000NsCdMAK");
  assert.equal(tier.params!.find(x => x.name === "Product2Id")!.value, "Product");
  const order = d.steps.map(s => s.name);
  assert.ok(order.indexOf("LookUpListPrice") < order.indexOf("TierDiscountStep"));
  assert.ok(order.indexOf("TierDiscountStep") < order.indexOf("QuoteTotal"));
  const xml = renderProcedure({ apiName: TIER_SHARED_API_NAME, label: TIER_SHARED_LABEL, versionNumber: 1, design: d, description: "x", startDate: "2026-12-03T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing" });
  assert.match(xml, /<fullName>Reusable_Tier_Based_Pricing_Procedure_V1<\/fullName>/);
  assert.match(xml, /<actionType>VolumeTierDiscount<\/actionType>/);
  assert.doesNotMatch(xml, /<sourceFieldName>Product<\/sourceFieldName>/);
});

test("no tier schedule in the org: a plain error", () => {
  const ref = readReference(REF.replace(/<variables><dataType>Text<\/dataType><name>TierPASIdConstant[\s\S]*?<\/variables>/, ""));
  assert.match(designTierSharedProcedure(ref).errors.join(" "), /tier schedule/);
});
