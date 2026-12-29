// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { simulate } from "@/lib/pricing-rules/attribute-combination/server/service";

/** POST: price a hypothetical line (attributes, quantity, base price) with a saved version. Nothing is written. */
export async function POST(req: NextRequest) {
  return sharedRoute(req, (ctx, body) => simulate(ctx, body), "Couldn't run the price simulation.");
}
