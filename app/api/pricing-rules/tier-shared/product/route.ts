import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { tierProductDetails } from "@/lib/pricing-rules/tier-shared/server/tierShared";

/** GET ?productId=: the product's selling models, list prices and existing tiers in the tier schedule. Read only. */
export async function GET(req: NextRequest) {
  const productId = req.nextUrl.searchParams.get("productId") ?? "";
  return abpcRoute(req, ctx => tierProductDetails(ctx, productId), "Couldn't read the product.");
}
