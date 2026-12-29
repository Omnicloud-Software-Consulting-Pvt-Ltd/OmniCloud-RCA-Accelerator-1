import type { SalesforceClient } from "@/lib/salesforce/client";
import { USAGE_LOOKUP_SOURCES, toLookupTable, type UsageLookupTable } from "@/lib/usage/decisionTables";
import { hasObject, selectFor } from "@/lib/usage/server/soql";

/** Active decision tables built on PricebookEntry / PriceBookRateCard / RateCardEntry, each compared with its source records' newest change. */
export async function usageLookupTables(client: SalesforceClient): Promise<UsageLookupTable[]> {
  if (!(await hasObject(client, "DecisionTable"))) return [];
  const { select, has } = await selectFor(client, "DecisionTable", ["Id", "DeveloperName", "MasterLabel", "SetupName", "SourceObject", "UsageType", "LastSyncDate", "LastIncrementalSyncDate", "RefreshStatus", "RefreshFailureReason", "Status"]);
  if (!has("SourceObject")) return [];
  const sources = USAGE_LOOKUP_SOURCES.map(s => `'${s}'`).join(",");
  const rows = (await client.query<Record<string, unknown>>(`SELECT ${select} FROM DecisionTable WHERE SourceObject IN (${sources})${has("Status") ? " AND Status = 'Active'" : ""} ORDER BY SourceObject`)).records;
  const changed = new Map<string, string | null>();
  for (const src of new Set(rows.map(r => String(r.SourceObject)))) {
    try {
      const r = (await client.query<{ m: string | null }>(`SELECT MAX(LastModifiedDate) m FROM ${src}`)).records[0];
      changed.set(src, r?.m ?? null);
    } catch { changed.set(src, null); }
  }
  return rows.map(r => toLookupTable(r, changed.get(String(r.SourceObject)) ?? null));
}

/** Salesforce's standard refreshDecisionTable action, one table at a time; returns what Salesforce said for each (queued / error). */
export async function refreshLookupTables(client: SalesforceClient, names: string[]): Promise<{ name: string; ok: boolean; status: string | null; error: string | null }[]> {
  const out: { name: string; ok: boolean; status: string | null; error: string | null }[] = [];
  for (const name of names) {
    try {
      const r = await client.request<{ isSuccess?: boolean; outputValues?: { Status?: string } | null; errors?: { message?: string }[] | null }[]>(
        "/actions/standard/refreshDecisionTable", { method: "POST", body: JSON.stringify({ inputs: [{ DecisionTableApiName: name }] }) });
      const first = r?.[0];
      out.push({ name, ok: first?.isSuccess === true, status: first?.outputValues?.Status ?? null, error: first?.isSuccess === true ? null : (first?.errors ?? []).map(e => e.message).filter(Boolean).join("; ") || "Salesforce didn't accept the refresh." });
    } catch (err) {
      out.push({ name, ok: false, status: null, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
