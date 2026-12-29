import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { createVolumeProduct } from "@/lib/pricing-rules/volume-shared/server/volumeShared";

export const maxDuration = 300;

/** POST { productId, confirm: true, tiers }: creates the saved bands in Salesforce (and the reusable procedure if missing). Runs only when the user clicks Create. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => createVolumeProduct(ctx, body), "Couldn't create the bands in Salesforce.");
}
