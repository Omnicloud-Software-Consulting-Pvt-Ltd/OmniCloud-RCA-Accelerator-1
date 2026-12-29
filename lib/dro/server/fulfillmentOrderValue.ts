import type { SalesforceClient } from "@/lib/salesforce/client";
import { idList, n, s } from "@/lib/usage/server/soql";

type Row = Record<string, unknown>;
const rel = (r: Row, name: string) => (r[name] as Row | null) ?? null;

export interface FulfillmentOrderValue {
  fulfillmentOrder: { id: string; number: string | null; totalAmount: number | null; productAmount: number | null; taxAmount: number | null; currency: string | null };
  lines: { id: string; product: string | null; quantity: number | null; unitPrice: number | null; totalPrice: number | null }[];
  order: { id: string; number: string | null; totalAmount: number | null; lines: { product: string | null; quantity: number | null; unitPrice: number | null; totalPrice: number | null }[] } | null;
  /** True when every fulfillment line is unpriced — the normal result of DRO decomposition into Technical products. */
  unpriced: boolean;
}

/**
 * READ-ONLY. A fulfillment order's totals are Salesforce roll-ups of its lines; DRO decomposition creates those lines for Technical
 * products WITHOUT a price (UnitPrice 0, verified p13 2026-11-20 on FO-0012..0016), so the totals are 0. The commercial value lives on
 * the source Order — returned here so the UI can show it next to the zeros instead of leaving them unexplained.
 */
export async function fulfillmentOrderValue(client: SalesforceClient, foId: string): Promise<FulfillmentOrderValue> {
  const fo = (await client.query<Row>(`SELECT Id, FulfillmentOrderNumber, OrderId, TotalAmount, TotalProductAmount, TotalTaxAmount FROM FulfillmentOrder WHERE Id = ${idList([foId])} LIMIT 1`)).records[0];
  if (!fo) throw Object.assign(new Error("Fulfillment order not found in this org."), { status: 404 });
  let currency: string | null = null;
  try { currency = s((await client.query<Row>(`SELECT CurrencyIsoCode FROM FulfillmentOrder WHERE Id = ${idList([foId])}`)).records[0] ?? {}, "CurrencyIsoCode"); } catch { /* single-currency org */ }
  const lineRows = await client.queryAll<Row>(`SELECT Id, Product2.Name, Quantity, UnitPrice, TotalPrice FROM FulfillmentOrderLineItem WHERE FulfillmentOrderId = ${idList([foId])} LIMIT 500`);
  const lines = lineRows.map(r => ({ id: s(r, "Id")!, product: (rel(r, "Product2")?.Name as string | undefined) ?? null, quantity: n(r, "Quantity"), unitPrice: n(r, "UnitPrice"), totalPrice: n(r, "TotalPrice") }));
  let order: FulfillmentOrderValue["order"] = null;
  const orderId = s(fo, "OrderId");
  if (orderId) {
    const o = (await client.query<Row>(`SELECT Id, OrderNumber, TotalAmount, (SELECT Product2.Name, Quantity, UnitPrice, TotalPrice FROM OrderItems) FROM Order WHERE Id = ${idList([orderId])} LIMIT 1`)).records[0];
    if (o) {
      const items = ((rel(o, "OrderItems")?.records as Row[] | undefined) ?? []).map(i => ({ product: (rel(i, "Product2")?.Name as string | undefined) ?? null, quantity: n(i, "Quantity"), unitPrice: n(i, "UnitPrice"), totalPrice: n(i, "TotalPrice") }));
      order = { id: orderId, number: s(o, "OrderNumber"), totalAmount: n(o, "TotalAmount"), lines: items };
    }
  }
  return {
    fulfillmentOrder: { id: foId, number: s(fo, "FulfillmentOrderNumber"), totalAmount: n(fo, "TotalAmount"), productAmount: n(fo, "TotalProductAmount"), taxAmount: n(fo, "TotalTaxAmount"), currency },
    lines, order, unpriced: lines.length > 0 && lines.every(l => !l.unitPrice),
  };
}
