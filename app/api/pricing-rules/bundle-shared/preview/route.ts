import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewBundle } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

export const maxDuration = 120;

/** POST { bundleId }: what Create would do for the saved adjustments. Read only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => previewBundle(ctx, body), "Couldn't review the adjustments.");
}
