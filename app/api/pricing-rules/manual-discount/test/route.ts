import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { testManual } from "@/lib/pricing-rules/manual-discount/server/manualProcedure";

export const maxDuration = 120;

/** POST { quoteId }: prices the quote in memory with the reusable procedure (nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => testManual(ctx, body), "Couldn't test the manual discount pricing procedure.");
}
