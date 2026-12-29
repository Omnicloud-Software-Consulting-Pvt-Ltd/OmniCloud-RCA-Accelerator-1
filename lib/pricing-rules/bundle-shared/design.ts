/**
 * The ONE reusable Salesforce pricing procedure for bundle pricing. Same element design the other cards use (list price →
 * Bundle Discount → line totals → quote totals), with the Bundle Discount step under a filter every line passes except lines
 * priced from their last transaction. No product Id, no bundle name: the Bundle Discount step reads the org's bundle schedule
 * (the same one the org's default procedure's "Bundle Based Adjustment Entries" step reads) and finds each component line's
 * adjustment by its own product, parent bundle, root bundle and selling models — so it prices every bundle that has
 * adjustments and leaves other lines at list price. Pure (no Salesforce calls), so it is unit-tested.
 */
import { designProcedure, type DesignStep, type Param, type ProcedureDesign, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";

export const BUNDLE_SHARED_API_NAME = "Reusable_Bundle_Based_Pricing_Procedure";
export const BUNDLE_SHARED_LABEL = "Reusable Bundle Based Pricing Procedure";
const SCHEDULE_CONSTANT = "AllProductsBundleScheduleId";

const tag = (s: string, t: string) => (s.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;
const paramsOf = (step: string): Param[] => [...step.matchAll(/<parameters>([\s\S]*?)<\/parameters>/g)].map(m => ({
  name: tag(m[1], "name") ?? "", value: tag(m[1], "value") ?? "", type: tag(m[1], "type") ?? "Parameter", input: tag(m[1], "input") === "true", output: tag(m[1], "output") === "true",
}));

/** The schedule-driven (non-contract) Bundle Discount element of the reference procedure: its parameter interface. */
export function bundleElementOf(referenceXml: string): Param[] | null {
  const steps = [...referenceXml.matchAll(/<steps>[\s\S]*?<\/steps>/g)].map(m => m[0]);
  const action = (s: string) => tag(s.replace(/<customElement>[\s\S]*?<\/customElement>/g, ""), "actionType") ?? tag(s, "actionType");
  const step = steps.find(s => action(s) === "BundleDiscount" && /Constant$/.test(paramsOf(s).find(p => p.name === "PriceAdjustmentScheduleId")?.value ?? ""));
  return step ? paramsOf(step) : null;
}

/** The org's bundle schedule Id, from the reference (default) procedure's BundlePASIdConstant. */
export const bundleScheduleIdOf = (reference: ReferenceElements): string | null => reference.constants.BundlePASIdConstant?.value || null;

/** The bundle lookup table the reference's Bundle Discount step reads (refreshed after adjustments are added). */
export function bundleLookupOf(params: Param[] | null): { id: string | null; apiName: string | null; name: string | null } {
  const v = (n: string) => params?.find(x => x.name === n)?.value || null;
  return { id: v("LookUpId"), apiName: v("LookUpApiName"), name: v("LookUpName") };
}

export function designBundleSharedProcedure(reference: ReferenceElements, referenceXml: string): ProcedureDesign {
  const base = designProcedure({
    scenario: {
      procedureName: BUNDLE_SHARED_LABEL,
      product: { id: "", name: "All Products" },
      sellingModelTypes: ["OneTime", "TermDefined", "Evergreen"],
      text: "",
      ruleLabels: ["each bundle's component adjustments"],
      hasAttributeRules: false,
    },
    features: [],
    reference,
    attributeScheduleId: null,
  });
  const errors = [...base.errors];
  const iface = bundleElementOf(referenceXml);
  const scheduleId = bundleScheduleIdOf(reference);
  if (!iface) errors.push("The org's default pricing procedure has no schedule-based Bundle Discount step to read its settings from.");
  if (!scheduleId) errors.push("The org's default pricing procedure has no bundle schedule (BundlePASIdConstant), so the adjustments have nowhere to live.");
  const constants = [...base.constants];
  if (scheduleId) constants.push({ name: SCHEDULE_CONSTANT, dataType: "Text", value: scheduleId, description: "The org's bundle adjustment schedule (the one its default procedure reads)." });
  const params = (iface ?? []).map(p =>
    p.name === "PriceAdjustmentScheduleId" ? { ...p, value: SCHEDULE_CONSTANT }
      : p.name === "InputUnitPrice" ? { ...p, value: "NetUnitPrice" }
      : p.name === "HideWaterfall" ? { ...p, value: "false" }
      : p.name === "IsContractEnabled" ? { ...p, value: "false" }
      : p);
  const group = "AllProductsBundleDiscount";
  const bundleSteps: DesignStep[] = [
    { kind: "container", name: group, label: "Bundle Discount (All Bundles)", description: "Component adjustments for every bundle.", why: "Groups the bundle step with its filter." },
    { kind: "filter", name: `${group}Filter`, label: "All Products", parent: group, description: "Every line, except lines priced from their last transaction.", why: "One procedure for every bundle: the bundle step finds each component line's own adjustment.", criteria: [{ field: "ItemPricingSource", operator: "NotEquals", value: "'LastTransaction'" }] },
    { kind: "element", name: "BundleDiscountStep", label: "Bundle Discount", parent: group, actionType: "BundleDiscount", description: "Applies the adjustment for the line's product inside its parent and root bundle (and their selling models).", why: "The prompt sets component prices inside bundles.", params },
  ];
  const at = base.steps.findIndex(s => s.name === "ListLineAmount") + 1;
  const steps = [...base.steps.slice(0, at), ...bundleSteps, ...base.steps.slice(at)].map(s => (s.name === "LookUpListPrice" ? { ...s, description: "Reads each line's list price from the price book." } : s));
  const notes = [
    "No product filter: every quote line is priced by it. A component sold inside a bundle that has adjustments gets the adjusted price; everything else stays at list price.",
    "The adjustment applies only inside that bundle: the same product sold on its own keeps its list price.",
  ];
  return { steps, constants, errors, notes };
}
