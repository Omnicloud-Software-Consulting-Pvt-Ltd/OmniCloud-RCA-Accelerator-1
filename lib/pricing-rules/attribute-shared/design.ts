/**
 * The ONE reusable Salesforce pricing procedure for attribute pricing. It is the Combination module's procedure design with
 * the per-product filter ("<Product> Lines Only", Product = '<Id>') replaced by a filter every line passes except lines
 * priced from their last transaction (the same condition Salesforce's own default procedure uses). No product Id, no
 * product name: the Attribute Based Adjustment step looks up each line's own product + attribute values in the attribute
 * adjustment records, so it prices every product that has records and leaves the others at list price.
 * Pure (no Salesforce calls), so it is unit-tested.
 */
import { designProcedure, type ProcedureDesign, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";

export const SHARED_API_NAME = "Reusable_Attribute_Based_Pricing_Procedure";
export const SHARED_LABEL = "Reusable Attribute Based Pricing Procedure";

const ALL = { id: "", name: "All Products" };

export function designSharedProcedure(reference: ReferenceElements, attributeScheduleId: string | null): ProcedureDesign {
  const base = designProcedure({
    scenario: {
      procedureName: SHARED_LABEL,
      product: ALL,
      // Every selling model, so one procedure totals one-time, term and evergreen lines of any product.
      sellingModelTypes: ["OneTime", "TermDefined", "Evergreen"],
      text: "",
      ruleLabels: ["each product's published attribute adjustments"],
      hasAttributeRules: true,
    },
    features: ["attribute"],
    reference,
    attributeScheduleId,
  });
  const steps = base.steps.map(s => {
    if (s.kind === "filter" && s.criteria?.some(c => c.field === "Product")) {
      return {
        ...s, label: "All Products",
        description: "Every line, except lines priced from their last transaction.",
        why: "One procedure for every product: the attribute step finds each line's own product's adjustments.",
        criteria: [{ field: "ItemPricingSource", operator: "NotEquals" as const, value: "'LastTransaction'" }],
      };
    }
    if (s.kind === "container" && s.name.startsWith("AllProducts")) return { ...s, label: "Attribute Pricing (All Products)", description: "Attribute combination pricing for every product.", why: "Groups the attribute step with its filter." };
    if (s.actionType === "AttributeDiscount") return { ...s, description: "Applies the published attribute adjustment for the line's product and attribute values." };
    return s;
  });
  const leftover = steps.filter(s => s.criteria?.some(c => c.field === "Product"));
  return { ...base, steps, errors: leftover.length ? [...base.errors, "A product filter was left in the reusable procedure."] : base.errors };
}
