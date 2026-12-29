import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { interpretFormulaPrompt } from "@/lib/pricing-rules/formula-pricing/server/interpret";

export const maxDuration = 120;

/** POST { prompt }: proposed formulas read from a plain-language description (AI with the user's key, else rules). Read-only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => interpretFormulaPrompt(ctx, body), "Couldn't read the formulas from your description.");
}
