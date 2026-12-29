import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { list, save } from "@/lib/pricing-rules/attribute-combination/server/service";

/** GET: saved procedures (optionally ?productId=). */
export async function GET(req: NextRequest) {
  const productId = req.nextUrl.searchParams.get("productId");
  return abpcRoute(req, ctx => list(ctx, productId), "Couldn't load pricing procedures.");
}

/** POST: save a reviewed configuration as a new procedure, or as the next version of an existing one. Never activates. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => save(ctx, body), "Couldn't save the pricing procedure.");
}
