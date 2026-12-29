import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { searchBundles } from "@/lib/pricing-rules/bundle-shared/server/interpret";

/** GET ?q=: active bundles by name or code (read only). */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return abpcRoute(req, ctx => searchBundles(ctx, q), "Couldn't search bundles.");
}
