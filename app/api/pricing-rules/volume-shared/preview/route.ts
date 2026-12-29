import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewVolumeProduct } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

export const maxDuration = 120;

/** POST { productId }: what Create would do for the saved bands. Read only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => previewVolumeProduct(ctx, body), "Couldn't review the bands.");
}
