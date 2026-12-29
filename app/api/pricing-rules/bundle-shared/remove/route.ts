import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { removeBundle } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";

export const maxDuration = 300;

/** POST { bundleId, confirm: true, rowIds, volumeRowIds }: deletes the bundle's adjustments from Salesforce (the rows the user
 *  reviewed), then takes it off this card's list. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => removeBundle(ctx, body), "Couldn't remove the bundle's adjustments.");
}
