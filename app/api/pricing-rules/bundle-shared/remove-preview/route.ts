import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewRemoveBundle } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

/** POST { bundleId }: what Remove would delete from Salesforce (read only). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => previewRemoveBundle(ctx, body), "Couldn't check the bundle's adjustments.");
}
