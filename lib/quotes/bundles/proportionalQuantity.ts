/**
 * Bundle component quantities that follow the bundle's quantity.
 *
 * ProductRelatedComponent.QuantityScaleMethod = "Proportional" means the component's line quantity is
 * (component quantity per bundle) × (bundle line quantity). Salesforce re-checks this ratio whenever it refreshes
 * prices; when the lines were saved without it (bundle 100, component 1) the ratio is a fraction and Salesforce fails
 * with "Unable to adjust the item quantity evenly because the quantity multiplier includes a fraction."
 * "Constant" components keep their own quantity. Used by quote and order line creation (pure, unit-tested).
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";

export interface ComponentRule { quantity: number | null; scaleMethod: string | null; quantityEditable: boolean }

interface FlatLike { index: number; parentIndex: number | null; draft: { quantity: number; relatedComponentId: string | null; product: { name: string } } }

/**
 * Sets each Proportional component's quantity to (per-bundle quantity × its parent line's quantity), parents first,
 * so nested bundles scale too. Per-bundle quantity = the line's own quantity when the component's quantity is
 * editable (the user's choice per bundle), else the component's defined quantity. Returns what changed.
 */
export function applyProportionalQuantities(flat: FlatLike[], rules: Map<string, ComponentRule>): { product: string; from: number; to: number }[] {
  const changes: { product: string; from: number; to: number }[] = [];
  const byIndex = new Map(flat.map(f => [f.index, f]));
  for (const item of [...flat].sort((a, b) => a.index - b.index)) {
    if (item.parentIndex === null || !item.draft.relatedComponentId) continue;
    const rule = rules.get(item.draft.relatedComponentId.slice(0, 15));
    if (!rule || (rule.scaleMethod ?? "").toLowerCase() !== "proportional") continue;
    const parent = byIndex.get(item.parentIndex);
    if (!parent) continue;
    const perBundle = rule.quantityEditable ? item.draft.quantity : rule.quantity ?? item.draft.quantity;
    const target = perBundle * parent.draft.quantity;
    if (Number.isFinite(target) && target > 0 && target !== item.draft.quantity) {
      changes.push({ product: item.draft.product.name, from: item.draft.quantity, to: target });
      item.draft.quantity = target;
    }
  }
  return changes;
}

/** Reads the components' quantity rules (read only). Missing fields on an org → no rules → nothing changes. */
export async function readComponentRules(client: SalesforceClient, componentIds: string[]): Promise<Map<string, ComponentRule>> {
  const ids = [...new Set(componentIds.filter(Boolean))];
  const out = new Map<string, ComponentRule>();
  if (!ids.length) return out;
  const list = ids.map(id => `'${soqlEscape(id)}'`).join(",");
  const rows = await client.query<Record<string, unknown>>(`SELECT Id, Quantity, QuantityScaleMethod, IsQuantityEditable FROM ProductRelatedComponent WHERE Id IN (${list})`)
    .then(r => r.records).catch(() => [] as Record<string, unknown>[]);
  for (const r of rows) {
    out.set(String(r.Id).slice(0, 15), {
      quantity: typeof r.Quantity === "number" ? r.Quantity : null,
      scaleMethod: typeof r.QuantityScaleMethod === "string" ? r.QuantityScaleMethod : null,
      quantityEditable: r.IsQuantityEditable === true,
    });
  }
  return out;
}
