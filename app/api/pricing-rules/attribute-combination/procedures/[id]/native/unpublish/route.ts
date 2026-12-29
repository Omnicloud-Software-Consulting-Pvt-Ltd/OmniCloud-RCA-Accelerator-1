import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { unpublishNative } from "@/lib/pricing-rules/attribute-combination/server/nativePublish";

type Params = { params: Promise<{ id: string }> };

export const maxDuration = 300;

/** POST { confirm: true, restoreFlags? }: remove the records this procedure published and restore the price-impacting flags. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, (ctx, body) => unpublishNative(ctx, id, body), "Couldn't remove the Salesforce records.");
}
