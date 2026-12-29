import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { assignCases, searchCaseOwners } from "@/lib/crm/server/records";

type Params = { params: Promise<{ object: string }> };
const casesOnly = (object: string) => { if (object !== "cases") throw new CrmInputError("Bulk Assign is available for cases."); };

// GET /api/crm/cases/assign?q= — users and Case queues to assign to.
export async function GET(req: NextRequest, { params }: Params) {
  const { object } = await params;
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return crmRoute(req, async api => { casesOnly(object); return { owners: await searchCaseOwners(api, q) }; }, "Couldn't search users and queues");
}

// POST /api/crm/cases/assign { ids, ownerId } — OwnerId → the picked user or queue.
export async function POST(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async (api, body) => { casesOnly(object); return { results: await assignCases(api, body.ids, body.ownerId) }; }, "Couldn't assign the cases");
}
