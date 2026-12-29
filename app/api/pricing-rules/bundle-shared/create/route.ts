import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { createBundle } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

export const maxDuration = 300;

/** POST { bundleId, confirm: true, adjustments }: creates the saved adjustments in Salesforce (and the reusable procedure if missing). Runs only when the user clicks Create. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => createBundle(ctx, body), "Couldn't create the adjustments in Salesforce.");
}
