/**
 * The ONE reusable Salesforce pricing procedure for tier (slab) pricing. Same element design the other cards use
 * (list price → Tier Discount → line totals → quote totals), with the Tier Discount step's per-product filter replaced
 * by a filter every line passes except lines priced from their last transaction. No product Id, no product name: the
 * Tier Discount step reads the org's tier schedule (the same one the org's default procedure reads) and finds each
 * line's own product + selling model tiers there, so it prices every product that has tiers and leaves the others at
 * list price. Pure (no Salesforce calls), so it is unit-tested.
 */
import { designProcedure, type ProcedureDesign, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";

export const TIER_SHARED_API_NAME = "Reusable_Tier_Based_Pricing_Procedure";
export const TIER_SHARED_LABEL = "Reusable Tier Based Pricing Procedure";

/** The org's tier schedule Id, from the reference (default) procedure's TierPASIdConstant. */
export const tierScheduleIdOf = (reference: ReferenceElements): string | null => reference.constants.TierPASIdConstant?.value || null;

/** The tier lookup table the reference's Tier Discount step reads (refreshed after tiers are added). */
export function tierLookupOf(reference: ReferenceElements): { id: string | null; apiName: string | null; name: string | null } {
  const p = reference.interfaces.VolumeTierDiscount ?? [];
  const v = (n: string) => p.find(x => x.name === n)?.value || null;
  return { id: v("LookUpId"), apiName: v("LookUpApiName"), name: v("LookUpName") };
}

export function designTierSharedProcedure(reference: ReferenceElements): ProcedureDesign {
  const base = designProcedure({
    scenario: {
      procedureName: TIER_SHARED_LABEL,
      product: { id: "", name: "All Products" },
      // Every selling model, so one procedure totals one-time, term and evergreen lines of any product.
      sellingModelTypes: ["OneTime", "TermDefined", "Evergreen"],
      text: "tier pricing",
      ruleLabels: ["each product's quantity tiers"],
      hasAttributeRules: false,
    },
    features: ["tier"],
    reference,
    attributeScheduleId: null,
  });
  const errors = [...base.errors];
  if (!tierScheduleIdOf(reference)) errors.push("The org's default pricing procedure has no tier schedule (TierPASIdConstant), so the tiers have nowhere to live.");
  const steps = base.steps.map(s => {
    if (s.kind === "filter" && s.criteria?.some(c => c.field === "Product")) {
      return {
        ...s, label: "All Products",
        description: "Every line, except lines priced from their last transaction.",
        why: "One procedure for every product: the Tier Discount step finds each line's own product's tiers.",
        criteria: [{ field: "ItemPricingSource", operator: "NotEquals" as const, value: "'LastTransaction'" }],
      };
    }
    if (s.kind === "container" && s.name.endsWith("TierDiscount")) return { ...s, name: "AllProductsTierDiscount", label: "Tier Discount (All Products)", description: "Quantity tier (slab) pricing for every product.", why: "Groups the tier step with its filter." };
    if (s.parent?.endsWith("TierDiscount")) return { ...s, parent: "AllProductsTierDiscount", ...(s.kind === "filter" ? { name: "AllProductsTierDiscountFilter" } : {}), ...(s.kind === "element" ? { description: "Prices each unit by the quantity tier it falls in (each line's own product and selling model)." } : {}) };
    if (s.name === "LookUpListPrice") return { ...s, description: "Reads each line's list price from the price book." };
    return s;
  });
  if (steps.some(s => s.criteria?.some(c => c.field === "Product"))) errors.push("A product filter was left in the reusable procedure.");
  const notes = [
    "No product filter: every product on a quote line is priced by it. Products with tiers get the tier price; others stay at list price.",
    "Each unit is priced by the tier it falls in (slab): with tiers 1–10, 11–20 and 21+, a quantity of 25 prices 10 units at the first tier, 10 at the second and 5 at the third.",
  ];
  return { steps, constants: base.constants, errors, notes };
}
