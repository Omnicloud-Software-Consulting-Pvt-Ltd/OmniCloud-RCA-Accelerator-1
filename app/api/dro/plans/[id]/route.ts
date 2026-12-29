import type { NextRequest } from "next/server";
import { droRoute, requireId } from "@/lib/dro/server/route";
import { planDetail } from "@/lib/dro/server/runtime";

// GET /api/dro/plans/:id — one plan's steps (state, jeopardy, retries, timings, sources), dependencies, execution layers,
// progress and the order's fulfillment orders. AUTOMATIC FALLOUT ROUTING first for this plan's Fatally Failed steps (see autoRouteFallout);
// otherwise read-only. ?autoRoute=0 skips routing.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return droRoute(req, async client => ({ success: true, ...(await planDetail(client, requireId(id, "Plan Id"), Date.now(), { autoRoute: req.nextUrl.searchParams.get("autoRoute") !== "0" })) }), "Failed to load the fulfillment plan");
}
