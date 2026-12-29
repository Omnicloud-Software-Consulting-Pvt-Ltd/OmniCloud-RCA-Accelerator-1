import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewSalesforceProcedure } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";

type Params = { params: Promise<{ id: string }> };

/** POST { kinds? }: the steps this procedure's own Salesforce pricing procedure would have (read-only). */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, (ctx, body) => previewSalesforceProcedure(ctx, id, body), "Couldn't prepare the pricing procedure.");
}
