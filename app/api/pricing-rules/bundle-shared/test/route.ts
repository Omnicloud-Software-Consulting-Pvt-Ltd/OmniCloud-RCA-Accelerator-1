import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { testBundleQuote } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

export const maxDuration = 120;

/** POST { quoteId }: prices the quote in memory with the reusable bundle procedure (nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => testBundleQuote(ctx, body), "Couldn't test the bundle pricing procedure.");
}
