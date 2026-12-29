/**
 * Designing this module's own pricing procedure from the scenario.
 * Run: `npx tsx --test lib/pricing-rules/attribute-combination/procedure/design.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScenario, designProcedure, outline, readReference, renderProcedure, type Feature, type ScenarioInput } from "./design";

const p = (name: string, value: string, type = "Parameter", out = false) => `<parameters><input>${!out}</input><name>${name}</name><output>${out}</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label = "Ref Step") => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const STD = p("sectionCount", "0", "Literal") + p("selectedFunction", "Get", "Literal") + p("IsRealTime", "false", "Literal");
// A reference with both contract and schedule variants: only the schedule-driven / price-book / line-level ones may be used.
const REF = `<ExpressionSetDefinition><contextDefinitions>RevSalesTransactionContext</contextDefinitions><versions>
${el("PricingSettings", p("LineItemId", "LineItem") + STD + p("NetUnitPrice", "NetUnitPrice", "Parameter", true))}
${el("ListPrice", p("ContractId", "ItemContract") + p("ListPriceField", "Constant_UnitPrice_Contract_Pricing_Entries_Decision_Table_LP") + p("LookUpId", "CONTRACT_DT", "Literal"), "Contract List")}
${el("ListPrice", p("Product2Id", "Product") + p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP") + p("LookUpId", "PBE_DT", "Literal") + p("HideWaterfall", "false", "Literal") + p("ListPrice", "ListPrice", "Parameter", true), "Price Book Entries")}
${el("AttributeDiscount", p("PriceAdjustmentScheduleId", "ItemContractAttributePasId") + p("InputUnitPrice", "ItemContractPrice"), "Contract Attr")}
${el("AttributeDiscount", p("PriceAdjustmentScheduleId", "AttributePASIdConstant") + p("InputUnitPrice", "NetUnitPrice") + p("LookUpId", "ATTR_DT", "Literal") + p("HideWaterfall", "false", "Literal") + p("NetUnitPrice", "NetUnitPrice", "Parameter", true), "Attribute Discount Entries")}
${el("VolumeDiscount", p("PriceAdjustmentScheduleId", "VolumePASIdConstant") + p("LookUpId", "VOL_DT", "Literal"), "Volume Entries")}
${el("ManualDiscount", p("AdjustmentType", "ItemContractDiscountType") + p("AdjustmentValue", "ItemContractDiscountValue"), "Contract Discount")}
${el("ManualDiscount", p("AdjustmentType", "PercentageStringConstant") + p("AdjustmentValue", "ItemDiscountPercentage") + p("InputUnitPrice", "NetUnitPrice"), "Line Discount")}
<variables><dataType>Text</dataType><name>AttributePASIdConstant</name><type>Constant</type><value>PAS_ATTR</value></variables>
<variables><dataType>Text</dataType><name>VolumePASIdConstant</name><type>Constant</type><value>PAS_VOL</value></variables>
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
<variables><dataType>Text</dataType><name>PercentageStringConstant</name><type>Constant</type><value>Percentage</value></variables>
<variables><dataType>Text</dataType><name>AmountStringConstant</name><type>Constant</type><value>Amount</value></variables>
</versions></ExpressionSetDefinition>`;

const SC: ScenarioInput = {
  procedureName: "Laptop Combo", product: { id: "01tA0000000LAPTOP", name: "Laptop" }, sellingModelTypes: ["OneTime"],
  text: "If the laptop has a 256 GB SSD, apply an additional 10% charge.", ruleLabels: ['Storage == "SSD 256GB" → +10%'], hasAttributeRules: true,
};
const design = (features: Feature[], sc: ScenarioInput = SC) => designProcedure({ scenario: sc, features, reference: readReference(REF), attributeScheduleId: "PAS_PUBLISHED" });

test("the prompt decides the elements: attribute from the rules; volume, tier, manual discount only when asked", () => {
  assert.deepEqual(analyzeScenario(SC).features, ["attribute"]);
  assert.match(analyzeScenario(SC).notes.join(" "), /manual line discounts/);
  const asks = analyzeScenario({ ...SC, text: "Apply a volume discount, tiered pricing and the manual line discount. Round the price." });
  assert.deepEqual(asks.features, ["attribute", "volume", "tier", "manual-discount"]);
  assert.match(asks.notes.join(" "), /no rounding element/);
});

test("reference is read only for element interfaces: the schedule-driven, price-book and line-level variants, never the contract ones", () => {
  const r = readReference(REF);
  assert.equal(r.interfaces.AttributeDiscount?.find(x => x.name === "PriceAdjustmentScheduleId")?.value, "AttributePASIdConstant");
  assert.equal(r.interfaces.ListPrice?.find(x => x.name === "LookUpId")?.value, "PBE_DT");
  assert.equal(r.interfaces.ManualDiscount?.find(x => x.name === "AdjustmentValue")?.value, "ItemDiscountPercentage");
  assert.equal(r.constants.VolumePASIdConstant.value, "PAS_VOL");
});

test("one-time product, attribute rules only: a short procedure of its own, attribute step limited to the product", () => {
  const d = design(["attribute"]);
  assert.deepEqual(d.errors, []);
  assert.deepEqual(outline(d).map(s => `${s.sequence} ${s.label}`), [
    "1 Pricing Setting", "2 List Price", "3 Start From List Price", "4 List Line Amount",
    "5 Laptop Attribute Combinations", "5.1 Laptop Lines Only", "5.2 Attribute Based Adjustment",
    "6 Line Net Total", "7 Quote Subtotal", "8 Quote Total", "9 Save Line Totals",
  ]);
  const attr = d.steps.find(s => s.actionType === "AttributeDiscount")!;
  // Schedule bound to this procedure's own constant (the published schedule); running price as input.
  assert.equal(attr.params!.find(x => x.name === "PriceAdjustmentScheduleId")!.value, "LaptopAttributeScheduleId");
  assert.equal(attr.params!.find(x => x.name === "LookUpId")!.value, "ATTR_DT", "org-specific lookup Id comes from the reference");
  assert.ok(attr.description.includes('Storage == "SSD 256GB" → +10%'));
  assert.deepEqual(d.constants.map(c => `${c.name}=${c.value}`), ["PriceBookListPriceField=UnitPrice", "LaptopAttributeScheduleId=PAS_PUBLISHED"]);
  assert.ok(!d.steps.some(s => s.actionType === "ManualDiscount" || s.actionType === "VolumeDiscount"));
});

test("asked-for elements are added in pricing order; a missing element is an error, not an invented step", () => {
  const labels = outline(design(["attribute", "volume", "manual-discount"])).filter(s => !s.sequence.includes(".")).map(s => s.label);
  assert.deepEqual(labels.slice(4, 8), ["Laptop Attribute Combinations", "Laptop Volume Discount", "Manual Discount (%)", "Manual Discount (Amount)"]);
  assert.match(design(["tier"]).errors.join(" "), /VolumeTierDiscount element isn't configured/);
});

test("recurring selling models get one-time and subscription groups with their own filters", () => {
  const d = designProcedure({ scenario: { ...SC, sellingModelTypes: ["OneTime", "TermDefined"] }, features: ["attribute"], reference: readReference(REF), attributeScheduleId: null });
  const o = outline(d).map(s => `${s.sequence} ${s.label} ${s.element}`);
  assert.ok(o.some(x => /One-Time Lines Group/.test(x)) && o.some(x => /SellingModelType = 'OneTime'/.test(x)));
  assert.ok(o.some(x => /Subscription Lines Group/.test(x)) && o.some(x => /SellingModelType ≠ 'OneTime'/.test(x)));
  assert.match(d.errors.join(" "), /Proration element isn't configured/, "the test reference has no Proration element");
});

test("rendered XML: own envelope, per-parent sequence numbers, escaped product filter, constants", () => {
  const xml = renderProcedure({ apiName: "ABPC_Laptop", label: "Laptop Pricing", description: "d", versionNumber: 2, startDate: "2026-11-27T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing", design: design(["attribute"]) });
  assert.match(xml, /<fullName>ABPC_Laptop_V2<\/fullName>/);
  assert.match(xml, /<rank>2<\/rank>/);
  assert.match(xml, /<name>LaptopAttributeCombinationsFilter<\/name><parentStep>LaptopAttributeCombinations<\/parentStep><resultIncluded>false<\/resultIncluded><sequenceNumber>1<\/sequenceNumber>/);
  assert.match(xml, /<sourceFieldName>Product<\/sourceFieldName><value>&apos;01tA0000000LAPTOP&apos;<\/value>/);
  assert.match(xml, /<name>SaveLineTotals<\/name><resultIncluded>false<\/resultIncluded><sequenceNumber>9<\/sequenceNumber>/);
  assert.match(xml, /<name>LaptopAttributeScheduleId<\/name><output>false<\/output><type>Constant<\/type><value>PAS_PUBLISHED<\/value>/);
  assert.ok(!xml.includes("Ref"), "no reference step is carried over");
});
