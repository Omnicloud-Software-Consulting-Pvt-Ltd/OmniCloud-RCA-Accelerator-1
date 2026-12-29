import { test } from "node:test";
import assert from "node:assert/strict";
import { buildQLIPayload } from "./relationshipCreate";
import type { QuoteLineItemFieldSchema } from "@/lib/quotes/types";

// Verified live on p10 (2026-11-17): Salesforce pricing rejects a Term-Defined / Evergreen quote line without PeriodBoundary
// (INVALID_PERIOD_BOUNDARY) and without StartDate ("StartDate and EndDate are required…").
const ref = (apiName: string) => ({ apiName, label: apiName }) as never;
const schema = {
  quoteField: ref("QuoteId"), productField: ref("Product2Id"), pricebookEntryField: ref("PricebookEntryId"), quantityField: ref("Quantity"),
  unitPriceField: ref("UnitPrice"), listPriceField: null, discountField: null, totalPriceField: null, netUnitPriceField: null, netTotalPriceField: null,
  pricingStatusField: null, sellingModelField: null, sellingModelOptionField: null, billingFrequencyField: ref("BillingFrequency"),
  subscriptionTermField: ref("SubscriptionTerm"), periodBoundaryField: ref("PeriodBoundary"), startDateField: ref("StartDate"),
  rootItemField: null, parentItemField: null, pricingModel: "RevenueCloudPricing",
  pricingModelDiagnosis: { model: "RevenueCloudPricing", evidence: { unitPrice: { apiName: "UnitPrice", createable: true, calculated: false } } },
  requiredFieldsNotMapped: [],
} as unknown as QuoteLineItemFieldSchema;
const item = (sellingModelType: string | null) => ({ index: 0, parentIndex: null, rootIndex: 0, path: [0], draft: {
  productId: "01tA", product: { pricebookEntryId: "01uA", listPrice: 49 }, quantity: 1, discountPercent: 0, unitPrice: 49,
  billingFrequency: sellingModelType === "OneTime" ? null : "Monthly", subscriptionTerm: sellingModelType === "OneTime" ? null : 1,
  sellingModelId: null, sellingModelOptionId: null, sellingModelType,
} }) as never;

test("subscription quote lines carry PeriodBoundary Anniversary and the quote's start date", () => {
  for (const type of ["TermDefined", "Evergreen"]) {
    const p = buildQLIPayload(item(type), "0Q0A", schema, null, null, { startDate: "2026-11-17" });
    assert.equal(p.PeriodBoundary, "Anniversary", type);
    assert.equal(p.StartDate, "2026-11-17", type);
  }
});

test("one-time lines get the start date (DRO needs it to assetize, p15 order 00000140) but no PeriodBoundary; orgs without the fields get neither", () => {
  const p = buildQLIPayload(item("OneTime"), "0Q0A", schema, null, null, { startDate: "2026-11-17" });
  assert.equal(p.PeriodBoundary, undefined);
  assert.equal(p.StartDate, "2026-11-17");
  assert.equal(buildQLIPayload(item(null), "0Q0A", schema, null, null, { startDate: "2026-11-17" }).StartDate, undefined, "no selling model → untouched");
  const bare = { ...schema, periodBoundaryField: null, startDateField: null } as QuoteLineItemFieldSchema;
  const q = buildQLIPayload(item("TermDefined"), "0Q0A", bare, null, null, { startDate: "2026-11-17" });
  assert.equal(q.PeriodBoundary, undefined);
  assert.equal(q.StartDate, undefined);
});
