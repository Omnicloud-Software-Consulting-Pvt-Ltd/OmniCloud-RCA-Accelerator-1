import { NextRequest, NextResponse } from "next/server";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { resolveQuoteLineItemFieldSchema } from "@/lib/quotes/metadata/lineItemFields";
import { createQuoteLineItems } from "@/lib/quotes/server/lineItemCreate";
import { readQuoteLineTree } from "@/lib/quotes/server/readLineItems";
import type { LineItemCreationResult, QuoteLineItemDraft } from "@/lib/quotes/types";
import { flattenDraftTree } from "@/lib/quotes/pricing/calc";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { abpcContextFor } from "@/lib/pricing-rules/attribute-combination/server/context";
import { priceNewQuoteLines, type NewLineAttributePricing } from "@/lib/pricing-rules/attribute-combination/server/quoteIntegration";
import { autoRouteQuote, syncPlanDefault, type AutoRouteResult, type PlanDefaultSync } from "@/lib/pricing-rules/formula-pricing/server/quoteRouting";
import { quotePricingInsight } from "@/lib/quotes/server/linePricingInsight";

export const maxDuration = 120;

type Params = { params: Promise<{ id: string }> };

// POST /api/quotes/[id]/line-items — the core bundle-hierarchy-aware creation endpoint (§5.8).
export async function POST(req: NextRequest, { params }: Params) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  const { client } = auth;
  const { id: quoteId } = await params;

  let pricebookId: string, draftRoots: QuoteLineItemDraft[];
  try {
    ({ pricebookId, draftRoots } = await req.json());
    if (!pricebookId || !Array.isArray(draftRoots) || draftRoots.length === 0) {
      return NextResponse.json({ error: "pricebookId and a non-empty draftRoots array are required" }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const ctx = await abpcContextFor(req, client).catch(() => null);
    // Formula pricing: when a product being added has an active formula, route the quote to the formula procedure
    // BEFORE the lines are priced, so Salesforce prices them with it. Best effort — never blocks adding the lines.
    let formulaRouting: AutoRouteResult | { procedure: null; message: string } | null = null;
    if (ctx) {
      try { formulaRouting = await autoRouteQuote(ctx, quoteId, flattenDraftTree(draftRoots).map(d => d.productId)); }
      catch (err) { formulaRouting = { procedure: null, message: `Couldn't check formula pricing for these products: ${err instanceof Error ? err.message : String(err)}` }; }
    }
    // Lines on a quote with a blank Pricing Procedure are priced by the plan's catch-all route: keep it on the org's CURRENT
    // default procedure (changed in Setup after the plan was built), BEFORE the lines are priced. Best effort.
    let defaultRouting: PlanDefaultSync | { changed: false; message: string } | null = null;
    try { defaultRouting = await syncPlanDefault(client); }
    catch (err) { defaultRouting = { changed: false, message: `Couldn't check the quote pricing plan against the org's default procedure: ${err instanceof Error ? err.message : String(err)}` }; }
    const result = await createQuoteLineItems(client, quoteId, pricebookId, draftRoots);
    if (!result.success) return NextResponse.json(result, { status: 422 });
    // Attribute-based pricing: lines whose product has an active Attribute Pricing Combination procedure are priced
    // from the attribute values chosen when the line was added. Best effort — the lines are already created.
    let attributePricing: NewLineAttributePricing | { ran: false; message: string } = { ran: false, message: "" };
    try {
      if (ctx) attributePricing = await priceNewQuoteLines(ctx, quoteId, flattenDraftTree(draftRoots).map(d => d.productId), result.createdIds);
    } catch (err) {
      attributePricing = { ran: false, message: `The lines were created, but attribute-based pricing couldn't run: ${err instanceof Error ? err.message : String(err)}` };
    }
    // The read-back above happened BEFORE attribute pricing, so re-read the final, saved prices (Net* when Salesforce
    // priced the line, else Sales Price) — what the seller sees here must match Salesforce's Calculation Details.
    let refreshedLineItems = result.refreshedLineItems;
    refreshedLineItems = await rereadPrices(client, refreshedLineItems).catch(() => refreshedLineItems);
    const currencyIsoCode = await resolveQuoteCurrency(client, quoteId).catch(() => null);
    const pricingInsight = await quotePricingInsight(client, quoteId, ctx?.orgId ?? null).catch(() => null);
    return NextResponse.json({ ...result, refreshedLineItems, attributePricing, formulaRouting, defaultRouting, pricingInsight, currencyIsoCode }, { status: 201 });
  } catch (err) {
    return sfErrorResponse(err, "Failed to create line items");
  }
}

type Refreshed = LineItemCreationResult["refreshedLineItems"];

/** Current saved unit/total price of each line, preferring Revenue Cloud's Net* fields when Salesforce filled them. */
async function rereadPrices(client: SalesforceClient, items: Refreshed): Promise<Refreshed> {
  const flat: Refreshed = [];
  const walk = (ns: Refreshed) => { for (const n of ns) { flat.push(n); walk(n.children); } };
  walk(items);
  if (flat.length === 0) return items;
  const schema = await resolveQuoteLineItemFieldSchema(client);
  const f = { unit: schema.unitPriceField?.apiName, total: schema.totalPriceField?.apiName, netUnit: schema.netUnitPriceField?.apiName, netTotal: schema.netTotalPriceField?.apiName };
  const fields = ["Id", ...new Set(Object.values(f).filter((x): x is string => !!x))];
  const rows = (await client.query<Record<string, unknown>>(`SELECT ${fields.join(", ")} FROM QuoteLineItem WHERE Id IN (${flat.map(n => `'${soqlEscape(n.id)}'`).join(",")})`)).records;
  const byId = new Map(rows.map(r => [String(r.Id), r]));
  const num = (r: Record<string, unknown>, k?: string) => (k && typeof r[k] === "number" ? (r[k] as number) : null);
  const update = (ns: Refreshed): Refreshed => ns.map(n => {
    const r = byId.get(n.id);
    if (!r) return { ...n, children: update(n.children) };
    const unit = num(r, f.netUnit) || num(r, f.unit);
    const total = num(r, f.netTotal) || num(r, f.total);
    return { ...n, unitPrice: unit ?? n.unitPrice, totalPrice: total ?? n.totalPrice, children: update(n.children) };
  });
  return update(items);
}


// GET /api/quotes/[id]/line-items — existing QLIs, hierarchy reconstructed from whichever
// native mechanism the org actually supports (§4.8, §5.5); flat with hierarchySupported:false otherwise.
export async function GET(req: NextRequest, { params }: Params) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  const { client } = auth;
  const { id: quoteId } = await params;

  try {
    const ctx = await abpcContextFor(req, client).catch(() => null);
    const [tree, pricingInsight] = await Promise.all([readQuoteLineTree(client, quoteId), quotePricingInsight(client, quoteId, ctx?.orgId ?? null).catch(() => null)]);
    return NextResponse.json({ success: true, ...tree, pricingInsight });
  } catch (err) {
    return sfErrorResponse(err, "Failed to list existing line items");
  }
}
