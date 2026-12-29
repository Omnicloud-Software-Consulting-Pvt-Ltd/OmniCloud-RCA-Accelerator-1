import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { deploySalesforceProcedure } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";

type Params = { params: Promise<{ id: string }> };

// Metadata deploy + activation.
export const maxDuration = 300;

/** POST { kinds?, confirm: true }: create (or add a new version of) and activate this procedure's Salesforce pricing procedure. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, (ctx, body) => deploySalesforceProcedure(ctx, id, body), "Couldn't create the pricing procedure in Salesforce.");
}
