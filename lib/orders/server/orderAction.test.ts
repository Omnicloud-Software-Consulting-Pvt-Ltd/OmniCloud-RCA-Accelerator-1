import { test } from "node:test";
import assert from "node:assert/strict";
import type { DescribeResult } from "@/lib/salesforce/client";
import { findOrderActionField } from "@/lib/orders/server/orderAction";
import { buildOrderItemPayload, type FlatDraftItem } from "@/lib/orders/bundles/relationshipCreate";
import type { OrderItemFieldSchema } from "@/lib/orders/types";

const describe = (fields: Record<string, unknown>[]) => ({ name: "OrderItem", fields } as unknown as DescribeResult);

test("finds the required OrderItem → OrderAction lookup", () => {
  const f = findOrderActionField(describe([
    { name: "OrderId", type: "reference", referenceTo: ["Order"], createable: true, nillable: false },
    { name: "OrderActionId", type: "reference", referenceTo: ["OrderAction"], createable: true, nillable: false },
  ]));
  assert.deepEqual(f, { name: "OrderActionId", required: true });
});

test("orgs without an Order Action lookup need nothing", () => {
  assert.equal(findOrderActionField(describe([{ name: "OrderId", type: "reference", referenceTo: ["Order"], createable: true }])), null);
});

test("the Order Action Id is stamped on every built order product payload", () => {
  const item = { draft: { productId: "01t1", quantity: 1, unitPrice: 10, discountPercent: 0, product: { pricebookEntryId: "01u1", listPrice: 10 } }, index: 0, parentIndex: null, rootIndex: 0, path: [] } as unknown as FlatDraftItem;
  const schema = { orderField: { apiName: "OrderId" }, pricebookEntryField: { apiName: "PricebookEntryId" }, quantityField: { apiName: "Quantity" }, unitPriceField: { apiName: "UnitPrice" }, unitPriceWritable: true } as unknown as OrderItemFieldSchema;
  const payload = buildOrderItemPayload(item, "801x", schema, null, null, { OrderActionId: "0YXx" });
  assert.equal(payload.OrderActionId, "0YXx");
  assert.equal(payload.OrderId, "801x");
});

test("per-line fields (Period Boundary) and $0 for components included in the bundle price", () => {
  const schema = { orderField: { apiName: "OrderId" }, pricebookEntryField: { apiName: "PricebookEntryId" }, quantityField: { apiName: "Quantity" }, unitPriceField: { apiName: "UnitPrice" }, unitPriceWritable: true } as unknown as OrderItemFieldSchema;
  const mk = (over: Record<string, unknown>) => ({ draft: { productId: "01t1", quantity: 1, unitPrice: 99.99, discountPercent: 0, product: { pricebookEntryId: "01u1", listPrice: 99.99 }, ...over }, index: 1, parentIndex: 0, rootIndex: 0, path: [] } as unknown as FlatDraftItem);
  const perLine = (i: FlatDraftItem) => (/evergreen|term/i.test(i.draft.sellingModelType ?? "") ? { PeriodBoundary: "Anniversary" } : {});
  const included = buildOrderItemPayload(mk({ pricingInclusion: true, sellingModelType: "Evergreen" }), "801x", schema, "802p", "802p", perLine);
  assert.equal(included.UnitPrice, 0);
  assert.equal(included.PeriodBoundary, "Anniversary");
  const standalone = buildOrderItemPayload(mk({ pricingInclusion: false, sellingModelType: "OneTime" }), "801x", schema, null, null, perLine);
  assert.equal(standalone.UnitPrice, 99.99);
  assert.equal(standalone.PeriodBoundary, undefined);
});
