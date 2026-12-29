import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { testFormula } from "@/lib/pricing-rules/formula-pricing/server/formulaProcedure";

export const maxDuration = 120;

/** POST { quoteId }: prices the quote in memory with the procedure (nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => testFormula(ctx, body), "Couldn't test the formula pricing procedure.");
}
