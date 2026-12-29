/**
 * Quote data for contract documents: the contract's quote (Contract.SourceQuoteId, else a quote pointing at the contract
 * via Quote.ContractId, else the source quote of an order on the contract), its header totals, and its line items — with
 * bundle components nested under their bundle — rendered as a table every output (HTML preview, PDF, DOCX) understands.
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { describeObjectCached, findReferenceFieldByTargetObject, resolveField } from "@/lib/salesforce/describe";
import { readQuoteLineTree } from "@/lib/quotes/server/readLineItems";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { type ContractQuoteData } from "@/lib/contracts/documents/quoteTable";
import type { ExistingQuoteLineItem } from "@/lib/quotes/types";

export { countLines, formatMoney, productsSummary, quoteLineItemsTableHtml, type ContractQuoteData } from "@/lib/contracts/documents/quoteTable";

const DASH = "—";
type Row = Record<string, unknown>;

/** The contract's quote Id: its Quote field, else a quote that points at the contract, else an order's source quote. */
async function findContractQuoteId(client: SalesforceClient, contractId: string, sourceQuoteId: string | null): Promise<string | null> {
  if (sourceQuoteId) return sourceQuoteId;
  const viaQuote = await client.query<Row>(`SELECT Id FROM Quote WHERE ContractId = '${soqlEscape(contractId)}' ORDER BY LastModifiedDate DESC LIMIT 1`).catch(() => null);
  if (viaQuote?.records[0]) return String(viaQuote.records[0].Id);
  try {
    const orders = await client.query<Row>(`SELECT Id FROM Order WHERE ContractId = '${soqlEscape(contractId)}' ORDER BY LastModifiedDate DESC LIMIT 1`);
    const orderId = orders.records[0]?.Id as string | undefined;
    if (!orderId) return null;
    const orderDescribe = await describeObjectCached(client, "Order");
    const quoteField = findReferenceFieldByTargetObject(orderDescribe, "Quote") ?? resolveField(orderDescribe, "QuoteId", /^quote$/i);
    if (!quoteField) return null;
    const rec = await client.getRecord("Order", orderId, [quoteField.name]);
    return (rec[quoteField.name] as string | null) ?? null;
  } catch { return null; }
}

/** Everything the templates need from the contract's quote, or null when the contract has none. Read-only; never throws. */
export async function loadContractQuoteData(client: SalesforceClient, contractId: string, sourceQuoteId: string | null): Promise<ContractQuoteData | null> {
  try {
    const quoteId = await findContractQuoteId(client, contractId, sourceQuoteId);
    if (!quoteId) return null;
    const d = await describeObjectCached(client, "Quote");
    const has = new Set(d.fields.map(f => f.name));
    const want = ["QuoteNumber", "Name", "ExpirationDate", "Subtotal", "Tax", "GrandTotal", "TotalPrice"].filter(f => has.has(f));
    const q = await client.getRecord("Quote", quoteId, ["Id", ...want]);
    const num = (k: string) => (typeof q[k] === "number" ? (q[k] as number) : null);
    const [tree, currency, freqs] = await Promise.all([
      readQuoteLineTree(client, quoteId).catch(() => ({ lineItems: [] as ExistingQuoteLineItem[], hierarchySupported: false })),
      resolveQuoteCurrency(client, quoteId).catch(() => null),
      client.query<Row>(`SELECT BillingFrequency FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}' AND BillingFrequency != null LIMIT 200`).then(r => r.records).catch(() => [] as Row[]),
    ]);
    return {
      quoteId, quoteNumber: (q.QuoteNumber as string) ?? DASH, quoteName: (q.Name as string) ?? DASH, expirationDate: (q.ExpirationDate as string) ?? DASH,
      currency, subtotal: num("Subtotal"), tax: num("Tax"), grandTotal: num("GrandTotal") ?? num("TotalPrice"),
      lines: tree.lineItems, billingFrequencies: [...new Set(freqs.map(r => String(r.BillingFrequency)))],
    };
  } catch { return null; }
}
