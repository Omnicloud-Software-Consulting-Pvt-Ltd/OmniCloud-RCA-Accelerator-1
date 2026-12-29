import type { NextRequest } from "next/server";
import { DroInputError, droRoute, requireId } from "@/lib/dro/server/route";
import { fixRuleHealth, ruleHealth } from "@/lib/dro/server/fulfillment";

// GET /api/dro/rule-health — READ-ONLY: duplicate / conflicting fallout and jeopardy rules and whether their decision tables are stale.
export async function GET(req: NextRequest) {
  return droRoute(req, async client => ({ success: true, health: await ruleHealth(client) }), "Failed to check the DRO rules");
}

// POST /api/dro/rule-health — { confirm: true, removeIds?: string[], refresh?: boolean }. WRITES: deletes only rules that are exact
// duplicates of an older rule (re-checked on the server; the oldest is kept), then refreshes the fallout / jeopardy decision tables.
export async function POST(req: NextRequest) {
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Changing DRO rules changes Salesforce — confirm it first.");
    const removeIds = Array.isArray(body.removeIds) ? body.removeIds.map((x, i) => requireId(x, `removeIds[${i}]`)) : [];
    return { success: true, ...(await fixRuleHealth(client, { removeIds, refresh: body.refresh === true })) };
  }, "Failed to fix the DRO rules");
}
