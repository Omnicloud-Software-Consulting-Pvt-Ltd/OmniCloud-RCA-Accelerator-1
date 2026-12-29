import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { interpretBundlePrompt } from "@/lib/pricing-rules/bundle-shared/server/interpret";

export const maxDuration = 60;

/** POST { prompt }: reads the prompt into a bundle and its component adjustments (read only; nothing is saved). */
export async function POST(req: NextRequest) {
  return abpcRoute(req, (ctx, body) => interpretBundlePrompt(ctx, body), "Couldn't read the prompt.");
}
