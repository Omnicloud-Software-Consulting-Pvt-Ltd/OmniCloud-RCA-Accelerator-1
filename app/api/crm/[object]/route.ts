import { NextResponse, type NextRequest } from "next/server";
import { crmObjectParam, crmRoute, todayUtc } from "@/lib/crm/server/route";
import { createCrmRecord } from "@/lib/crm/server/payload";

type Params = { params: Promise<{ object: string }> };

// POST /api/crm/[object] { values } — create one Account / Contact / Lead / Opportunity / Case. The form values are mapped to
// Salesforce fields and validated against the org's live describe on the server; lookups must be a picked Id or an exact name.
export async function POST(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async (api, body) => {
    const o = crmObjectParam(object);
    const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
    const r = await createCrmRecord(api, o, values, todayUtc());
    if (!r.success) return NextResponse.json({ error: r.errors.map(e => e.message).join(" "), errors: r.errors, skipped: r.skipped, code: "VALIDATION" }, { status: 422 });
    return NextResponse.json(r, { status: 201 });
  }, "Failed to create record");
}
