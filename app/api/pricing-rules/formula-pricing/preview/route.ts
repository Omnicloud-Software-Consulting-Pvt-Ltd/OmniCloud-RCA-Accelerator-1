import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { planCombined } from "@/lib/pricing-rules/formula-pricing/server/combinedProcedure";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";

export const maxDuration = 120;

/** POST { label? }: what the next version of the org's combined formula procedure would contain. Read only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => {
    const { xml: _x, ...plan } = await planCombined(await atLatestVersion(req, c), typeof body.label === "string" ? body.label : undefined);
    return plan;
  }, "Couldn't preview the formula pricing procedure.");
}
