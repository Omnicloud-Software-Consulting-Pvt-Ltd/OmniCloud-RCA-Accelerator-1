import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { deployManual } from "@/lib/pricing-rules/manual-discount/server/manualProcedure";

export const maxDuration = 300;

/** POST { confirm: true, settings }: creates (or makes a new version of) the procedure from the saved settings in Salesforce and activates it. Runs only when the user clicks Create. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => deployManual(ctx, body), "Couldn't create the manual discount pricing procedure.");
}
