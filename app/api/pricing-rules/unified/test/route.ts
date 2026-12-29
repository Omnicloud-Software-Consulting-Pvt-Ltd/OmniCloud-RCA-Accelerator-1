import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";
import { testOnQuote } from "@/lib/pricing-rules/unified/server/generator";

export const maxDuration = 120;

/** POST { quoteId, apiName }: prices the quote in memory with a procedure created from this card (nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => testOnQuote(await atLatestVersion(req, c), body), "Couldn't price the quote with this procedure.");
}
