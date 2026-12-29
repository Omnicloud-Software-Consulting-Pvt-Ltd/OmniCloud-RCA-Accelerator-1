import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { applyQuote } from "@/lib/pricing-rules/attribute-combination/server/quoteLines";

type Params = { params: Promise<{ id: string }> };

/** POST { lineIds? }: write the calculated prices to the quote lines that need recalculation. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, (ctx, body) => applyQuote(ctx, id, body), "Couldn't apply pricing to the quote.");
}
