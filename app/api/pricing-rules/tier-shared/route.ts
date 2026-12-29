import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { tierWorkspace } from "@/lib/pricing-rules/tier-shared/server/tierShared";

/** GET: the Reusable Tier Based Pricing Procedure, the org's tier schedule, and this card's saved products. Read only. */
export async function GET(req: NextRequest) {
  return abpcRoute(req, ctx => tierWorkspace(ctx), "Couldn't read the tier pricing setup.");
}
