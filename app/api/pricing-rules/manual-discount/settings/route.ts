import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { saveSettings } from "@/lib/pricing-rules/manual-discount/server/manualProcedure";

/** POST { prompt, settings }: saves the manual discount settings in the app (nothing in Salesforce changes). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => saveSettings(ctx, body), "Couldn't save the manual discount settings.");
}
