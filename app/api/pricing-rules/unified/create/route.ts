import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";
import { create } from "@/lib/pricing-rules/unified/server/generator";

export const maxDuration = 300;

/** POST { confirm: true, requirement }: creates ONE pricing procedure in Salesforce (validate → deploy → verify → activate). Runs only when the user clicks Create. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => create(await atLatestVersion(req, c), body), "Couldn't create the unified pricing procedure.");
}
