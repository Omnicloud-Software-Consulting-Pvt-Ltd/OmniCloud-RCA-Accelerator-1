import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";
import { restoreQuoteDefault, saveOnQuote } from "@/lib/pricing-rules/unified/server/generator";

export const maxDuration = 300;

/**
 * POST { quoteId, apiName }: routes the quote to a procedure created from this card, then Salesforce prices and SAVES it.
 * POST { quoteId, restore: true }: puts the quote back on the org's default pricing and saves it.
 */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => {
    const ctx = await atLatestVersion(req, c);
    return body.restore === true ? restoreQuoteDefault(ctx, body) : saveOnQuote(ctx, body);
  }, "Couldn't save the quote's prices with this procedure.");
}
