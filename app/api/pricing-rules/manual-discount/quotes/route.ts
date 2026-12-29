import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { searchQuotes } from "@/lib/pricing-rules/attribute-combination/server/quoteLines";

/** GET ?q=: find quotes by name or number (most recent first). */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return abpcRoute(req, ctx => searchQuotes(ctx, q), "Couldn't search quotes.");
}
