/**
 * PRICING & RATING LOOKUP TABLES for usage products. Salesforce prices a quote line and finds a usage line's applicable rate through
 * decision tables built from PricebookEntry, PriceBookRateCard and RateCardEntry records. A table only sees records as of its last
 * sync, so a newly configured usage product isn't quotable / ratable until the tables are refreshed (verified p10 + p13, 2026-11-17:
 * "We couldn't retrieve the product and price information… refresh the Decision Tables"; blank Applicable Rate).
 */

/** Source objects whose decision tables a usage product depends on. */
export const USAGE_LOOKUP_SOURCES = ["PricebookEntry", "PriceBookRateCard", "RateCardEntry"] as const;

export interface UsageLookupTable {
  id: string;
  name: string;
  label: string | null;
  sourceObject: string;
  usageType: string | null;
  /** Last full refresh. */
  lastSync: string | null;
  /** Last incremental sync (tables that sync changed rows on their own). */
  lastIncrementalSync: string | null;
  refreshStatus: string | null;
  refreshFailure: string | null;
  /** Newest LastModifiedDate among the table's source records. */
  sourceChangedAt: string | null;
  /** True when source records changed after the table last synced — new prices / rates are invisible to Salesforce. */
  stale: boolean;
  /** A refresh is queued or running. */
  refreshing: boolean;
}

const time = (v: string | null | undefined) => (v ? Date.parse(v) : NaN);
const BUSY = /queue|progress|pending|running|submitted/i;

/** Stale = a source record changed after the later of the table's full and incremental syncs (1 s tolerance). */
export function isStale(t: Pick<UsageLookupTable, "lastSync" | "lastIncrementalSync" | "sourceChangedAt">): boolean {
  const changed = time(t.sourceChangedAt);
  if (Number.isNaN(changed)) return false;
  const synced = Math.max(...[time(t.lastSync), time(t.lastIncrementalSync)].filter(n => !Number.isNaN(n)), -Infinity);
  return synced === -Infinity || changed > synced + 1000;
}

export const isRefreshing = (status: string | null | undefined) => BUSY.test(status ?? "");

export function toLookupTable(row: Record<string, unknown>, sourceChangedAt: string | null): UsageLookupTable {
  const s = (k: string) => (typeof row[k] === "string" ? (row[k] as string) : null);
  const base = {
    // MasterLabel / SetupName read "Decision Tables" for every table (p13), so the label is the API name made readable.
    id: s("Id") ?? "", name: s("DeveloperName") ?? s("Id") ?? "", label: (s("DeveloperName") ?? "").replace(/_/g, " ") || null, sourceObject: s("SourceObject") ?? "",
    usageType: s("UsageType"), lastSync: s("LastSyncDate"), lastIncrementalSync: s("LastIncrementalSyncDate"),
    refreshStatus: s("RefreshStatus"), refreshFailure: s("RefreshFailureReason"), sourceChangedAt,
  };
  return { ...base, stale: isStale(base), refreshing: isRefreshing(base.refreshStatus) };
}
