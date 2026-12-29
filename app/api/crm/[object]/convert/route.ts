import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { convertedStatuses, convertLeads } from "@/lib/crm/server/records";

type Params = { params: Promise<{ object: string }> };
const leadsOnly = (object: string) => { if (object !== "leads") throw new CrmInputError("Only leads can be converted."); };

// GET /api/crm/leads/convert — the org's converted Lead statuses.
export async function GET(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async api => { leadsOnly(object); return { statuses: await convertedStatuses(api) }; }, "Couldn't load the lead statuses");
}

// POST /api/crm/leads/convert { ids, status } — native conversion of each lead (Account + Contact + Opportunity).
export async function POST(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async (api, body) => { leadsOnly(object); return { results: await convertLeads(api, body.ids, body.status) }; }, "Couldn't convert the leads");
}
