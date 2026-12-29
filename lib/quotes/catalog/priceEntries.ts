/**
 * One product, one price in the catalog. A Revenue Cloud product can have several active price book entries in the same
 * price book, one per selling model (p16 "API Access Premium": ₹75 Term Based - Monthly, ₹70 Term Based - Yearly). The
 * product search used to return one row per ENTRY, so the same product appeared twice with two prices. Now it returns
 * one row per product, priced from its DEFAULT entry, and the configurator lets the seller switch to another entry.
 *
 * The default entry is the one whose selling model is the product's default (ProductSellingModelOption.IsDefault); then the
 * only entry; then an entry without a selling model; then the first entry (stable, by Id).
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";

export interface PriceEntryRow {
  pricebookEntryId: string;
  productId: string;
  listPrice: number;
  sellingModelId: string | null;
}

export interface PriceEntryChoice extends PriceEntryRow {
  sellingModelName: string | null;
  sellingModelType: string | null;
  /** The product's default price (the one shown in search and used unless the seller picks another). */
  isDefault: boolean;
}

const id15 = (id: string | null | undefined) => (id ? id.slice(0, 15) : null);

/** Pure: the default entry among one product's active entries. */
export function pickDefaultEntry<T extends PriceEntryRow>(entries: T[], defaultSellingModelIds: Set<string>): T | null {
  if (!entries.length) return null;
  const sorted = [...entries].sort((a, b) => a.pricebookEntryId.localeCompare(b.pricebookEntryId));
  return sorted.find(e => e.sellingModelId && defaultSellingModelIds.has(id15(e.sellingModelId)!))
    ?? (sorted.length === 1 ? sorted[0] : null)
    ?? sorted.find(e => !e.sellingModelId)
    ?? sorted[0];
}

/** Product Id (15) → its default selling model Ids (15), from ProductSellingModelOption.IsDefault. Empty when not readable. */
export async function defaultSellingModels(client: SalesforceClient, productIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!productIds.length) return out;
  for (let i = 0; i < productIds.length; i += 100) {
    const ids = productIds.slice(i, i + 100).map(id => `'${soqlEscape(id)}'`).join(",");
    const rows = await client.query<{ Product2Id: string; ProductSellingModelId: string }>(
      `SELECT Product2Id, ProductSellingModelId FROM ProductSellingModelOption WHERE Product2Id IN (${ids}) AND IsDefault = true`,
    ).then(r => r.records).catch(() => [] as { Product2Id: string; ProductSellingModelId: string }[]);
    for (const r of rows) {
      const k = id15(r.Product2Id)!;
      out.set(k, new Set([...(out.get(k) ?? []), id15(r.ProductSellingModelId)!]));
    }
  }
  return out;
}

/** Does this org's PricebookEntry have ProductSellingModelId? */
export async function pricebookEntryHasSellingModel(client: SalesforceClient): Promise<boolean> {
  const d = await describeObjectCached(client, "PricebookEntry").catch(() => null);
  return !!d?.fields.some(f => f.name === "ProductSellingModelId");
}

/** Every active price of one product in a price book, with its selling model, the default marked. For the configurator. */
export async function listPriceEntries(client: SalesforceClient, pricebookId: string, productId: string): Promise<PriceEntryChoice[]> {
  const hasPsm = await pricebookEntryHasSellingModel(client);
  const rows = await client.query<Record<string, unknown>>(
    `SELECT Id, Product2Id, UnitPrice${hasPsm ? ", ProductSellingModelId, ProductSellingModel.Name, ProductSellingModel.SellingModelType" : ""} FROM PricebookEntry WHERE Pricebook2Id = '${soqlEscape(pricebookId)}' AND Product2Id = '${soqlEscape(productId)}' AND IsActive = true ORDER BY Id`,
  ).then(r => r.records);
  const entries: PriceEntryChoice[] = rows.map(r => {
    const psm = (r.ProductSellingModel ?? null) as Record<string, unknown> | null;
    return {
      pricebookEntryId: String(r.Id), productId: String(r.Product2Id), listPrice: Number(r.UnitPrice ?? 0),
      sellingModelId: hasPsm ? ((r.ProductSellingModelId as string) ?? null) : null,
      sellingModelName: (psm?.Name as string) ?? null, sellingModelType: (psm?.SellingModelType as string) ?? null, isDefault: false,
    };
  });
  const def = pickDefaultEntry(entries, (await defaultSellingModels(client, [productId])).get(id15(productId)!) ?? new Set());
  return entries.map(e => ({ ...e, isDefault: e.pricebookEntryId === def?.pricebookEntryId }));
}
