import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { volumeWorkspace } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

/** GET: the Reusable Volume Based Pricing Procedure, the org's tier schedule, and this card's saved products. Read only. */
export async function GET(req: NextRequest) {
  return abpcRoute(req, ctx => volumeWorkspace(ctx), "Couldn't read the volume pricing setup.");
}
