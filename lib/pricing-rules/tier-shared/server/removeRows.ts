/**
 * Removes one product's quantity rows (PriceAdjustmentTier) from a price adjustment schedule, so no pricing procedure can
 * find them any more. Shared by the Reusable Tier and Reusable Volume cards. Runs only on the user's confirmed click.
 *
 * Salesforce only allows tier rows to change while their schedule is inactive, so: switch the schedule off → delete the
 * rows → switch it on again (ALWAYS, also when the delete fails, so other products' pricing never stays off) → refresh the
 * lookup table Salesforce prices from (without it, quotes keep using the old copy of the rows).
 * The reusable pricing procedure itself is NOT touched: every other product still uses it.
 */
import type { SalesforceClient } from "@/lib/salesforce/client";
import { AbpcInputError } from "@/lib/pricing-rules/attribute-combination/server/context";
import { refreshTierDecisionTable } from "@/lib/pricing-rules/tier-based/create/decisionTableRefresh";
import type { ExistingTier } from "./interpret";

export interface RemoveStep { label: string; status: "done" | "warning" | "failed"; detail: string | null }
export interface RemoveRowsResult { ok: boolean; error: string | null; steps: RemoveStep[]; removed: number; warnings: string[] }

/** What Remove would delete, for the user to confirm (read only). */
export interface RemovePreview {
  product: { id: string; name: string };
  scheduleName: string | null;
  rows: ExistingTier[];
  summary: string[];
}

/** The ids the user confirmed must still be exactly the product's rows, so nothing unseen is deleted. */
export function checkConfirmedIds(sent: unknown, rows: ExistingTier[]): void {
  const want = new Set(Array.isArray(sent) ? sent.filter((x): x is string => typeof x === "string").map(x => x.slice(0, 15)) : []);
  const have = new Set(rows.map(r => r.id.slice(0, 15)));
  if (want.size !== have.size || [...have].some(x => !want.has(x))) {
    throw new AbpcInputError("The product's rows in Salesforce changed since you reviewed them. Click Remove again to see the current rows.", 409);
  }
}

export async function removeScheduleRows(client: SalesforceClient, opts: {
  scheduleId: string;
  scheduleName: string;
  scheduleActive: boolean | null;
  rowIds: string[];
  lookup: { id: string | null; apiName: string | null; name: string | null };
  rowWord: string;
}): Promise<RemoveRowsResult> {
  const steps: RemoveStep[] = [];
  const warnings: string[] = [];
  const step = (label: string, status: RemoveStep["status"], detail?: string | null) => steps.push({ label, status, detail: detail ?? null });
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  if (!opts.rowIds.length) return { ok: true, error: null, steps, removed: 0, warnings };
  let switchedOff = false;
  let error: string | null = null;
  let removed = 0;
  try {
    if (opts.scheduleActive !== false) {
      try {
        await client.updateRecord("PriceAdjustmentSchedule", opts.scheduleId, { IsActive: false });
        switchedOff = true;
        step(`Switch off "${opts.scheduleName}"`, "done", `${opts.rowWord} rows can only be removed while the schedule is off.`);
      } catch (e) { throw new Error(`"${opts.scheduleName}" couldn't be switched off, which Salesforce needs before rows are removed: ${msg(e)}. Nothing was removed.`); }
    }
    for (let i = 0; i < opts.rowIds.length; i += 200) {
      const r = await client.compositeDelete(opts.rowIds.slice(i, i + 200), true);
      const bad = r.find(x => !x.success);
      if (bad) throw new Error(`Salesforce didn't remove the rows: ${bad.errors?.[0]?.message ?? "rejected"}.`);
      removed += r.length;
    }
    step(`Remove ${removed} ${opts.rowWord.toLowerCase()} row(s)`, "done");
  } catch (e) {
    error = msg(e);
    step("Stopped", "failed", error);
  }
  if (switchedOff) {
    try { await client.updateRecord("PriceAdjustmentSchedule", opts.scheduleId, { IsActive: true }); step(`Switch on "${opts.scheduleName}"`, "done"); }
    catch (e) {
      step(`Switch on "${opts.scheduleName}"`, "failed", msg(e));
      warnings.push(`"${opts.scheduleName}" couldn't be switched back on (${msg(e)}). Activate it in Salesforce now, or no product gets these prices.`);
    }
  }
  if (removed > 0) {
    const refresh = await refreshAndWait(client, opts.lookup);
    step(`Refresh the "${opts.lookup.name ?? opts.lookup.apiName ?? "lookup"}" table`, refresh.warning ? "warning" : "done", refresh.warning ?? "Salesforce finished the refresh, so pricing no longer sees the removed rows.");
    if (refresh.warning) warnings.push(`${refresh.warning} Until it finishes, Salesforce still prices quotes from its old copy, which includes the removed rows.`);
  }
  return { ok: !error, error, steps, removed, warnings };
}

