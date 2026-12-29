// Shared Attribute Pricing card: same handler as the Combination card, with this card's own store.
import type { NextRequest } from "next/server";
import { sharedRoute } from "@/lib/pricing-rules/attribute-shared/server/context";
import { draft } from "@/lib/pricing-rules/attribute-combination/server/service";

/** POST: generate the Expression Set, Lookup Tables, and validation for a rule set without saving anything. */
export async function POST(req: NextRequest) {
  return sharedRoute(req, (ctx, body) => draft(ctx, body), "Couldn't generate the pricing configuration.");
}
