import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";
import { analyze } from "@/lib/pricing-rules/unified/server/generator";

export const maxDuration = 120;

/** POST { prompt, answers? } or { requirement }: AI reads the requirement and the procedure is previewed. Read only — nothing is created. */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => analyze(await atLatestVersion(req, c), body), "Couldn't analyze the requirement.");
}
