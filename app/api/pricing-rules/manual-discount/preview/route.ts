import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewManual } from "@/lib/pricing-rules/manual-discount/server/manualProcedure";

export const maxDuration = 120;

/** POST: the steps the saved settings would create. Read only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, ctx => previewManual(ctx), "Couldn't preview the manual discount pricing procedure.");
}
