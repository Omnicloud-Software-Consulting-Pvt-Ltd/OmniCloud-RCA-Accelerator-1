import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CrmInputError, isLookupObject, searchLookup } from "@/lib/crm/server/api";

// GET /api/crm/lookup?object=Account&q=acme[&accountId=001…] — type-ahead search for a lookup field (read-only).
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  return crmRoute(req, async api => {
    const object = sp.get("object");
    if (!isLookupObject(object)) throw new CrmInputError("Unknown lookup object.");
    return { results: await searchLookup(api, object, sp.get("q") ?? "", sp.get("accountId")) };
  }, "Search failed");
}
