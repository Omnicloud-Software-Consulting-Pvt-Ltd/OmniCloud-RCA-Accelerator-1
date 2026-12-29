import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { listUnified } from "@/lib/pricing-rules/unified/server/generator";

/** GET: the pricing procedures created from this card in the connected org. */
export async function GET(req: NextRequest) {
  return abpcRoute(req, ctx => listUnified(ctx), "Couldn't list the procedures created from this card.");
}
