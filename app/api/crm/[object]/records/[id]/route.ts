import { NextResponse, type NextRequest } from "next/server";
import { crmRoute, todayUtc } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { getCrmRecord, isHistoryObject, updateCrmRecord } from "@/lib/crm/server/records";

type Params = { params: Promise<{ object: string; id: string }> };

// GET /api/crm/[object]/records/[id] — one record as the form's values (for the Edit form).
export async function GET(req: NextRequest, { params }: Params) {
  const { object, id } = await params;
  return crmRoute(req, async api => {
    if (!isHistoryObject(object)) throw new CrmInputError(`Editing isn't available for "${object}".`);
    return getCrmRecord(api, object, id);
  }, "Couldn't load the record");
}

// PATCH /api/crm/[object]/records/[id] { values } — save the Edit form (same validation as Create; leads can convert here).
export async function PATCH(req: NextRequest, { params }: Params) {
  const { object, id } = await params;
  return crmRoute(req, async (api, body) => {
    if (!isHistoryObject(object)) throw new CrmInputError(`Editing isn't available for "${object}".`);
    const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
    const r = await updateCrmRecord(api, object, id, values, todayUtc());
    if (!r.success) return NextResponse.json({ error: r.errors.map(e => e.message).join(" "), errors: r.errors, skipped: r.skipped, code: "VALIDATION" }, { status: 422 });
    return r;
  }, "Couldn't save the record");
}
