import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { testTierQuote } from "@/lib/pricing-rules/tier-shared/server/tierShared";

export const maxDuration = 120;

/** POST { quoteId }: prices the quote in memory with the reusable tier procedure (nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => testTierQuote(ctx, body), "Couldn't test the tier pricing procedure.");
}
