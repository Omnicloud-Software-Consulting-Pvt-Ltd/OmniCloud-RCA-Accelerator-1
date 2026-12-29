// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { copyInheritedAttributes } from "@/lib/pricing-rules/attribute-combination/server/nativePublish";

type Params = { params: Promise<{ id: string }> };

export const maxDuration = 120;

/**
 * POST { confirm: true }: give the procedure's product its own copy of the classification-inherited attributes whose
 * price-impacting flag the publish needs to change. The shared classification is not changed.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, (ctx, body) => copyInheritedAttributes(ctx, id, body), "Couldn't copy the attributes to the product.");
}
