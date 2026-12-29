import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { priceComponentsSeparately } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

/** POST { bundleId, productIds, confirm: true }: prices these bundle components separately (not included in the bundle price). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => priceComponentsSeparately(ctx, body), "Couldn't change how the components are priced.");
}
