import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewRemoveTierProduct } from "@/lib/pricing-rules/tier-shared/server/tierShared";

/** POST { productId }: the product's tier rows in Salesforce that Remove would delete (read only). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => previewRemoveTierProduct(ctx, body), "Couldn't read the product's tier rows.");
}
