import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { saveTierProduct } from "@/lib/pricing-rules/tier-shared/server/tierShared";

/** POST { productId, prompt, sellingModelIds, tiers }: saves the product's tiers in the app (nothing in Salesforce changes). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => saveTierProduct(ctx, body), "Couldn't save the tiers.");
}
