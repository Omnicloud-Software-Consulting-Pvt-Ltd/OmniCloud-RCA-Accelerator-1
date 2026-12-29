import type { NextRequest } from "next/server";
import { crmObjectParam, crmRoute, todayUtc } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { validateImportRows } from "@/lib/crm/server/importRows";
import { IMPORT_MAX_ROWS } from "@/lib/import/limits";

type Params = { params: Promise<{ object: string }> };

// POST /api/crm/[object]/import/validate { rows, mapping } — validate parsed CSV/Excel rows against the org (read-only).
export async function POST(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async (api, body) => {
    const o = crmObjectParam(object);
    if (!Array.isArray(body.rows)) throw new CrmInputError("rows must be a list.");
    if (body.rows.length > IMPORT_MAX_ROWS) throw new CrmInputError(`At most ${IMPORT_MAX_ROWS} rows per import.`);
    const rows = (body.rows as unknown[]).map(r => (r && typeof r === "object" ? Object.fromEntries(Object.entries(r as Record<string, unknown>).map(([k, v]) => [k, v == null ? "" : String(v)])) : {}));
    const mapping = body.mapping && typeof body.mapping === "object" ? (body.mapping as Record<string, string | null>) : {};
    return { success: true, ...(await validateImportRows(api, o, rows, mapping, todayUtc())) };
  }, "Couldn't validate the import");
}
