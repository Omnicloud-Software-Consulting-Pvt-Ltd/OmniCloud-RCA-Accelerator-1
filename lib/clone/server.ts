import type { SalesforceClient } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";
import { repriceQuote } from "@/lib/quotes/pricing/reprice";
import { repriceOrder } from "@/lib/orders/pricing/reprice";
import { cloneTree, ORDER_CLONE, QUOTE_CLONE, type CloneClient, type CloneOutcome, type FieldInfo } from "@/lib/clone/cloneTree";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The Salesforce session as the clone engine needs it (errors come back as values, not exceptions). */
export function cloneClientFor(client: SalesforceClient): CloneClient {
  return {
    describe: async o => {
      try { return { fields: (await describeObjectCached(client, o)).fields as unknown as FieldInfo[] }; } catch { return null; }
    },
    query: async soql => client.queryAll<Record<string, unknown>>(soql),
    create: async (o, r) => {
      try { const res = await client.createRecord(o, r); return res?.id ? { id: res.id } : { error: "no Id returned" }; }
      catch (e) { return { error: errText(e) }; }
    },
    createMany: async (o, rs) => {
      try {
        const res = await client.compositeCreate(o, rs, true);
        return res.map(r => (r.success && r.id ? { id: r.id } : { error: r.errors.map(x => x.message).join("; ") || "failed" }));
      } catch (e) { return rs.map(() => ({ error: errText(e) })); }
    },
    delete: async (o, id) => { await client.deleteRecord(o, id); },
  };
}

export type CloneResponse = CloneOutcome & { pricing?: { ok: boolean; message: string } };

/** Clone a quote (header, lines, attributes, bundles), then let Salesforce price the copy. */
export async function cloneQuote(client: SalesforceClient, quoteId: string): Promise<CloneResponse> {
  const out = await cloneTree(cloneClientFor(client), QUOTE_CLONE, quoteId);
  if (!out.ok || out.lines === 0) return out;
  const r = await repriceQuote(client, out.id).catch(e => ({ succeeded: false, message: errText(e) }));
  return { ...out, pricing: { ok: r.succeeded, message: r.succeeded ? "Salesforce repriced the copy." : `The copy was created, but Salesforce didn't reprice it: ${r.message ?? "unknown reason"}. Use "Price in Salesforce" on the copy.` } };
}

/** Clone an order (header, order products, attributes, bundles) as a new Draft order, then reprice it. */
export async function cloneOrder(client: SalesforceClient, orderId: string): Promise<CloneResponse> {
  const out = await cloneTree(cloneClientFor(client), ORDER_CLONE, orderId);
  if (!out.ok || out.lines === 0) return out;
  const r = await repriceOrder(client, out.id).catch(e => ({ succeeded: false, message: errText(e) }));
  return { ...out, pricing: { ok: r.succeeded, message: r.succeeded ? "Salesforce repriced the copy." : `The copy was created with the original prices; Salesforce repricing wasn't available: ${r.message ?? "unknown reason"}.` } };
}
