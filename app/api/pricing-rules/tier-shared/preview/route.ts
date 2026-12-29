import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewTierProduct } from "@/lib/pricing-rules/tier-shared/server/tierShared";

export const maxDuration = 120;

/** POST { productId }: what Create would do for the saved tiers. Read only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => previewTierProduct(ctx, body), "Couldn't review the tiers.");
}
