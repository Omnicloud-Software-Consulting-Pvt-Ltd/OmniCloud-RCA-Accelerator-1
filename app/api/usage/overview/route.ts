import type { NextRequest } from "next/server";
import { usageRoute } from "@/lib/usage/server/route";
import { usageOverview } from "@/lib/usage/server/overview";

// GET /api/usage/overview[?fresh=1] — READ-ONLY: which Usage Management objects this org has, live record counts and status
// breakdowns, whether the Usage Product Validation / Activation / Consumption Trace APIs exist, and the org's usage model types.
export async function GET(req: NextRequest) {
  return usageRoute(req, client => usageOverview(client, { fresh: req.nextUrl.searchParams.get("fresh") === "1" }), "Failed to load Usage Management");
}
