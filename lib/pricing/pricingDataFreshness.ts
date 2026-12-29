/**
 * Price Book Entry decision tables — Salesforce's pricing and configurator read list prices from these tables, not from
 * PricebookEntry directly. A PricebookEntry created or changed after a table's last refresh is invisible to pricing until the
 * table is refreshed ("We couldn't retrieve the product and price information… refresh the Decision Tables").
 *
 * Verified on p10/p12/p13: the tables are the active DecisionTable rows with SourceObject = 'PricebookEntry', and
 * POST /actions/standard/refreshDecisionTable { DecisionTableApiName, isDecisionTableIncremental: false } queues a full refresh
 * (RefreshStatus → Completed, LastSyncDate moves). The action has no GET describe, so its existence is only known by calling it.
 */

type Row = Record<string, unknown>;
export interface PricingDataApi {
  query<T = Row>(soql: string): Promise<T[]>;
  call(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
}

export interface PricingTable { id: string; apiName: string; label: string | null; lastRefreshed: string | null; refreshStatus: string | null }
export interface StalePricingData { tables: PricingTable[]; newestEntry: { id: string; product: string | null; modifiedAt: string } | null }
export interface PricingRefreshResult { refreshed: string[]; failed: { apiName: string; error: string }[]; pending: string[] }

/** The pricing message Salesforce returns when a price isn't in its decision tables yet. */
export const STALE_PRICING_MESSAGE = /retrieve the product and price information|refresh the decision tables/i;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const ids = (xs: string[]) => xs.filter(x => /^[a-zA-Z0-9]{15,18}$/.test(x)).map(x => `'${x}'`).join(",");
const latest = (...ds: (string | null)[]) => ds.filter((d): d is string => !!d).sort().pop() ?? null;
const time = (d: string | null) => (d ? Date.parse(d.replace(/\+0000$/, "Z")) : 0);

export async function pricebookEntryTables(api: PricingDataApi): Promise<PricingTable[]> {
  const where = "FROM DecisionTable WHERE SourceObject = 'PricebookEntry' AND Status = 'Active'";
  // LastIncrementalSyncDate only exists on newer API versions (not v62): fall back to LastSyncDate alone.
  const rows = await api.query<Row>(`SELECT Id, DeveloperName, MasterLabel, LastSyncDate, LastIncrementalSyncDate, RefreshStatus ${where}`)
    .catch(e => (/LastIncrementalSyncDate/.test(e instanceof Error ? e.message : String(e)) ? api.query<Row>(`SELECT Id, DeveloperName, MasterLabel, LastSyncDate, RefreshStatus ${where}`) : Promise.reject(e)));
  return rows.map(r => ({ id: String(r.Id), apiName: String(r.DeveloperName), label: str(r.MasterLabel), lastRefreshed: latest(str(r.LastSyncDate), str(r.LastIncrementalSyncDate)), refreshStatus: str(r.RefreshStatus) }));
}

/** Pure: tables last refreshed before `changedAt` (an entry they don't contain yet). */
export function tablesOlderThan(tables: PricingTable[], changedAt: string): PricingTable[] {
  return tables.filter(t => time(t.lastRefreshed) < time(changedAt));
}

/** Tables that predate the newest active PricebookEntry of these products — i.e. pricing can't see that price yet. */
export async function stalePricingDataFor(api: PricingDataApi, productIds: string[]): Promise<StalePricingData> {
  const list = ids(productIds);
  if (!list) return { tables: [], newestEntry: null };
  const [entry] = await api.query<Row>(`SELECT Id, LastModifiedDate, Product2.Name FROM PricebookEntry WHERE Product2Id IN (${list}) AND IsActive = true ORDER BY LastModifiedDate DESC LIMIT 1`);
  if (!entry) return { tables: [], newestEntry: null };
  const modifiedAt = String(entry.LastModifiedDate);
  const tables = tablesOlderThan(await pricebookEntryTables(api), modifiedAt);
  return { tables, newestEntry: { id: String(entry.Id), product: str((entry.Product2 as Row | null)?.Name), modifiedAt } };
}

/** Full refresh of each table, then wait (bounded) until Salesforce reports it Completed with a newer refresh date. */
export async function refreshPricingTables(api: PricingDataApi, tables: PricingTable[], deps: { sleep: (ms: number) => Promise<void>; waitMs?: number; now?: () => number }): Promise<PricingRefreshResult> {
  const now = deps.now ?? Date.now;
  const out: PricingRefreshResult = { refreshed: [], failed: [], pending: [] };
  const started = new Map<string, string | null>();
  for (const t of tables) {
    const r = await api.call("POST", "/actions/standard/refreshDecisionTable", { inputs: [{ DecisionTableApiName: t.apiName, isDecisionTableIncremental: false }] });
    const res = Array.isArray(r.body) ? (r.body[0] as { isSuccess?: boolean; errors?: { message?: string; statusCode?: string }[] } | undefined) : undefined;
    if (r.status >= 300 || res?.isSuccess === false) {
      const msg = res?.errors?.map(e => `${e.statusCode ?? ""} ${e.message ?? ""}`.trim()).join("; ") || (Array.isArray(r.body) ? (r.body[0] as { message?: string })?.message : null) || `HTTP ${r.status}`;
      out.failed.push({ apiName: t.apiName, error: msg });
    } else started.set(t.apiName, t.lastRefreshed);
  }
  const until = now() + (deps.waitMs ?? 90_000);
  let waiting = [...started.keys()];
  while (waiting.length) {
    const current = new Map((await pricebookEntryTables(api)).map(t => [t.apiName, t]));
    waiting = waiting.filter(name => {
      const t = current.get(name);
      const done = !!t && /^completed$/i.test(t.refreshStatus ?? "") && time(t.lastRefreshed) > time(started.get(name) ?? null);
      if (done) out.refreshed.push(name);
      return !done;
    });
    if (!waiting.length || now() >= until) break;
    await deps.sleep(3000);
  }
  out.pending = waiting;
  return out;
}

export function describeRefresh(r: PricingRefreshResult): string {
  const parts = [
    r.refreshed.length ? `Refreshed ${r.refreshed.join(", ")}` : "",
    r.pending.length ? `still refreshing in Salesforce: ${r.pending.join(", ")} (try again in a minute)` : "",
    r.failed.length ? `couldn't refresh ${r.failed.map(f => `${f.apiName} (${f.error})`).join(", ")}` : "",
  ].filter(Boolean);
  return parts.join("; ") || "No Price Book Entry decision tables to refresh.";
}
