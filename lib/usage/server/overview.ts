import type { SalesforceClient } from "@/lib/salesforce/client";
import { getObjectCountStats } from "@/lib/billing/server/stats";
import { billingDescribe } from "@/lib/billing/server/discovery";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { USAGE_MODULES, USAGE_MODEL_TYPES, isSupportedUsageModel } from "@/lib/usage/modules";
import type { UsageOverview } from "@/lib/usage/types";
import { businessApiAvailability } from "./business";
import { hasObject, idList, n, s, selectFor } from "./soql";

/** Home page data: which usage objects the org has, record counts + status breakdowns, business-API availability, usage model labels. */
export async function usageOverview(client: SalesforceClient, opts: { fresh?: boolean } = {}): Promise<UsageOverview> {
  const [modules, businessApis, businessApiVersion, usageModelTypes] = await Promise.all([
    getObjectCountStats(client, USAGE_MODULES, "usage-management", opts),
    businessApiAvailability(client),
    latestApiVersion(client),
    usageModelTypeOptions(client),
  ]);
  return { success: true, apiVersion: client.apiVersion, businessApiVersion, modules, businessApis, usageModelTypes, instanceUrl: client.instanceUrl };
}

/** Supported Product2.UsageModelType values (Anchor only) with the org's own labels (falls back to the registry list when describe has none). */
export async function usageModelTypeOptions(client: SalesforceClient): Promise<{ value: string; label: string }[]> {
  try {
    const f = (await billingDescribe(client, "Product2")).fields.find(x => x.name === "UsageModelType");
    const values = (f?.picklistValues ?? []).filter(p => p.active && isSupportedUsageModel(p.value)).map(p => ({ value: p.value, label: p.label || p.value }));
    if (values.length) return values;
  } catch { /* fall through */ }
  return USAGE_MODEL_TYPES.map(t => ({ value: t.value, label: t.label }));
}

export type { ConsumptionProblem } from "@/lib/usage/types";
import type { ConsumptionProblem } from "@/lib/usage/types";

/**
 * Consumption processing problems Salesforce recorded: journals in Error / ProcessingError, ratable summaries that failed rating,
 * liable summaries that failed invoicing. READ-ONLY, describe-guarded, newest first.
 */
export async function consumptionProblems(client: SalesforceClient): Promise<ConsumptionProblem[]> {
  const out: ConsumptionProblem[] = [];
  const specs: { sobject: string; where: string; error: string[] }[] = [
    { sobject: "TransactionJournal", where: "UsageType = 'UsageManagement' AND Status IN ('Error','ProcessingError')", error: [] },
    { sobject: "UsageRatableSummary", where: "(Status = 'RatingFailed' OR ErrorCode != null)", error: ["ErrorDescription", "ErrorCode"] },
    { sobject: "UsageBillingPeriodItem", where: "(Status = 'InvoicingFailed' OR ErrorCode != null)", error: ["ErrorDescription", "ErrorCode"] },
  ];
  await Promise.all(specs.map(async sp => {
    if (!(await hasObject(client, sp.sobject))) return;
    const q = await selectFor(client, sp.sobject, ["Name", "Status", "LastModifiedDate", ...sp.error], { AccountId: ["Name"] });
    try {
      const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM ${sp.sobject} WHERE ${sp.where} ORDER BY LastModifiedDate DESC LIMIT 25`)).records;
      for (const r of rows) out.push({ sobject: sp.sobject, id: s(r, "Id")!, name: s(r, "Name"), status: s(r, "Status"), error: sp.error.map(f => s(r, f)).find(Boolean) ?? null, account: q.rel("AccountId") ? ((r[q.rel("AccountId")!] as Record<string, unknown> | null)?.Name as string | null) ?? null : null, at: s(r, "LastModifiedDate") });
    } catch { /* a status value this org doesn't have — no problems of that kind to show */ }
  }));
  return out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
}

/** Entitlement drawdown for one account: its buckets (balance, consumed, rollovers) per usage resource. READ-ONLY. */
export async function accountEntitlements(client: SalesforceClient, accountId: string) {
  if (!(await hasObject(client, "UsageEntitlementBucket")) || !(await hasObject(client, "UsageEntitlementAccount"))) return { available: false as const, buckets: [] };
  const accounts = (await client.query<Record<string, unknown>>(`SELECT Id FROM UsageEntitlementAccount WHERE AccountId = ${idList([accountId])} LIMIT 50`)).records.map(r => s(r, "Id")!);
  if (!accounts.length) return { available: true as const, buckets: [] };
  const q = await selectFor(client, "UsageEntitlementBucket", ["Name", "BucketBalance", "ConsumedEntitlement", "ProvisionalBucketBalance", "CompletedRollovers", "EffectiveStartDateTime", "EffectiveEndDateTime", "ParentId"], { UsageResourceId: ["Name"], BucketBalanceUomId: ["Name"] });
  const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM UsageEntitlementBucket WHERE ParentId IN (${idList(accounts)}) ORDER BY EffectiveStartDateTime DESC LIMIT 200`)).records;
  const relName = (r: Record<string, unknown>, f: string) => { const rel = q.rel(f); return rel ? ((r[rel] as Record<string, unknown> | null)?.Name as string | null) ?? null : null; };
  return {
    available: true as const,
    buckets: rows.map(r => ({ id: s(r, "Id")!, name: s(r, "Name"), resource: relName(r, "UsageResourceId"), unit: relName(r, "BucketBalanceUomId"), balance: n(r, "BucketBalance"), consumed: n(r, "ConsumedEntitlement"), provisional: n(r, "ProvisionalBucketBalance"), rollovers: n(r, "CompletedRollovers"), start: s(r, "EffectiveStartDateTime"), end: s(r, "EffectiveEndDateTime") })),
  };
}
