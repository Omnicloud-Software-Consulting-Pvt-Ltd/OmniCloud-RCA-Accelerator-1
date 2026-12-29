import { USAGE_MODULES } from "./modules";
import type { UsageSetupStep } from "./types";
import type { UsageValidationIssue } from "./businessApi";

/** Configure Usage Product — the guided steps, in dependency order (Salesforce needs each step's records before the next). */
export const SETUP_STEPS: { id: UsageSetupStep | "validate" | "activate"; label: string; hint: string }[] = [
  { id: "product", label: "Product", hint: "Select an existing product or create one." },
  { id: "model", label: "Usage Model Type", hint: "Anchor — the only usage model type this app supports." },
  { id: "selling-models", label: "Selling Models", hint: "How the product is sold (one time, term, evergreen) and its price." },
  { id: "units", label: "Units of Measure", hint: "Units and unit classes the resources are measured in — create these first." },
  { id: "resources", label: "Usage Resources", hint: "What is consumed — create resources that don't exist yet (measured in a unit from the previous step)." },
  { id: "associations", label: "Product Usage Resources", hint: "Associate usage resources with the product." },
  { id: "grants", label: "Usage Grants", hint: "Included usage per resource." },
  { id: "policies", label: "Policies", hint: "Aggregation, overage, rating frequency, refresh, rollover, grant binding." },
  { id: "rates", label: "Rates", hint: "Rate cards and rate card entries for the usage." },
  { id: "review", label: "Review", hint: "The whole configuration as Salesforce has it." },
  { id: "validate", label: "Validate", hint: "Salesforce Usage Product Validation API." },
  { id: "activate", label: "Activate", hint: "Salesforce Usage Product Activation API." },
];

/** The guided step whose records a Salesforce object belongs to. */
const STEP_BY_SOBJECT: Record<string, UsageSetupStep> = {
  Product2: "product",
  ProductSellingModelOption: "selling-models",
  PricebookEntry: "selling-models",
  UsageResource: "resources",
  UnitOfMeasure: "units",
  UnitOfMeasureClass: "units",
  ProductUsageResource: "associations",
  ProductUsageGrant: "grants",
  UsageGrantRenewalPolicy: "policies",
  UsageGrantRolloverPolicy: "policies",
  ProductUsageResourcePolicy: "policies",
  UsageResourcePolicy: "policies",
  UsageResourceBillingPolicy: "policies",
  UsageOveragePolicy: "policies",
  RatingFrequencyPolicy: "policies",
  UsagePrdGrantBindingPolicy: "policies",
  RateCard: "rates",
  RateCardEntry: "rates",
  RateAdjustmentByTier: "rates",
  RateAdjustmentByAttribute: "rates",
  PriceBookRateCard: "rates",
};

export const stepForSobject = (sobject: string | null | undefined): UsageSetupStep | null => (sobject ? STEP_BY_SOBJECT[sobject] ?? null : null);

/** The Usage Management module that manages a Salesforce object (for "open this record" links from validation results). */
export function usageModuleForSobject(sobject: string | null | undefined): string | null {
  if (!sobject) return null;
  return USAGE_MODULES.find(m => m.candidates[0] === sobject)?.key ?? null;
}

/** Validation issues grouped by the guided step that fixes them (issues naming no object go under "review"). */
export function issuesByStep(issues: UsageValidationIssue[]): Map<UsageSetupStep, UsageValidationIssue[]> {
  const out = new Map<UsageSetupStep, UsageValidationIssue[]>();
  for (const i of issues) {
    const sobject = i.records.find(r => r.sobject)?.sobject ?? i.objects[0] ?? null;
    const step = stepForSobject(sobject) ?? "review";
    out.set(step, [...(out.get(step) ?? []), i]);
  }
  return out;
}
