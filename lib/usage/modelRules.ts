/**
 * Usage model rules. The app supports ONE usage model type: Anchor (subscription + included grant + rated overage). Any other
 * Product2.UsageModelType is refused before anything is sent, wherever a usage product, grant binding or rate card is created or edited.
 *
 *   Anchor        – grants are type Grant; the product usage resource policy carries overage / rating frequency / aggregation.
 *   Grant binding – Anchor products only; binding type Target needs a Grant Binding Target Type.
 *   Tier cards    – a Tier rate card's entries have no flat Rate (the price is a tier adjustment).
 */

import { SUPPORTED_USAGE_MODELS, USAGE_MODEL_TYPES, isSupportedUsageModel } from "./modules";

export const modelLabel = (m: string | null | undefined) => (m ? USAGE_MODEL_TYPES.find(t => t.value === m)?.label ?? m : "no usage model");

const ONLY = SUPPORTED_USAGE_MODELS.join(" / ");

export interface ModelRuleIssue { field: string | null; message: string }

export interface ModelRuleResource {
  name: string | null;
  category: string | null;
  grants: { label: string | null; type: string | null }[];
  policies: { overage: boolean; ratingFrequency: boolean; aggregation: boolean; commitment: boolean }[];
}

/** Usage model rules for a product's usage resources, grants and product usage resource policies. */
export function usageModelIssues(model: string | null | undefined, resources: ModelRuleResource[]): ModelRuleIssue[] {
  const out: ModelRuleIssue[] = [];
  if (!model) return out;
  if (!isSupportedUsageModel(model)) {
    out.push({ field: "UsageModelType", message: `Usage Model Type "${modelLabel(model)}" isn't supported in this app — only ${ONLY} usage products can be configured.` });
    return out;
  }
  for (const r of resources) {
    const name = r.name ?? "the usage resource";
    for (const g of r.grants) if (g.type && g.type !== "Grant")
      out.push({ field: null, message: `The grant "${g.label ?? "grant"}" on ${name} is type ${g.type} — ${ONLY} products use type Grant (included usage).` });
    if (r.policies.some(p => p.commitment))
      out.push({ field: null, message: `The Product Usage Resource Policy on ${name} has a Usage Commitment Policy — ${ONLY} products don't use one. Clear it.` });
  }
  return out;
}

/** Grant binding policies: Anchor products only; Target needs a target type. */
export function grantBindingIssues(model: string | null | undefined, bindingType: string | null, targetType: string | null): ModelRuleIssue[] {
  const out: ModelRuleIssue[] = [];
  if (model !== undefined && !isSupportedUsageModel(model))
    out.push({ field: "Product2Id", message: `Grant binding policies are only for ${ONLY} products — this product is ${modelLabel(model)}.` });
  if (bindingType === "Target" && !targetType)
    out.push({ field: "GrantBindingTargetType", message: `Binding type Target needs a Grant Binding Target Type (Product, Account, Contract or Custom).` });
  return out;
}

/** Rate card type vs the products whose rates it holds. */
export function rateCardModelIssues(cardType: string | null, entries: { productModel: string | null; productName: string | null; hasRate: boolean }[]): ModelRuleIssue[] {
  const out: ModelRuleIssue[] = [];
  for (const e of entries) {
    if (e.productModel && !isSupportedUsageModel(e.productModel))
      out.push({ field: "ProductId", message: `${e.productName ?? "This product"} is a ${modelLabel(e.productModel)} product — only ${ONLY} usage products can be rated in this app.` });
    if (cardType === "Tier" && e.hasRate)
      out.push({ field: "Rate", message: `A Tier rate card's entries have no flat Rate — clear Rate and add a tier adjustment (e.g. Override, lower bound 0) with the price.` });
  }
  return out;
}
