import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { removeTierProduct } from "@/lib/pricing-rules/tier-shared/server/tierShared";

export const maxDuration = 300;

/** POST { productId, confirm: true, tierIds }: deletes the product's tier rows from Salesforce (the ones the user reviewed)
 *  and takes it off this card's list. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => removeTierProduct(ctx, body), "Couldn't remove the product's tier rows.");
}
