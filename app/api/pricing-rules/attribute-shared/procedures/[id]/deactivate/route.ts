// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { deactivate } from "@/lib/pricing-rules/attribute-combination/server/service";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, ctx => deactivate(ctx, id), "Couldn't deactivate the pricing procedure.");
}
