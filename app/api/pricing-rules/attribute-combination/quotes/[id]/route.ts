import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { evaluateQuote } from "@/lib/pricing-rules/attribute-combination/server/quoteLines";

type Params = { params: Promise<{ id: string }> };

/** GET: evaluate every line of the quote with its product's active procedure. Read-only. */
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, ctx => evaluateQuote(ctx, id), "Couldn't evaluate the quote.");
}
