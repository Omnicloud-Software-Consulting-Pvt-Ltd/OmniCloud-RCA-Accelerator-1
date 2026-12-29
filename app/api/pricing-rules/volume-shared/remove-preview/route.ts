import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { previewRemoveVolumeProduct } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

/** POST { productId }: the product's volume bands in Salesforce that Remove would delete (read only). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => previewRemoveVolumeProduct(ctx, body), "Couldn't read the product's volume bands.");
}
