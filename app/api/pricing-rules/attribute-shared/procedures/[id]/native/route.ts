// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { previewNative } from "@/lib/pricing-rules/attribute-combination/server/nativePublish";

type Params = { params: Promise<{ id: string }> };

/** GET: the plan for publishing the active version as native Salesforce attribute adjustments (read-only). */
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, ctx => previewNative(ctx, id), "Couldn't prepare the Salesforce publish plan.");
}
