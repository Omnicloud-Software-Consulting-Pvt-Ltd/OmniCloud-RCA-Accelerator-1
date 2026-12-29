// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { searchQuotes } from "@/lib/pricing-rules/attribute-combination/server/quoteLines";

/** GET ?q=: find quotes by name or number (most recent first). */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return sharedRoute(req, ctx => searchQuotes(ctx, q), "Couldn't search quotes.");
}
