import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { interpretPrompt } from "@/lib/pricing-rules/manual-discount/server/interpret";

export const maxDuration = 60;

/** POST { prompt }: reads the prompt into manual discount settings and matches product names (read only; nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => interpretPrompt(ctx, body), "Couldn't read the prompt.");
}
