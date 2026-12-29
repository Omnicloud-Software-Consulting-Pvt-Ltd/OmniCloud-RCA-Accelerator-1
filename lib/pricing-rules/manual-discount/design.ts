/**
 * Reusable Manual Discount Pricing Procedure: ONE Salesforce pricing procedure (its own expression set) that applies the
 * discount a sales rep types on a quote/order line (Discount % and/or Discount Amount) for EVERY product. No product Id,
 * no product name, so it is reused by every product and price book.
 *
 * Built from the same element design the attribute cards use (list price → manual discount → line totals), with the
 * manual discount steps grouped under the same filter Salesforce's own default procedure uses for them: every line
 * except lines priced from their last transaction. The org's default procedure is read for element settings only.
 * Pure (no Salesforce calls), so it is unit-tested.
 */
import { designProcedure, type DesignStep, type ProcedureDesign, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";

export const MANUAL_API_NAME = "Reusable_Manual_Discount_Pricing_Procedure";
export const MANUAL_LABEL = "Reusable Manual Discount Pricing Procedure";

export interface ManualDiscountOptions {
  /** Apply the Discount (%) typed on the line. */
  percent: boolean;
  /** Apply the Discount Amount typed on the line. */
  amount: boolean;
  /** Only these products (empty or missing = every product). */
  products?: { id: string; name: string }[];
  /** Also discount lines priced from their last transaction (amendments/renewals). */
  includeLastTransaction?: boolean;
}

export const DEFAULT_OPTIONS: ManualDiscountOptions = { percent: true, amount: true };

export function readOptions(body: Record<string, unknown> | null | undefined): ManualDiscountOptions {
  const o = (body?.options ?? {}) as Record<string, unknown>;
  return {
    percent: typeof o.percent === "boolean" ? o.percent : DEFAULT_OPTIONS.percent,
    amount: typeof o.amount === "boolean" ? o.amount : DEFAULT_OPTIONS.amount,
  };
}

const GROUP = "ManualLineDiscount";
const NOT_LAST = { field: "ItemPricingSource", operator: "NotEquals" as const, value: "'LastTransaction'" };

/** Which lines get the typed discount: every product or the chosen ones, with or without last-transaction lines. */
function manualFilter(products: { id: string; name: string }[], lastToo: boolean): DesignStep | null {
  const base = { kind: "filter" as const, name: `${GROUP}Filter`, parent: GROUP };
  if (!products.length) {
    // Every line of every product: no group or filter needed, the steps run at the top level.
    return lastToo
      ? null
      : { ...base, label: "All Products", description: "Every line, except lines priced from their last transaction.", why: "One procedure for every product (same filter as Salesforce's default procedure).", criteria: [NOT_LAST] };
  }
  const names = products.map(p => p.name).join(", ");
  const productCriteria = products.map(p => ({ field: "Product", operator: "Equals" as const, value: `'${p.id}'` }));
  const ors = products.map((_, i) => i + 1).join(" OR ");
  return {
    ...base,
    label: (products.length === 1 ? `${products[0].name} Lines` : `${products.length} Products`).slice(0, 80),
    description: `Only ${names} lines${lastToo ? "" : ", except lines priced from their last transaction"}.`.slice(0, 255),
    why: "The typed discount is limited to these products.",
    criteria: lastToo ? productCriteria : [...productCriteria, NOT_LAST],
    conditionLogic: lastToo ? (products.length === 1 ? "1" : ors) : products.length === 1 ? "1 AND 2" : `(${ors}) AND ${products.length + 1}`,
  };
}

export function designManualDiscountProcedure(reference: ReferenceElements, options: ManualDiscountOptions, label: string = MANUAL_LABEL): ProcedureDesign {
  const products = options.products ?? [];
  const lastToo = options.includeLastTransaction === true;
  const scope = products.length ? products.map(p => p.name).join(", ") : "every product";
  const base = designProcedure({
    scenario: {
      procedureName: label,
      product: { id: "", name: "All Products" },
      // Every selling model, so one procedure totals one-time, term and evergreen lines of any product.
      sellingModelTypes: ["OneTime", "TermDefined", "Evergreen"],
      text: "manual line discount",
      ruleLabels: ["the discount entered on each line"],
      hasAttributeRules: false,
    },
    features: ["manual-discount"],
    reference,
    attributeScheduleId: null,
  });

  const errors = [...base.errors];
  if (!options.percent && !options.amount) errors.push("Choose at least one discount: percent or amount.");

  const keep = (s: DesignStep) =>
    !(s.name === "LineDiscountPercent" && !options.percent) && !(s.name === "LineDiscountAmount" && !options.amount);
  const steps: DesignStep[] = [];
  const filter = manualFilter(products, lastToo);
  let grouped = false;
  for (const s of base.steps.filter(keep)) {
    if (s.actionType === "ManualDiscount") {
      if (!grouped && filter) {
        steps.push({ kind: "container", name: GROUP, label: products.length ? "Manual Line Discount (Chosen Products)" : "Manual Line Discount (All Products)", description: `The discount typed on each quote or order line, for ${scope}.`.slice(0, 255), why: "Groups the manual discount steps with their filter." });
        steps.push(filter);
        grouped = true;
      }
      const pct = s.name === "LineDiscountPercent";
      steps.push({
        ...s, ...(filter ? { parent: GROUP } : {}),
        description: pct ? "Applies the Discount (%) entered on the line." : "Applies the Discount Amount entered on the line.",
        why: pct ? "The sales rep's percent discount reduces the running net unit price." : "The sales rep's amount discount reduces the running net unit price.",
      });
      continue;
    }
    if (s.name === "LookUpListPrice") { steps.push({ ...s, description: "Reads each line's list price from the price book." }); continue; }
    steps.push(s);
  }
  if (!products.length && steps.some(s => s.criteria?.some(c => c.field === "Product"))) errors.push("A product filter was left in the reusable procedure.");
  const notes = [
    products.length
      ? `Only lines of ${scope} get the typed discount. Other products are still priced (list price and totals), without the discount.`
      : "No product filter: every product on a quote or order line is priced by it, and only the discount typed on the line changes the price.",
    lastToo
      ? "Lines priced from their last transaction (amendments and renewals) also get the typed discount."
      : "Lines priced from their last transaction (amendments and renewals) keep their earlier price and don't get the discount again, like Salesforce's default procedure.",
    options.percent && options.amount ? "When a line has both a percent and an amount, the percent is applied first, then the amount." : options.percent ? "Only the Discount (%) field is applied. A Discount Amount typed on a line is ignored." : "Only the Discount Amount field is applied. A Discount (%) typed on a line is ignored.",
  ];
  return { steps, constants: base.constants, errors, notes };
}
