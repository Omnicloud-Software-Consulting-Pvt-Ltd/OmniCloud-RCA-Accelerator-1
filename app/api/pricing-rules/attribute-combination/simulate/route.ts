import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { simulate } from "@/lib/pricing-rules/attribute-combination/server/service";

/** POST: price a hypothetical line (attributes, quantity, base price) with a saved version. Nothing is written. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => simulate(ctx, body), "Couldn't run the price simulation.");
}
