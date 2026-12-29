import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { analyze } from "@/lib/pricing-rules/attribute-combination/server/service";

/** POST: interpret a prompt (or re-validate edited intents), discover the product's attributes, and detect existing configuration. Read-only. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => analyze(ctx, body), "Couldn't analyze the pricing request.");
}
