import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { previewShared } from "@/lib/pricing-rules/attribute-shared/server/sharedProcedure";

type Params = { params: Promise<{ id: string }> };

/** POST: read-only preview of the shared pricing procedure (steps, whether it already exists). */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, ctx => previewShared(ctx, id), "Couldn't prepare the shared pricing procedure.");
}
