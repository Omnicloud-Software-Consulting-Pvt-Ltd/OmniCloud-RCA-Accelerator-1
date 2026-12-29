// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { activate } from "@/lib/pricing-rules/attribute-combination/server/service";

type Params = { params: Promise<{ id: string }> };

/** POST { version?, replaceActive? }: activate a saved version after re-validating it against the product's current attributes. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, (ctx, body) => activate(ctx, id, body), "Couldn't activate the pricing procedure.");
}
