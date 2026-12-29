import type { SalesforceClient } from "@/lib/salesforce/client";
import type { RampApi } from "@/lib/ramp/server/api";

/**
 * Revenue Lifecycle Management "Application Usage Assignment" (AppUsageAssignment: RecordId + AppUsageType) on quotes and orders.
 *
 * Salesforce only turns an order into ASSETS when the order has an assignment with AppUsageType RevenueLifecycleManagement (or
 * SubscriptionManagement). Live p15 2026-11-24, order 00000121: DRO completed the plan, then RevenueTransactionErrorLog RTE-000000017
 * (Category OrderToAsset, AssetizationFailed): "The order must have a related Application Usage Assignment with an Application Usage
 * Type of RevenueLifecycleManagement or SubscriptionManagement." — no asset, so no amend / renew / cancel.
 * Some orgs (p14) add the assignment automatically to every new quote (and createOrderFromQuote copies it to the order); p15 doesn't, and
 * the app creates quotes / orders with a plain sObject insert. So the app adds it when it's missing. Never throws.
 */
export const RLM_USAGE_TYPE = "RevenueLifecycleManagement";
const ACCEPTED = /^(RevenueLifecycleManagement|SubscriptionManagement)$/;

export interface AppUsageApi {
  query(soql: string): Promise<Record<string, unknown>[]>;
  create(sobject: string, fields: Record<string, unknown>): Promise<{ id: string | null; error: string | null }>;
  describe(sobject: string): Promise<{ fields?: { name: string; createable?: boolean; picklistValues?: { value: string; active?: boolean }[] }[] } | null>;
}

export type AppUsageResult =
  | { status: "exists" | "created"; id: string | null; usageType: string }
  | { status: "unsupported"; reason: string }
  | { status: "failed"; error: string };

const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** Read-only: true / false, or null when the org has no AppUsageAssignment object (nothing to check). */
export async function hasRlmAppUsage(api: AppUsageApi, recordId: string): Promise<boolean | null> {
  try {
    if (!(await api.describe("AppUsageAssignment"))) return null;
    const rows = await api.query(`SELECT Id, AppUsageType FROM AppUsageAssignment WHERE RecordId = '${esc(recordId)}'`);
    return rows.some(r => ACCEPTED.test(String(r.AppUsageType ?? "")));
  } catch {
    return null;
  }
}

/** Add the RevenueLifecycleManagement assignment to a quote / order unless it already has an accepted one. */
export async function ensureRlmAppUsage(api: AppUsageApi, recordId: string): Promise<AppUsageResult> {
  try {
    const d = await api.describe("AppUsageAssignment");
    if (!d) return { status: "unsupported", reason: "This org has no Application Usage Assignment object." };
    const field = (n: string) => d.fields?.find(f => f.name === n);
    const rows = await api.query(`SELECT Id, AppUsageType FROM AppUsageAssignment WHERE RecordId = '${esc(recordId)}'`);
    const hit = rows.find(r => ACCEPTED.test(String(r.AppUsageType ?? "")));
    if (hit) return { status: "exists", id: (hit.Id as string) ?? null, usageType: String(hit.AppUsageType) };
    if (!field("RecordId")?.createable || !field("AppUsageType")?.createable) return { status: "unsupported", reason: "Application Usage Assignment can't be created by your user." };
    const values = field("AppUsageType")?.picklistValues ?? [];
    if (values.length && !values.some(v => v.value === RLM_USAGE_TYPE && v.active !== false)) return { status: "unsupported", reason: `This org has no "${RLM_USAGE_TYPE}" application usage type.` };
    const r = await api.create("AppUsageAssignment", { RecordId: recordId, AppUsageType: RLM_USAGE_TYPE });
    return r.id ? { status: "created", id: r.id, usageType: RLM_USAGE_TYPE } : { status: "failed", error: r.error ?? "Salesforce didn't create the Application Usage Assignment." };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

const firstError = (body: unknown): string | null => {
  const e = Array.isArray(body) ? (body[0] as { message?: string } | undefined) : (body as { message?: string } | null);
  return e?.message ?? (body ? JSON.stringify(body).slice(0, 300) : null);
};

export function appUsageApiFromClient(client: SalesforceClient): AppUsageApi {
  return {
    query: async soql => (await client.query<Record<string, unknown>>(soql)).records,
    create: async (sobject, fields) => {
      try {
        const r = await client.createRecord(sobject, fields);
        return r?.id ? { id: r.id, error: null } : { id: null, error: firstError((r as { errors?: unknown })?.errors) };
      } catch (e) {
        return { id: null, error: e instanceof Error ? e.message : String(e) };
      }
    },
    describe: async sobject => {
      try { return (await client.describeObject(sobject)) as unknown as Awaited<ReturnType<AppUsageApi["describe"]>>; } catch { return null; }
    },
  };
}

export function appUsageApiFromRamp(api: RampApi): AppUsageApi {
  return {
    query: soql => api.query(soql),
    create: async (sobject, fields) => {
      const r = await api.call("POST", `/sobjects/${sobject}`, fields);
      const id = (r.body as { id?: string } | null)?.id ?? null;
      return r.status < 300 && id ? { id, error: null } : { id: null, error: firstError(r.body) ?? `HTTP ${r.status}` };
    },
    describe: async sobject => (await api.describe(sobject)) as Awaited<ReturnType<AppUsageApi["describe"]>>,
  };
}

/** One-line explanation for the UI / API responses. */
export function describeAppUsage(r: AppUsageResult, what: string): string | null {
  if (r.status === "created") return `Added the Revenue Lifecycle Management usage assignment to the ${what} (this org doesn't add it automatically; without it Salesforce can't create assets).`;
  if (r.status === "failed") return `Couldn't add the Revenue Lifecycle Management usage assignment to the ${what}: ${r.error}. Salesforce won't create assets from it until it has one.`;
  return null;
}
