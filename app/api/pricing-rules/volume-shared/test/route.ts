import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { testVolumeQuote } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

export const maxDuration = 120;

/** POST { quoteId }: prices the quote in memory with the reusable volume procedure (nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => testVolumeQuote(ctx, body), "Couldn't test the volume pricing procedure.");
}
