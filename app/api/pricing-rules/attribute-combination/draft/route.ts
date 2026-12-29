import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { draft } from "@/lib/pricing-rules/attribute-combination/server/service";

/** POST: generate the Expression Set, Lookup Tables, and validation for a rule set without saving anything. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => draft(ctx, body), "Couldn't generate the pricing configuration.");
}
