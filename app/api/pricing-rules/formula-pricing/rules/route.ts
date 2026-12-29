import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { saveRules } from "@/lib/pricing-rules/formula-pricing/server/formulaProcedure";

/** POST { rules }: saves the draft formulas in the app (nothing in Salesforce changes). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => saveRules(ctx, body), "Couldn't save the formulas.");
}
