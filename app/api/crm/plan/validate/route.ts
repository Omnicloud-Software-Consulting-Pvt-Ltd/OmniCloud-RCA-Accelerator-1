import type { NextRequest } from "next/server";
import { crmRoute, todayUtc } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { validatePlanRecords } from "@/lib/crm/server/plan";
import { isCrmObjectId } from "@/lib/crm/objects";
import type { CrmPlanRecord } from "@/lib/crm/plan";

const str = (o: unknown): Record<string, string> =>
  o && typeof o === "object" ? Object.fromEntries(Object.entries(o as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {};

// POST /api/crm/plan/validate { records } — re-check an edited plan (read-only; nothing is created).
export async function POST(req: NextRequest) {
  return crmRoute(req, async (api, body) => {
    if (!Array.isArray(body.records) || body.records.length > 25) throw new CrmInputError("records must be a list of up to 25 records.");
    const records = (body.records as Record<string, unknown>[]).map(r => {
      if (!isCrmObjectId(r.object) || typeof r.ref !== "string") throw new CrmInputError("Each record needs a ref and a CRM object.");
      return { ref: r.ref, object: r.object, values: str(r.values), links: str(r.links), lookups: Array.isArray(r.lookups) ? (r.lookups as CrmPlanRecord["lookups"]) : [] };
    });
    return { records: await validatePlanRecords(api, records, todayUtc()) };
  }, "Couldn't validate the records");
}
