import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { interpretVolumePrompt } from "@/lib/pricing-rules/volume-shared/server/interpret";

export const maxDuration = 60;

/** POST { prompt }: reads the prompt into a product and its volume bands (read only; nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => interpretVolumePrompt(ctx, body), "Couldn't read the prompt.");
}
