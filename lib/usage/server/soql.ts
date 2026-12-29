import type { SalesforceClient } from "@/lib/salesforce/client";
import { billingDescribe, billingDescribeGlobal } from "@/lib/billing/server/discovery";

/**
 * Describe-driven SELECT building for the Usage Management reads: only fields the connected org really has (at this client's API
 * version) are queried, so an org with a trimmed schema gets fewer columns instead of an INVALID_FIELD error.
 */
export async function hasObject(client: SalesforceClient, sobject: string): Promise<boolean> {
  return (await billingDescribeGlobal(client)).some(g => g.name === sobject && g.queryable);
}

/** `plain` = fields on the object; `refs` = reference field → fields to read on the referenced record (via its relationship name). */
export async function selectFor(client: SalesforceClient, sobject: string, plain: string[], refs: Record<string, string[]> = {}): Promise<{ select: string; has: (f: string) => boolean; rel: (refField: string) => string | null }> {
  const d = await billingDescribe(client, sobject);
  const byName = new Map(d.fields.map(f => [f.name, f]));
  const parts = new Set<string>(["Id"]);
  for (const f of plain) if (byName.has(f)) parts.add(f);
  const relOf = new Map<string, string>();
  for (const [refField, sub] of Object.entries(refs)) {
    const f = byName.get(refField);
    if (!f || f.type !== "reference") continue;
    parts.add(refField);
    if (!f.relationshipName) continue;
    relOf.set(refField, f.relationshipName);
    const target = f.referenceTo?.length === 1 ? f.referenceTo[0] : null;
    let targetFields: Set<string> | null = null;
    if (target) { try { targetFields = new Set((await billingDescribe(client, target)).fields.map(x => x.name)); } catch { targetFields = null; } }
    for (const s of sub) if (s === "Name" || targetFields?.has(s)) parts.add(`${f.relationshipName}.${s}`);
  }
  return { select: [...parts].join(", "), has: f => byName.has(f), rel: f => relOf.get(f) ?? null };
}

export const idList = (ids: string[]) => ids.map(id => `'${id.replace(/[^a-zA-Z0-9]/g, "")}'`).join(",");

type Row = Record<string, unknown>;
export const val = <T = unknown>(r: Row, f: string): T | null => (r[f] ?? null) as T | null;
export const s = (r: Row, f: string): string | null => { const v = r[f]; return typeof v === "string" && v ? v : null; };
export const n = (r: Row, f: string): number | null => { const v = r[f]; return typeof v === "number" ? v : null; };
export const b = (r: Row, f: string): boolean | null => { const v = r[f]; return typeof v === "boolean" ? v : null; };
/** A lookup as { id, name } from the Id field and its relationship's Name. */
export function ref(r: Row, idField: string, relName: string | null, nameField = "Name"): { id: string; name: string | null } | null {
  const id = s(r, idField);
  if (!id) return null;
  const rel = relName ? (r[relName] as Row | null) : null;
  return { id, name: rel ? s(rel, nameField) : null };
}
export const relField = (r: Row, relName: string | null, f: string): unknown => (relName ? ((r[relName] as Row | null)?.[f] ?? null) : null);
