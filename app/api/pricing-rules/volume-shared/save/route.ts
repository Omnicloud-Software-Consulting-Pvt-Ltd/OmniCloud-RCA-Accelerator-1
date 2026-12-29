import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { saveVolumeProduct } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

/** POST { productId, prompt, sellingModelIds, tiers }: saves the product's bands in the app (nothing in Salesforce changes). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => saveVolumeProduct(ctx, body), "Couldn't save the bands.");
}
