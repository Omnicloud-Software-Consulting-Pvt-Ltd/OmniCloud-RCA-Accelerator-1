/**
 * Reusable Volume Based Pricing: range pricing and the one reusable procedure on the org's volume schedule.
 * Run: `npx tsx --test lib/pricing-rules/volume-shared/volume.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readReference, renderProcedure } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { extractWithRules, type TierRow } from "@/lib/pricing-rules/tier-shared/tiers";
import { bandFor, rangePrice } from "./pricing";
import { VOLUME_SHARED_API_NAME, VOLUME_SHARED_LABEL, designVolumeSharedProcedure, volumeLookupOf, volumeScheduleIdOf } from "./design";

const BANDS: TierRow[] = [
  { from: 1, to: 10, kind: "Percentage", value: 10 },
  { from: 11, to: 20, kind: "Percentage", value: 20 },
  { from: 21, to: null, kind: "Override", value: 60000 },
];

test("range: every unit gets the rate of the band the quantity falls in", () => {
  assert.deepEqual([rangePrice(85000, 5, BANDS).averageUnitPrice, rangePrice(85000, 5, BANDS).total], [76500, 382500]);
  assert.deepEqual([rangePrice(85000, 15, BANDS).averageUnitPrice, rangePrice(85000, 15, BANDS).total], [68000, 1020000]);
  assert.deepEqual([rangePrice(85000, 25, BANDS).averageUnitPrice, rangePrice(85000, 25, BANDS).total], [60000, 1500000]);
  // Outside every band: list price.
  const gap = rangePrice(100, 3, [{ from: 5, to: null, kind: "Amount", value: 10 }]);
  assert.equal(gap.averageUnitPrice, 100);
  assert.equal(gap.bands[0].tier, null);
  assert.equal(bandFor(10, BANDS)?.value, 10);
  assert.equal(bandFor(11, BANDS)?.value, 20);
  assert.equal(rangePrice(100, 0, BANDS).total, 0);
});

test("a volume prompt is read into bands", () => {
  const x = extractWithRules("Create volume based pricing for Gaming Laptop Xtreme: if the quantity is 1 to 10, give 10% discount; 11 to 20, give 20% discount; above 20, give 25% discount.");
  assert.equal(x.productName, "Gaming Laptop Xtreme");
  assert.deepEqual(x.tiers.map(t => [t.from, t.to, t.kind, t.value]), [[1, 10, "Percentage", 10], [11, 20, "Percentage", 20], [21, null, "Percentage", 25]]);
});

const p = (name: string, value: string, type = "Parameter", out = false) => `<parameters><input>${!out}</input><name>${name}</name><output>${out}</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label: string) => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const VOL = p("PriceAdjustmentScheduleId", "VolumePASIdConstant") + p("LowerBound", "LineItemQuantity") + p("UpperBound", "LineItemQuantity") + p("Product2Id", "Product") + p("ProductSellingModelId", "ProductSellingModel")
  + p("InputUnitPrice", "NetUnitPrice") + p("LookUpName", "Volume Discount Entries", "Literal") + p("LookUpId", "0lDQy000000EMtYMAW", "Literal") + p("LookUpApiName", "Price_Adjustment_Tier_Decision_Table", "Literal") + p("NetUnitPrice", "NetUnitPrice", "Parameter", true);
const CONTRACT_VOL = p("Id", "ItemContract") + p("ItemId", "Product") + p("LookUpApiName", "Contract_Pricing_Volume_Tiers", "Literal");
const REF = `<ExpressionSetDefinition><contextDefinitions>RevSalesTransactionContext</contextDefinitions><versions>
${el("PricingSettings", p("LineItemId", "LineItem"), "Pricing Setting")}
${el("ListPrice", p("Product2Id", "Product") + p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP"), "Price Book Entries")}
${el("VolumeDiscount", CONTRACT_VOL, "Volume Discount")}
${el("VolumeDiscount", VOL, "Volume Discount Entries")}
${el("Proration", p("EffectiveFrom", "EffectiveFrom"), "Proration")}
${el("SubscriptionPricing", p("Quantity", "LineItemQuantity") + p("ProrationMultiplier", "PricingTermCount"), "Subscription Pricing")}
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
<variables><dataType>Text</dataType><name>VolumePASIdConstant</name><type>Constant</type><value>84XQy000000NsCeMAK</value></variables>
</versions></ExpressionSetDefinition>`;

test("one procedure for every product: the schedule-based Volume Discount step, no product filter", () => {
  const ref = readReference(REF);
  assert.equal(volumeScheduleIdOf(ref), "84XQy000000NsCeMAK");
  assert.deepEqual(volumeLookupOf(ref), { id: "0lDQy000000EMtYMAW", apiName: "Price_Adjustment_Tier_Decision_Table", name: "Volume Discount Entries" });
  const d = designVolumeSharedProcedure(ref);
  assert.deepEqual(d.errors, []);
  assert.equal(d.steps.some(s => s.criteria?.some(c => c.field === "Product")), false);
  const vol = d.steps.find(s => s.actionType === "VolumeDiscount")!;
  const sched = vol.params!.find(x => x.name === "PriceAdjustmentScheduleId")!.value;
  assert.equal(d.constants.find(c => c.name === sched)?.value, "84XQy000000NsCeMAK");
  // The contract-pricing volume element is not used.
  assert.ok(!JSON.stringify(d.steps).includes("Contract_Pricing_Volume_Tiers"));
  const order = d.steps.map(s => s.name);
  assert.ok(order.indexOf("LookUpListPrice") < order.indexOf("VolumeDiscountStep"));
  assert.ok(order.indexOf("VolumeDiscountStep") < order.indexOf("QuoteTotal"));
  const xml = renderProcedure({ apiName: VOLUME_SHARED_API_NAME, label: VOLUME_SHARED_LABEL, versionNumber: 1, design: d, description: "x", startDate: "2026-12-03T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing" });
  assert.match(xml, /<fullName>Reusable_Volume_Based_Pricing_Procedure_V1<\/fullName>/);
  assert.doesNotMatch(xml, /<sourceFieldName>Product<\/sourceFieldName>/);
});
