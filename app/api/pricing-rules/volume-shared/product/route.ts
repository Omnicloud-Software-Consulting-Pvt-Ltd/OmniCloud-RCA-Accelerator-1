import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { volumeProductDetails } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

/** GET ?productId=: the product's selling models, list prices and existing bands in the volume schedule. Read only. */
export async function GET(req: NextRequest) {
  const productId = req.nextUrl.searchParams.get("productId") ?? "";
  return abpcRoute(req, ctx => volumeProductDetails(ctx, productId), "Couldn't read the product.");
}
