import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { searchProducts } from "@/lib/pricing-rules/formula-pricing/server/formulaProcedure";

/** GET ?q=: active products by name or code. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return abpcRoute(req, ctx => searchProducts(ctx, q), "Couldn't search products.");
}