const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
const RUNNING = /^(initiated|inprogress|in progress|queued|pending)$/i;

/**
 * Deleted rows stop applying only when Salesforce has rebuilt the lookup table it prices from. A refresh request is queued
 * and runs in the background, so this asks for a FULL rebuild (an incremental one isn't guaranteed to drop deleted rows) and
 * waits until Salesforce reports it Completed with a newer sync date. A refresh already running is waited for first.
 * Returns a warning (never throws) when it can't be confirmed in time.
 */
export async function refreshAndWait(client: SalesforceClient, lookup: { id: string | null; apiName: string | null; name: string | null }, timeoutMs = 120_000, pollMs = 4000): Promise<{ refreshed: boolean; warning: string | null }> {
  const label = lookup.name ?? lookup.apiName ?? "lookup";
  const where = lookup.id ? `Id = '${lookup.id.replace(/'/g, "")}'` : lookup.apiName ? `DeveloperName = '${lookup.apiName.replace(/'/g, "")}'` : null;
  if (!where) {
    const r = await refreshTierDecisionTable(client, lookup);
    return { refreshed: false, warning: r.warning ?? `The "${label}" table couldn't be identified, so the refresh couldn't be confirmed. Refresh it in Setup → Decision Tables.` };
  }
  type T = { DeveloperName: string; LastSyncDate: string | null; LastIncrementalSyncDate?: string | null; RefreshStatus: string | null; RefreshFailureReason?: string | null };
  // Salesforce stamps a finished refresh on LastSyncDate or LastIncrementalSyncDate (seen: a full request stamping only the
  // incremental date), so the newest of the two is the table's "last synced".
  const synced = (x: T) => [x.LastSyncDate, x.LastIncrementalSyncDate].filter((d): d is string => !!d).sort().pop() ?? null;
  const read = async (): Promise<T | null> => (await client.query<T>(`SELECT DeveloperName, LastSyncDate, LastIncrementalSyncDate, RefreshStatus, RefreshFailureReason FROM DecisionTable WHERE ${where} LIMIT 1`).then(r => r.records).catch(() => [] as T[]))[0] ?? null;
  const deadline = Date.now() + timeoutMs;
  let t = await read();
  if (!t) return { refreshed: false, warning: `The "${label}" table wasn't found, so the refresh couldn't be confirmed. Refresh it in Setup → Decision Tables.` };
  // One refresh at a time: let a running one finish before asking for ours.
  while (RUNNING.test(String(t.RefreshStatus ?? "")) && Date.now() < deadline) { await pause(pollMs); t = (await read()) ?? t; }
  if (RUNNING.test(String(t.RefreshStatus ?? ""))) return { refreshed: false, warning: `Salesforce is still busy with an earlier refresh of the "${label}" table (${t.RefreshStatus}), so a new one couldn't start yet. Refresh it in Setup → Decision Tables once that finishes.` };
  const before = synced(t);
  try {
    const body = await client.request<unknown>("/actions/standard/refreshDecisionTable", { method: "POST", body: JSON.stringify({ inputs: [{ DecisionTableApiName: t.DeveloperName, isDecisionTableIncremental: false }] }) });
    const r0 = Array.isArray(body) ? (body[0] as { isSuccess?: boolean; errors?: { message?: string }[] }) : null;
    if (r0?.isSuccess === false) return { refreshed: false, warning: `Salesforce refused to refresh the "${label}" table: ${r0.errors?.map(e => e.message).join("; ") || "no reason given"}.` };
  } catch (e) {
    return { refreshed: false, warning: `The refresh of the "${label}" table couldn't be requested (${e instanceof Error ? e.message : String(e)}). Refresh it in Setup → Decision Tables.` };
  }
  while (Date.now() < deadline) {
    await pause(pollMs);
    const x = await read();
    if (!x) continue;
    if (/^completed$/i.test(String(x.RefreshStatus ?? "")) && synced(x) !== before) return { refreshed: true, warning: null };
    if (/fail|error/i.test(String(x.RefreshStatus ?? ""))) return { refreshed: false, warning: /storage.?limit/i.test(String(x.RefreshFailureReason ?? ""))
      ? `Salesforce couldn't refresh the "${label}" table because the org is out of data storage (Setup → Storage Usage). The rows are deleted, but pricing keeps using the old copy until storage is freed and the table is refreshed.`
      : `Salesforce's refresh of the "${label}" table ended with status ${x.RefreshStatus}${x.RefreshFailureReason ? ` (${String(x.RefreshFailureReason).split("\n")[0].slice(0, 200)})` : ""}. Refresh it again in Setup → Decision Tables.` };
  }
  return { refreshed: false, warning: `Salesforce accepted the refresh of the "${label}" table but hasn't finished it yet (it runs in the background).` };
}
