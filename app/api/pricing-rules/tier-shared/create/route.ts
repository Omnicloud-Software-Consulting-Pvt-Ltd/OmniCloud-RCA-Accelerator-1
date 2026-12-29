import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { createTierProduct } from "@/lib/pricing-rules/tier-shared/server/tierShared";

export const maxDuration = 300;

/** POST { productId, confirm: true, tiers }: creates the saved tiers in Salesforce (and the reusable procedure if missing). Runs only when the user clicks Create. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => createTierProduct(ctx, body), "Couldn't create the tiers in Salesforce.");
}
