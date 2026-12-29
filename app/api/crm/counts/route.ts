import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CRM_OBJECT_IDS, CRM_OBJECTS } from "@/lib/crm/objects";
import { compactNumber } from "@/lib/crm/server/stats";

// GET /api/crm/counts — total record count per Core CRM object (sidebar badges). An object the user can't query is left out.
export async function GET(req: NextRequest) {
  return crmRoute(req, async api => {
    const entries = await Promise.all(CRM_OBJECT_IDS.map(async id => {
      try { return [id, compactNumber(await api.count(`SELECT COUNT() FROM ${CRM_OBJECTS[id].sobject}`))] as const; } catch { return null; }
    }));
    return { counts: Object.fromEntries(entries.filter((e): e is readonly [typeof CRM_OBJECT_IDS[number], string] => !!e)) };
  }, "Couldn't load counts");
}
