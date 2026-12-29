import type { NextRequest } from "next/server";
import { droRoute } from "@/lib/dro/server/route";
import { droOverview } from "@/lib/dro/server/overview";

// GET /api/dro/overview[?fresh=1] — READ-ONLY: which DRO objects this org has, live counts / status breakdowns, and whether the
// orchestrateSalesTransaction / decomposeSalesTransaction actions exist.
export async function GET(req: NextRequest) {
  return droRoute(req, client => droOverview(client, { fresh: req.nextUrl.searchParams.get("fresh") === "1" }), "Failed to load Dynamic Revenue Orchestrator");
}
