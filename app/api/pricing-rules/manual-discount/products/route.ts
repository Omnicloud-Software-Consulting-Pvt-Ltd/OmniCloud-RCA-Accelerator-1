import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { searchProducts } from "@/lib/pricing-rules/manual-discount/server/interpret";

/** GET ?q=: active products by name or code (read only). */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return abpcRoute(req, ctx => searchProducts(ctx, q), "Couldn't search products.");
}
