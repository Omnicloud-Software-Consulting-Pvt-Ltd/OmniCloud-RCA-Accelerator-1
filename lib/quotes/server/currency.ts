import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";

/** Single-currency orgs expose no currency field; their currency follows the org's locale country. */
const REGION_CURRENCY: Record<string, string> = {
  IN: "INR", US: "USD", GB: "GBP", AU: "AUD", CA: "CAD", SG: "SGD", JP: "JPY", CN: "CNY", AE: "AED", CH: "CHF", NZ: "NZD", ZA: "ZAR", BR: "BRL", MX: "MXN",
  DE: "EUR", FR: "EUR", IT: "EUR", ES: "EUR", NL: "EUR", IE: "EUR", BE: "EUR", AT: "EUR", FI: "EUR", PT: "EUR",
};

/** The quote's currency (multi-currency orgs), else the org's default currency, else the org locale's currency. */
export async function resolveQuoteCurrency(client: SalesforceClient, quoteId: string | null): Promise<string | null> {
  if (quoteId) {
    const q = await client.query<{ CurrencyIsoCode?: string }>(`SELECT CurrencyIsoCode FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`).catch(() => null);
    if (q?.records[0]?.CurrencyIsoCode) return q.records[0].CurrencyIsoCode;
  }
  const o = await client.query<{ DefaultCurrencyIsoCode?: string }>("SELECT DefaultCurrencyIsoCode FROM Organization LIMIT 1").catch(() => null);
  if (o?.records[0]?.DefaultCurrencyIsoCode) return o.records[0].DefaultCurrencyIsoCode;
  const l = await client.query<{ DefaultLocaleSidKey?: string }>("SELECT DefaultLocaleSidKey FROM Organization LIMIT 1").catch(() => null);
  const region = l?.records[0]?.DefaultLocaleSidKey?.split("_")[1]?.toUpperCase();
  return region ? REGION_CURRENCY[region] ?? null : null;
}
