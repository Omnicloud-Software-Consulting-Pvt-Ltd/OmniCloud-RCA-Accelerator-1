/**
 * Pending quote lines show the configured attribute-based price (display only) before the quote is saved.
 * Run: `npx tsx --test lib/quotes/pricing/attributeDisplayPrice.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { displayLineTotal, displayUnitPrice, sumDraftTreeTotal } from "./calc";
import type { QuoteLineItemDraft } from "@/lib/quotes/types";

const line = (p: Partial<QuoteLineItemDraft>): QuoteLineItemDraft => ({ quantity: 1, discountPercent: 0, unitPrice: 1049, pricingInclusion: false, children: [], ...p } as QuoteLineItemDraft);

test("a configured attribute price drives the line and quote totals; the Sales Price sent to Salesforce is unchanged", () => {
  const l = line({ quantity: 2, attributePrice: { unitPrice: 5549, listPrice: 1049, adjustments: ["Storage = SSD Hard Drive 256GB +4,500"], source: "Laptop Attribute Pricing Combination v4" } });
  assert.equal(displayUnitPrice(l), 5549);
  assert.equal(displayLineTotal(l), 11098);
  assert.equal(l.unitPrice, 1049, "the draft's Sales Price stays the list price");
  assert.equal(displayLineTotal({ ...l, discountPercent: 10 }), 9988.2, "the line discount applies after the attribute price");
  assert.equal(sumDraftTreeTotal([l, line({})]), 11098 + 1049);
});

test("lines without an attribute price keep the old behavior", () => {
  assert.equal(displayLineTotal(line({ quantity: 3, discountPercent: 50 })), 1573.5);
  assert.equal(displayLineTotal(line({ pricingInclusion: true, attributePrice: { unitPrice: 9, listPrice: 1, adjustments: [], source: "x" } })), 0);
});
