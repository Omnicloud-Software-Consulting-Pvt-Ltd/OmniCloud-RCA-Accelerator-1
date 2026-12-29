import type { SalesforceClient, DescribeResult } from "@/lib/salesforce/client";
import { soqlEscape } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";

/**
 * Revenue Cloud orgs link every Order Product to an Order Action (OrderItem.OrderActionId → OrderAction, Type "Add" for a new
 * sale). In some orgs that lookup is REQUIRED at insert — Salesforce rejects the OrderItem with
 * "Required fields are missing: [OrderActionId]". This resolves the order's "Add" Order Action (reusing an existing one, or
 * creating one) so it can be stamped on every line at creation time.
 */
export interface OrderActionResolution {
  /** OrderItem field that references OrderAction, or null when this org has none (nothing to do). */
  field: string | null;
  /** Whether Salesforce requires the field at insert (not nillable). */
  required: boolean;
  orderActionId: string | null;
  /** True when this call created the Order Action (so a failed order-item create should roll it back). */
  created: boolean;
  message: string;
}

/** The OrderItem field that references OrderAction (normally OrderActionId), if this org has a createable one. */
export function findOrderActionField(oiDescribe: DescribeResult): { name: string; required: boolean } | null {
  const f = oiDescribe.fields.find(x => x.type === "reference" && (x.referenceTo ?? []).includes("OrderAction") && x.createable !== false)
    ?? oiDescribe.fields.find(x => x.name === "OrderActionId" && x.createable !== false);
  return f ? { name: f.name, required: f.nillable === false } : null;
}

/** Start date for new Order Products: OrderItem.ServiceDate ← Order.EffectiveDate (when this org's OrderItem has a createable ServiceDate). */
export async function resolveLineServiceDate(client: SalesforceClient, orderId: string): Promise<{ field: string | null; date: string | null; message: string }> {
  const oiDescribe = await describeObjectCached(client, "OrderItem");
  const f = oiDescribe.fields.find(x => x.name === "ServiceDate" && x.createable !== false);
  if (!f) return { field: null, date: null, message: "This org's OrderItem has no writable ServiceDate — not set." };
  const order = await client.query<{ EffectiveDate: string | null }>(`SELECT EffectiveDate FROM Order WHERE Id = '${soqlEscape(orderId)}'`).then(r => r.records[0] ?? null);
  const date = order?.EffectiveDate ?? null;
  return date
    ? { field: f.name, date, message: `New order products start on the Order Start Date (${date}).` }
    : { field: f.name, date: null, message: "The Order has no Start Date — Service Date left blank (subscription products may be rejected)." };
}

export async function resolveOrderActionForNewItems(client: SalesforceClient, orderId: string): Promise<OrderActionResolution> {
  const oiDescribe = await describeObjectCached(client, "OrderItem");
  const field = findOrderActionField(oiDescribe);
  if (!field) return { field: null, required: false, orderActionId: null, created: false, message: "This org's OrderItem has no Order Action lookup — nothing to link." };

  const existing = await client.query<{ Id: string; Name?: string }>(
    `SELECT Id, Name FROM OrderAction WHERE OrderId = '${soqlEscape(orderId)}' AND Type = 'Add' ORDER BY CreatedDate LIMIT 1`,
  ).then(r => r.records[0] ?? null);
  if (existing) {
    return { field: field.name, required: field.required, orderActionId: existing.Id, created: false, message: `Linking order products to the existing Order Action ${existing.Name ?? existing.Id} (Add).` };
  }

  const oaDescribe = await describeObjectCached(client, "OrderAction");
  const typeField = oaDescribe.fields.find(x => x.name === "Type");
  if (typeField?.picklistValues && !typeField.picklistValues.some(p => p.active && p.value === "Add")) {
    throw new Error("This org's Order Action Type picklist has no active \"Add\" value, so an Order Action can't be created for the new order products. Ask your Salesforce admin to activate it.");
  }
  const res = await client.createRecord("OrderAction", { OrderId: orderId, Type: "Add" });
  const id = (res as { id?: string }).id ?? null;
  if (!id) throw new Error("Salesforce did not return an Id for the new Order Action.");
  return { field: field.name, required: field.required, orderActionId: id, created: true, message: `Created Order Action (Add) ${id} for this order.` };
}
