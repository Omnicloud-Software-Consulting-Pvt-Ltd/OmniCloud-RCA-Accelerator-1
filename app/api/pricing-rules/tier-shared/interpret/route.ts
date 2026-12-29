import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { interpretTierPrompt } from "@/lib/pricing-rules/tier-shared/server/interpret";

export const maxDuration = 60;

/** POST { prompt }: reads the prompt into a product and its quantity tiers (read only; nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => interpretTierPrompt(ctx, body), "Couldn't read the prompt.");
}
