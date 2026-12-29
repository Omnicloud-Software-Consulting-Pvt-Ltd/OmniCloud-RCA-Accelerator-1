import type { NextRequest } from "next/server";
import { droRoute, requireId } from "@/lib/dro/server/route";
import { fulfillmentOrderValue } from "@/lib/dro/server/fulfillmentOrderValue";

// GET /api/dro/fulfillment-orders/:id — READ-ONLY: the fulfillment order's totals and lines next to the commercial order's value.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return droRoute(req, async client => ({ success: true, ...(await fulfillmentOrderValue(client, requireId(id, "Fulfillment Order Id"))) }), "Failed to read the fulfillment order's value");
}
