import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { caseEscalationInfo, escalateCases } from "@/lib/crm/server/records";

type Params = { params: Promise<{ object: string }> };
const casesOnly = (object: string) => { if (object !== "cases") throw new CrmInputError("Only cases can be escalated."); };

// GET /api/crm/cases/escalate — the org's "Escalated" Status and "High" Priority values (null when missing).
export async function GET(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async api => { casesOnly(object); return caseEscalationInfo(api); }, "Couldn't read the Case picklists");
}

// POST /api/crm/cases/escalate { ids, raisePriority } — Status → Escalated (and Priority → High).
export async function POST(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async (api, body) => { casesOnly(object); return { results: await escalateCases(api, body.ids, body.raisePriority !== false) }; }, "Couldn't escalate the cases");
}
