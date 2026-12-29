/**
 * The ONE reusable Salesforce pricing procedure for volume (range) pricing. Same element design the other cards use
 * (list price → Volume Discount → line totals → quote totals), with the Volume Discount step's per-product filter
 * replaced by a filter every line passes except lines priced from their last transaction. No product Id, no product name:
 * the Volume Discount step reads the org's volume schedule (the same one the org's default procedure's "Volume Discount
 * Entries" step reads) and finds the band for each line's own product, selling model and quantity, so it prices every
 * product that has bands and leaves the others at list price. Pure (no Salesforce calls), so it is unit-tested.
 */
import { designProcedure, type ProcedureDesign, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";

export const VOLUME_SHARED_API_NAME = "Reusable_Volume_Based_Pricing_Procedure";
export const VOLUME_SHARED_LABEL = "Reusable Volume Based Pricing Procedure";

/** The org's volume schedule Id, from the reference (default) procedure's VolumePASIdConstant. */
export const volumeScheduleIdOf = (reference: ReferenceElements): string | null => reference.constants.VolumePASIdConstant?.value || null;

/** The volume lookup table the reference's Volume Discount step reads (refreshed after bands are added). */
export function volumeLookupOf(reference: ReferenceElements): { id: string | null; apiName: string | null; name: string | null } {
  const p = reference.interfaces.VolumeDiscount ?? [];
  const v = (n: string) => p.find(x => x.name === n)?.value || null;
  return { id: v("LookUpId"), apiName: v("LookUpApiName"), name: v("LookUpName") };
}

export function designVolumeSharedProcedure(reference: ReferenceElements): ProcedureDesign {
  const base = designProcedure({
    scenario: {
      procedureName: VOLUME_SHARED_LABEL,
      product: { id: "", name: "All Products" },
      // Every selling model, so one procedure totals one-time, term and evergreen lines of any product.
      sellingModelTypes: ["OneTime", "TermDefined", "Evergreen"],
      text: "volume pricing",
      ruleLabels: ["each product's volume bands"],
      hasAttributeRules: false,
    },
    features: ["volume"],
    reference,
    attributeScheduleId: null,
  });
  const errors = [...base.errors];
  if (!volumeScheduleIdOf(reference)) errors.push("The org's default pricing procedure has no volume schedule (VolumePASIdConstant), so the bands have nowhere to live.");
  const steps = base.steps.map(s => {
    if (s.kind === "filter" && s.criteria?.some(c => c.field === "Product")) {
      return {
        ...s, label: "All Products",
        description: "Every line, except lines priced from their last transaction.",
        why: "One procedure for every product: the Volume Discount step finds each line's own product's bands.",
        criteria: [{ field: "ItemPricingSource", operator: "NotEquals" as const, value: "'LastTransaction'" }],
      };
    }
    if (s.kind === "container" && s.name.endsWith("VolumeDiscount")) return { ...s, label: "Volume Discount (All Products)", description: "Volume (range) pricing for every product.", why: "Groups the volume step with its filter." };
    if (s.kind === "element" && s.actionType === "VolumeDiscount") return { ...s, description: "Prices every unit at the rate of the band the line's quantity falls in (each line's own product and selling model)." };
    if (s.name === "LookUpListPrice") return { ...s, description: "Reads each line's list price from the price book." };
    return s;
  });
  if (steps.some(s => s.criteria?.some(c => c.field === "Product"))) errors.push("A product filter was left in the reusable procedure.");
  const notes = [
    "No product filter: every product on a quote line is priced by it. Products with volume bands get the band price; others stay at list price.",
    "Every unit gets the rate of the band the line's total quantity falls in (range): with bands 1–10, 11–20 and 21+, a quantity of 15 prices all 15 units at the 11–20 rate.",
  ];
  return { steps, constants: base.constants, errors, notes };
}
