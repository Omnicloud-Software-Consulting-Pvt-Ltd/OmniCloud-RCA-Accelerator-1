import { crmFields, lookupIdKey, type CrmObjectId } from "@/lib/crm/objects";
import { rowToValues } from "@/lib/crm/importFields";
import { planRecordName } from "@/lib/crm/plan";
import type { CrmApi } from "./api";
import { buildPayload, type LookupCache } from "./payload";

export interface CrmImportRowResult {
  index: number;
  name: string;
  status: "ready" | "warning" | "error";
  /** Values to create with (lookups carry their resolved Id under `<id>__id`) — null when the row has errors. */
  values: Record<string, string> | null;
  errors: string[];
  warnings: string[];
}

/** Validate every spreadsheet row exactly as the create call will send it (org describe, picklists, lookups). Reads only. */
export async function validateImportRows(api: CrmApi, object: CrmObjectId, rows: Record<string, string>[], mapping: Record<string, string | null>, today: string) {
  const known = new Set(crmFields(object).map(f => f.id));
  const cleanMapping = Object.fromEntries(Object.entries(mapping).filter(([k, v]) => known.has(k) && (v === null || typeof v === "string")));
  const cache: LookupCache = new Map();
  const results: CrmImportRowResult[] = [];
  for (let i = 0; i < rows.length; i++) {
    const values = rowToValues(rows[i], cleanMapping);
    const built = await buildPayload(api, object, values, today, cache);
    const warnings = built.skipped.map(s => `${s.label} not saved: ${s.reason}.`);
    const name = planRecordName({ object, values });
    if (built.errors.length) { results.push({ index: i, name, status: "error", values: null, errors: built.errors.map(e => e.message), warnings }); continue; }
    const withIds = { ...values };
    for (const [fieldId, id] of Object.entries(built.resolvedIds)) withIds[lookupIdKey(fieldId)] = id;
    results.push({ index: i, name, status: warnings.length ? "warning" : "ready", values: withIds, errors: [], warnings });
  }
  return {
    rows: results,
    summary: { total: results.length, ready: results.filter(r => r.status !== "error").length, errors: results.filter(r => r.status === "error").length, warnings: results.filter(r => r.status === "warning").length },
  };
}
