import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { formulaWorkspace } from "@/lib/pricing-rules/formula-pricing/server/formulaProcedure";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";

/** GET: the Reusable Formula Based Pricing Procedure in Salesforce + this org's saved formulas. Read only. */
export async function GET(req: NextRequest) {
  return abpcRoute(req, async ctx => formulaWorkspace(await atLatestVersion(req, ctx)), "Couldn't read the formula pricing procedure.");
}
