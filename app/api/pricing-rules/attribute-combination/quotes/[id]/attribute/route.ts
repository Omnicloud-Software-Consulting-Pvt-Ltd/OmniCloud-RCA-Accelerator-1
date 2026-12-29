import type { NextRequest } from "next/server";
import { abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { changeLineAttribute } from "@/lib/pricing-rules/attribute-combination/server/quoteLines";

type Params = { params: Promise<{ id: string }> };

/** POST { lineId, attributeRecordId, value }: change a quote line's attribute value (real product values only), then re-evaluate. */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return abpcRoute(req, (ctx, body) => changeLineAttribute(ctx, id, body), "Couldn't change the quote line attribute.");
}
