/**
 * The shared attribute pricing procedure: one procedure for every product, with no product Id or product filter.
 * Run: `npx tsx --test lib/pricing-rules/attribute-shared/design.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readReference, renderProcedure } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { SHARED_API_NAME, SHARED_LABEL, designSharedProcedure } from "./design";

const p = (name: string, value: string, type = "Parameter", out = false) => `<parameters><input>${!out}</input><name>${name}</name><output>${out}</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label: string) => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const REF = `<ExpressionSetDefinition><contextDefinitions>RevSalesTransactionContext</contextDefinitions><versions>
${el("PricingSettings", p("LineItemId", "LineItem"), "Pricing Setting")}
${el("ListPrice", p("Product2Id", "Product") + p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP") + p("LookUpId", "PBE_DT", "Literal"), "Price Book Entries")}
${el("AttributeDiscount", p("PriceAdjustmentScheduleId", "AttributePASIdConstant") + p("ProductId", "Product") + p("AttributeName", "Attribute") + p("AttributeValue", "AttributeValue") + p("InputUnitPrice", "NetUnitPrice") + p("LookUpId", "ATTR_DT", "Literal"), "Attribute Discount Entries")}
${el("Proration", p("EffectiveFrom", "EffectiveFrom"), "Proration")}
${el("SubscriptionPricing", p("Quantity", "LineItemQuantity") + p("ProrationMultiplier", "PricingTermCount"), "Subscription Pricing")}
<variables><dataType>Text</dataType><name>AttributePASIdConstant</name><type>Constant</type><value>PAS_ATTR</value></variables>
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
</versions></ExpressionSetDefinition>`;

test("one procedure for every product: no product Id, no product filter; the attribute step reads each line's own product", () => {
  const d = designSharedProcedure(readReference(REF), "PAS_PUBLISHED");
  assert.deepEqual(d.errors, []);
  const filters = d.steps.filter(s => s.kind === "filter");
  assert.ok(filters.length > 0);
  for (const f of filters) assert.ok(!f.criteria!.some(c => c.field === "Product"), `filter ${f.name} must not test the product`);
  const attrFilter = filters.find(f => f.parent?.startsWith("AllProducts"))!;
  assert.deepEqual(attrFilter.criteria, [{ field: "ItemPricingSource", operator: "NotEquals", value: "'LastTransaction'" }]);
  const attr = d.steps.find(s => s.actionType === "AttributeDiscount")!;
  assert.equal(attr.params!.find(x => x.name === "ProductId")?.value, "Product", "the line's own product (context tag), not a fixed Id");
  assert.ok(d.constants.some(c => c.value === "PAS_PUBLISHED"), "reads the schedule the records are published to");
  // Every selling model: one-time and recurring lines both get a line total.
  assert.ok(d.steps.some(s => s.name === "OneTimeLineNetTotal") && d.steps.some(s => s.name === "SubscriptionTotal"));

  const xml = renderProcedure({ apiName: SHARED_API_NAME, label: SHARED_LABEL, description: "d", versionNumber: 1, startDate: "2026-12-01T00:00:00.000Z", contextDefinition: "RevSalesTransactionContext", usageSubtype: "RevenueCloud", processType: "DefaultPricing", design: d });
  assert.ok(!/01t[A-Za-z0-9]{12,15}/.test(xml), "no Product2 Id anywhere in the procedure");
  assert.ok(!/<sourceFieldName>Product<\/sourceFieldName>/.test(xml));
});
