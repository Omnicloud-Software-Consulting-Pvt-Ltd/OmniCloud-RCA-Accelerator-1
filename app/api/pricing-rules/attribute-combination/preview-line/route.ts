import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewLinePrice } from "@/lib/pricing-rules/attribute-combination/server/service";
import { sharedStore } from "@/lib/pricing-rules/attribute-shared/server/context";

/**
 * POST { productId, listPrice, quantity?, discountPercent?, attributesById?, attributesByName? }: read-only price preview with
 * the product's active procedure. Looks in the Attribute Combination card first, then the Shared Attribute Pricing card
 * (its procedures live in their own store), so the quote configurator shows the price for products set up in either card.
 */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (ctx, body) => {
    const own = await previewLinePrice(ctx, body);
    if (own.procedure) return { ...own, procedure: { ...own.procedure, shared: false } };
    const shared = await previewLinePrice({ ...ctx, store: sharedStore() }, body);
    return shared.procedure ? { ...shared, procedure: { ...shared.procedure, shared: true } } : shared;
  }, "Couldn't preview the attribute-based price.");
}
