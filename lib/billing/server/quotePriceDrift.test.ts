import { test } from "node:test";
import assert from "node:assert/strict";
import { quotePriceDrift } from "./orderBilling";
import type { SalesforceClient } from "@/lib/salesforce/client";

/** Fake org: an order from quote 00000075 whose re-priced lines are given per test. */
function client(lines: { product: string; quote: number; order: number }[], fromQuote = true) {
  const rows = lines.map(l => ({ Product2: { Name: l.product }, TotalPrice: l.order, QuoteLineItemId: "0QL000000000001", QuoteLineItem: { NetTotalPrice: l.quote } }));
  return {
    query: async (soql: string) => {
      if (soql.includes("QuoteId, Quote.QuoteNumber")) return { records: [{ QuoteId: fromQuote ? "0Q0000000000001AAA" : null, Quote: { QuoteNumber: "00000075", GrandTotal: 100 }, TotalAmount: 90 }] };
      if (soql.includes("CurrencyIsoCode FROM Order")) return { records: [{ CurrencyIsoCode: "INR" }] };
      if (soql.includes("FROM CurrencyType")) return { records: [{ DecimalPlaces: 2 }] };
      if (soql.includes("FROM Quote WHERE")) return { records: [{ Pricing_Procedure__c: "Pulse_Fitness_Pricing" }] };
      return { records: [] };
    },
    queryAll: async () => rows,
    describeObject: async () => ({ fields: [] }),
  } as unknown as SalesforceClient;
}

test("order lines re-priced away from their quote lines are reported", async () => {
  const d = await quotePriceDrift(client([{ product: "PF Service Contract", quote: 55000, order: 60000 }, { product: "PF Yoga Mat", quote: 60000, order: 60000 }]), "801000000000001");
  assert.equal(d?.lines.length, 1);
  assert.deepEqual(d?.lines[0], { product: "PF Service Contract", quote: 55000, order: 60000 });
  assert.equal(d?.quoteNumber, "00000075");
});

test("differences inside half a currency unit are not drift", async () => {
  const d = await quotePriceDrift(client([{ product: "PF Gym Management App", quote: 22650, order: 22650.004 }]), "801000000000001");
  assert.equal(d?.lines.length, 0);
});

test("an order that didn't come from a quote has no drift check", async () => {
  assert.equal(await quotePriceDrift(client([], false), "801000000000001"), null);
});
