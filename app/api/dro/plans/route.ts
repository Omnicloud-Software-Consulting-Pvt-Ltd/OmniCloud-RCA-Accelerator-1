import type { NextRequest } from "next/server";
import { droRoute } from "@/lib/dro/server/route";
import { listPlans } from "@/lib/dro/server/runtime";

// GET /api/dro/plans[?state=] — READ-ONLY: fulfillment plans, newest first, with step-state progress and the fulfillment request.
export async function GET(req: NextRequest) {
  const state = req.nextUrl.searchParams.get("state");
  return droRoute(req, async client => ({ success: true, plans: await listPlans(client, { state: state && /^[A-Za-z]{2,30}$/.test(state) ? state : null }) }), "Failed to load fulfillment plans");
}
