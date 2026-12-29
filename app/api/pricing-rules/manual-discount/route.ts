import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { manualWorkspace } from "@/lib/pricing-rules/manual-discount/server/manualProcedure";

/** GET: the saved prompt and settings, and the procedure they point at in Salesforce (exists? active version? link). Read only. */
export async function GET(req: NextRequest) {
  return abpcRoute(req, ctx => manualWorkspace(ctx), "Couldn't read the manual discount pricing procedure.");
}
