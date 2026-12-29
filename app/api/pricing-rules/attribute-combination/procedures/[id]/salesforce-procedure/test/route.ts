import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { testSalesforceProcedure } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";

type Params = { params: Promise<{ id: string }> };

export const maxDuration = 120;

/** POST { quoteId }: price a quote in memory with this procedure's Salesforce pricing procedure (nothing is saved). */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, (ctx, body) => testSalesforceProcedure(ctx, id, body), "Couldn't test the pricing procedure.");
}
