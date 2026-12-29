import type { NextRequest } from "next/server";
import { droRoute } from "@/lib/dro/server/route";
import { exceptionQueue } from "@/lib/dro/server/runtime";

// GET /api/dro/exceptions — failed / fatally failed / on-hold / in-jeopardy steps with the likely fallout rule, plus every jeopardy and
// fallout rule in the org. AUTOMATIC FALLOUT ROUTING first: Fatally Failed steps with no queue are put in their fallout rule's queue
// (FalloutQueueId + OwnerId, read back) — Salesforce never does this itself. Everything else is read-only. ?autoRoute=0 skips routing.
export async function GET(req: NextRequest) {
  return droRoute(req, async client => ({ success: true, ...(await exceptionQueue(client, Date.now(), { autoRoute: req.nextUrl.searchParams.get("autoRoute") !== "0" })) }), "Failed to load exceptions");
}
