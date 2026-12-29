import type { SalesforceClient } from "@/lib/salesforce/client";
import type { BillingFieldMeta } from "@/lib/billing/types";

/**
 * The connected user's Salesforce time zone (OpenID userinfo "zoneinfo", else the org default). Date-only values for date/time fields
 * are stored as midnight in this zone — what the form's date-time picker does — not midnight UTC.
 */
export async function salesforceTimeZone(client: SalesforceClient): Promise<string | null> {
  try { const u = (await client.getUserInfo()) as unknown as { zoneinfo?: string }; if (u?.zoneinfo) return u.zoneinfo; } catch { /* fall back */ }
  try { const r = await client.query<{ TimeZoneSidKey?: string }>("SELECT TimeZoneSidKey FROM Organization LIMIT 1"); return r.records[0]?.TimeZoneSidKey ?? null; } catch { return null; }
}

/** A plain date ("2026-12-14", or UTC midnight) sent for a date/time field — it needs the user's time zone to mean "start of that day". */
export function isPlainDateForDateTime(field: BillingFieldMeta, raw: unknown): boolean {
  return field.type === "datetime" && typeof raw === "string" && /^\d{4}-\d{2}-\d{2}(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/.test(raw.trim());
}

/** Resolves the time zone once, and only if a plain date for a date/time field actually needs it. */
export function lazyTimeZone(client: SalesforceClient): () => Promise<string | null> {
  let p: Promise<string | null> | null = null;
  return () => (p ??= salesforceTimeZone(client));
}
