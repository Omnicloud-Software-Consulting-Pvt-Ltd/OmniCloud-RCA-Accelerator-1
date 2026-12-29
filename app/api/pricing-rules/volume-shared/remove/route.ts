import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { removeVolumeProduct } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

export const maxDuration = 300;

/** POST { productId, confirm: true, tierIds }: deletes the product's volume bands from Salesforce (the ones the user reviewed)
 *  and takes it off this card's list. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => removeVolumeProduct(ctx, body), "Couldn't remove the product's volume bands.");
}
