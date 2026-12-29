import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";

/** A quote as the Contract form shows it: "00000039 · TEST 15" (quote names repeat, the number doesn't). */
export interface ContractQuoteRef {
  id: string;
  name: string;
  quoteNumber: string | null;
  quoteName: string | null;
  accountId: string | null;
  accountName: string | null;
  pricebookId: string | null;
  pricebookName: string | null;
}

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);
const label = (n: string | null, name: string | null, id: string) => [n, name].filter(Boolean).join(" · ") || id;
const SELECT = "SELECT Id, QuoteNumber, Name, AccountId, Account.Name, Pricebook2Id, Pricebook2.Name FROM Quote";

function toRef(r: Row): ContractQuoteRef {
  const acc = r.Account as Row | null, pb = r.Pricebook2 as Row | null;
  return {
    id: String(r.Id), name: label(s(r.QuoteNumber), s(r.Name), String(r.Id)), quoteNumber: s(r.QuoteNumber), quoteName: s(r.Name),
    accountId: s(r.AccountId), accountName: s(acc?.Name), pricebookId: s(r.Pricebook2Id), pricebookName: s(pb?.Name),
  };
}

/** Type-ahead: quote number or name contains the term, newest first. */
export async function searchContractQuotes(client: SalesforceClient, term: string, limit = 10): Promise<ContractQuoteRef[]> {
  const t = term.trim();
  if (!t) return [];
  const like = soqlEscape(t).replace(/%/g, "\\%").replace(/_/g, "\\_");
  const res = await client.query<Row>(`${SELECT} WHERE QuoteNumber LIKE '%${like}%' OR Name LIKE '%${like}%' ORDER BY CreatedDate DESC LIMIT ${limit}`);
  return res.records.map(toRef);
}

/** Re-verifies a quote picked in the browser, by Id. Null when it doesn't exist or isn't visible. */
export async function verifyQuoteById(client: SalesforceClient, id: string): Promise<ContractQuoteRef | null> {
  if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(id)) return null;
  const res = await client.query<Row>(`${SELECT} WHERE Id = '${soqlEscape(id)}' LIMIT 1`).catch(() => null);
  const r = res?.records[0];
  return r ? toRef(r) : null;
}
