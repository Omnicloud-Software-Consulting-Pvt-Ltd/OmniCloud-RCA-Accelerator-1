import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { saveBundle } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

/** POST { bundleId, prompt, adjustments }: saves the bundle's adjustments in the app (nothing in Salesforce changes). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => saveBundle(ctx, body), "Couldn't save the adjustments.");
}
