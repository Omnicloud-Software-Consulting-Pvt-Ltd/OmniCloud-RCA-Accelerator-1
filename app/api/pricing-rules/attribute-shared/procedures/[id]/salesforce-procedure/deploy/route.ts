import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { linkSharedProcedure } from "@/lib/pricing-rules/attribute-shared/server/sharedProcedure";

type Params = { params: Promise<{ id: string }> };

// Metadata deploy + activation the first time; afterwards the shared procedure is reused (no deploy).
export const maxDuration = 300;

/** POST { confirm: true, newVersion?: true }: link this product's procedure to the shared pricing procedure (created once). */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return sharedRoute(req, (ctx, body) => linkSharedProcedure(ctx, id, body), "Couldn't create the shared pricing procedure in Salesforce.");
}
