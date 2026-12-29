import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { deactivate } from "@/lib/pricing-rules/attribute-combination/server/service";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, ctx => deactivate(ctx, id), "Couldn't deactivate the pricing procedure.");
}
