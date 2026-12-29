import type { NextRequest } from "next/server";
import { UsageInputError, requireId, usageRoute } from "@/lib/usage/server/route";
import { traceConsumption } from "@/lib/usage/server/business";

// POST /api/usage/consumption/trace — { liableSummaryIds: Id[] }. Salesforce's consumption traceability API (read-only): traces
// liable summaries back through rating and summaries to the ingested usage. Returns Salesforce's data or error as-is.
export async function POST(req: NextRequest) {
  return usageRoute(req, async (client, body) => {
    const ids = Array.isArray(body.liableSummaryIds) ? body.liableSummaryIds : [];
    if (!ids.length || ids.length > 50) throw new UsageInputError("Pick between 1 and 50 liable summaries to trace.");
    return { success: true, trace: await traceConsumption(client, ids.map((x, i) => requireId(x, `liableSummaryIds[${i}]`))) };
  }, "Consumption trace failed");
}
