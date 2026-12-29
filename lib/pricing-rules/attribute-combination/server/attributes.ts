import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { discoverProductAttributes } from "@/lib/pricing-rules/attribute-based/discoverAttributes";
import type { DiscoveredProduct } from "@/lib/pricing-rules/attribute-based/types";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { normalizeAttributeValues } from "../checkbox";

/**
 * The shared product lookup reports "USD" whenever the org has no CurrencyIsoCode field (single-currency org). Then the
 * org's own currency is used instead (the same resolver as Quotes: org default, else the org locale, e.g. en_IN → INR).
 */
export async function withOrgCurrency<T extends DiscoveredProduct>(client: SalesforceClient, product: T): Promise<T> {
  const own = await client.query<{ CurrencyIsoCode?: string }>(`SELECT CurrencyIsoCode FROM Product2 WHERE Id = '${soqlEscape(product.id)}' LIMIT 1`)
    .then(r => r.records[0]?.CurrencyIsoCode ?? null).catch(() => null);
  if (own) return { ...product, currency: own };
  const org = await resolveQuoteCurrency(client, null).catch(() => null);
  return org ? { ...product, currency: org } : product;
}

/**
 * The product's attributes as this module uses them: the shared (Attribute-Based Pricing) discovery, unchanged, with
 * checkbox attributes given their two real values ("true"/"false") and free-entry attributes (text, number, date…) none.
 */
export async function discoverComboAttributes(client: SalesforceClient, productId: string): ReturnType<typeof discoverProductAttributes> {
  const r = await discoverProductAttributes(client, productId);
  return { ...r, attributes: normalizeAttributeValues(r.attributes) };
}
