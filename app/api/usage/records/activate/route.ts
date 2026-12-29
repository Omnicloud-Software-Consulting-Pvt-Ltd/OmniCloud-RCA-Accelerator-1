import type { NextRequest } from "next/server";
import { UsageInputError, requireId, usageRoute } from "@/lib/usage/server/route";
import { loadEditContext, updateBillingRecord } from "@/lib/billing/server/edit";
import { clearBillingStatsCache } from "@/lib/billing/server/stats";
import { ACTIVATABLE_USAGE_MODULES } from "@/lib/usage/modules";
import { getBillingModule } from "@/lib/billing/registry";
import { getModuleSchema } from "@/lib/billing/server/discovery";

// POST /api/usage/records/activate — { moduleKey, id, confirm: true }. WRITES Status = Active on one Draft usage record (product usage
// resource, rate card entry or grant). Salesforce validation rejects a Draft product usage resource / rate card entry (verified p10
// 2026-11-17) and neither can return to Draft afterwards, so this is confirmed explicitly. It goes through the shared edit pipeline
// (server-side validation against the live record, then one all-or-nothing save) and the record is read back.
export async function POST(req: NextRequest) {
  return usageRoute(req, async (client, body) => {
    const moduleKey = typeof body.moduleKey === "string" ? body.moduleKey : "";
    if (!ACTIVATABLE_USAGE_MODULES.includes(moduleKey)) throw new UsageInputError(`Only ${ACTIVATABLE_USAGE_MODULES.join(", ")} records can be activated here.`);
    const id = requireId(body.id, "id");
    if (body.confirm !== true) throw new UsageInputError("Activating a usage record must be confirmed explicitly (confirm: true) — it can't go back to Draft.");
    const ctx = await loadEditContext(client, moduleKey, id);
    if (ctx.draft.fields.Status === "Active") return { success: true, status: "Active", message: "Already Active." };
    const out = await updateBillingRecord(client, moduleKey, id, { ...ctx.draft, fields: { ...ctx.draft.fields, Status: "Active" } }, ctx.links);
    clearBillingStatsCache();
    if (!out.ok) return { success: false, error: out.error, possibleCause: out.possibleCause, code: out.code };
    const sobject = getBillingModule(moduleKey) ? (await getModuleSchema(client, moduleKey)).sobject : null;
    const back = sobject ? (await client.query<{ Status: string | null }>(`SELECT Status FROM ${sobject} WHERE Id = '${id}'`)).records[0] : null;
    if (back && back.Status !== "Active") return { success: false, error: `Salesforce accepted the update but the record is ${back.Status ?? "blank"}, not Active.` };
    return { success: true, status: "Active" };
  }, "Failed to activate the usage record");
}
