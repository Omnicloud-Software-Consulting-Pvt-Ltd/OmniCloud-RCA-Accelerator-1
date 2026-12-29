import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { sharedProcedureState } from "@/lib/pricing-rules/attribute-shared/server/sharedProcedure";

/** GET: the shared pricing procedure as it is in Salesforce (exists? active version? link). Read only. */
export async function GET(req: NextRequest) {
  return sharedRoute(req, ctx => sharedProcedureState(ctx.client), "Couldn't read the shared pricing procedure.");
}
