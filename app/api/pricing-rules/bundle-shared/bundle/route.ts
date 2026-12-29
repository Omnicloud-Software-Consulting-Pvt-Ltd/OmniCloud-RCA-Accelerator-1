import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { bundleSharedDetails } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

/** GET ?bundleId=: the bundle's components and its existing adjustment rows. Read only. */
export async function GET(req: NextRequest) {
  const bundleId = req.nextUrl.searchParams.get("bundleId") ?? "";
  return abpcRoute(req, ctx => bundleSharedDetails(ctx, bundleId), "Couldn't read the bundle.");
}
