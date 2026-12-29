import type { NextRequest } from "next/server";
import { droRoute } from "@/lib/dro/server/route";
import { builderOptions } from "@/lib/dro/server/builder";

// GET /api/dro/builder/options — READ-ONLY: the org's picklists, integration provider definitions, queues, autolaunched flows and
// existing step definition group names for the Orchestration Plan Builder.
export async function GET(req: NextRequest) {
  return droRoute(req, async client => ({ success: true, ...(await builderOptions(client)) }), "Failed to load builder options");
}
