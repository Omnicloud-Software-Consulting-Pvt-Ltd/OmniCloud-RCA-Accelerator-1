import type { NextRequest } from "next/server";
import { DroInputError, droRoute } from "@/lib/dro/server/route";
import { routeFallout } from "@/lib/dro/server/runtime";

// POST /api/dro/fallout/route — { confirm: true, stepIds?: string[] }. WRITES FulfillmentStep.FalloutQueueId + OwnerId: assigns Fatally
// Failed steps that have no fallout queue to the queue named by their matching fallout rule (Salesforce retries but never routes —
// verified p13 / p14). Returns each step's decision and the values read back.
export async function POST(req: NextRequest) {
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Routing steps to a fallout queue changes Salesforce — confirm it first.");
    const stepIds = Array.isArray(body.stepIds) ? body.stepIds.filter((x: unknown): x is string => typeof x === "string" && /^[a-zA-Z0-9]{15,18}$/.test(x)) : undefined;
    return { success: true, ...(await routeFallout(client, { stepIds })) };
  }, "Fallout routing failed");
}
