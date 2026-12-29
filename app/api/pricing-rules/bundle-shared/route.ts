import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { bundleWorkspace } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

/** GET: the Reusable Bundle Based Pricing Procedure, the org's bundle schedule, and this card's saved bundles. Read only. */
export async function GET(req: NextRequest) {
  return abpcRoute(req, ctx => bundleWorkspace(ctx), "Couldn't read the bundle pricing setup.");
}
