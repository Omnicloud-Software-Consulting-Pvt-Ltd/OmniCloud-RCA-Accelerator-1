/**
 * Quotes-module hook: after the Quotes module creates line items, price the new lines whose product has an ACTIVE
 * Attribute Pricing Combination procedure, using the attribute values the seller chose. Lines without one are left
 * exactly as Salesforce priced them.
 */
import type { AbpcContext } from "./context";
import { applyQuote, type ApplyLineResult } from "./quoteLines";
import { sharedStore } from "@/lib/pricing-rules/attribute-shared/server/context";

export interface NewLineAttributePricing {
  ran: boolean;
  /** Plain-language outcome for the seller. */
  message: string;
  results: ApplyLineResult[];
  salesforcePricing: { ok: boolean; message: string } | null;
}

/**
 * Both cards' procedures price new lines: the Attribute Pricing Combination card (ctx.store) and the Shared Attribute
 * Pricing card (its own store). Before, only the first was checked, so a product priced only by the Shared card got no
 * saved price on new quote lines (p16 2026-12-01: NetUnitPrice stayed empty).
 */
export async function priceNewQuoteLines(ctx: AbpcContext, quoteId: string, productIds: string[], lineIds: string[]): Promise<NewLineAttributePricing> {
  const runs = [await priceWithStore(ctx, quoteId, productIds, lineIds), await priceWithStore({ ...ctx, store: sharedStore() }, quoteId, productIds, lineIds)].filter(r => r.ran);
  if (!runs.length) return { ran: false, message: "No product on these lines has an active attribute pricing procedure.", results: [], salesforcePricing: null };
  if (runs.length === 1) return runs[0];
  // Each line belongs to one card's procedure and the other run skips it, so a line's written/failed result wins over a skip.
  const byLine = new Map<string, ApplyLineResult>();
  for (const r of runs.flatMap(x => x.results)) { const prev = byLine.get(r.lineId); if (!prev || prev.outcome === "skipped") byLine.set(r.lineId, r); }
  const sp = runs.map(r => r.salesforcePricing).filter((x): x is NonNullable<typeof x> => !!x);
  return { ran: true, message: runs.map(r => r.message).join(" "), results: [...byLine.values()], salesforcePricing: sp.length ? { ok: sp.every(x => x.ok), message: sp.map(x => x.message).join(" ") } : null };
}

async function priceWithStore(ctx: AbpcContext, quoteId: string, productIds: string[], lineIds: string[]): Promise<NewLineAttributePricing> {
  const data = await ctx.store.load(ctx.orgId);
  const keys = new Set(productIds.map(id => id.slice(0, 15)));
  const active = data.procedures.filter(p => p.status === "Active" && keys.has(p.productId.slice(0, 15)));
  if (active.length === 0 || lineIds.length === 0) return { ran: false, message: "No product on these lines has an active attribute pricing procedure.", results: [], salesforcePricing: null };
  const r = await applyQuote(ctx, quoteId, { lineIds });
  const priced = r.results.filter(x => x.outcome === "written").length;
  const failed = r.results.filter(x => x.outcome === "failed");
  const message = [
    priced ? `${priced} line${priced === 1 ? "" : "s"} priced with ${active.map(p => p.name).join(", ")}.` : "",
    failed.length ? `${failed.length} line${failed.length === 1 ? "" : "s"} couldn't be priced: ${failed.map(f => `${f.productName}: ${f.detail}`).join("; ")}` : "",
    r.salesforcePricing ? r.salesforcePricing.message : "",
  ].filter(Boolean).join(" ") || "Lines were already at the attribute-based price.";
  return { ran: true, message, results: r.results, salesforcePricing: r.salesforcePricing };
}
