// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { publishNative } from "@/lib/pricing-rules/attribute-combination/server/nativePublish";

type Params = { params: Promise<{ id: string }> };

// Creates up to a few hundred records and waits for the decision table refresh.
export const maxDuration = 300;

/** POST { confirm: true, expectedRows }: publish the active version to Salesforce as attribute adjustments. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, (ctx, body) => publishNative(ctx, id, body), "Couldn't publish to Salesforce.");
}
