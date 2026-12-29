import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { isHistoryObject, listCrmRecords } from "@/lib/crm/server/records";

type Params = { params: Promise<{ object: string }> };

// GET /api/crm/[object]/records?q=&offset=&filter=unconverted|open — the History card list, newest first (read-only).
export async function GET(req: NextRequest, { params }: Params) {
  const { object } = await params;
  const sp = new URL(req.url).searchParams;
  return crmRoute(req, async api => {
    if (!isHistoryObject(object)) throw new CrmInputError(`History isn't available for "${object}".`);
    const filter = sp.get("filter");
    return listCrmRecords(api, object, { q: sp.get("q") ?? "", offset: Number(sp.get("offset") ?? 0) || 0, filter: filter === "unconverted" || filter === "open" ? filter : null });
  }, "Couldn't load the records");
}
