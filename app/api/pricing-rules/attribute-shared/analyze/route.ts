// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { analyze } from "@/lib/pricing-rules/attribute-combination/server/service";

/** POST: interpret a prompt (or re-validate edited intents), discover the product's attributes, and detect existing configuration. Read-only. */
export async function POST(req: NextRequest) {
  return sharedRoute(req, (ctx, body) => analyze(ctx, body), "Couldn't analyze the pricing request.");
}
