/**
 * Reusable Formula Based Pricing Procedure: ONE Salesforce pricing procedure (its own expression set) whose price comes
 * from formulas. Each formula rule sets the line's net unit price; a rule applies to every product or only to the
 * products it names. Rules run in order, so a later rule can build on "Net Unit Price" from an earlier one.
 * Built from the same element design as the other cards (list price → formulas → line totals). Pure, so it is unit-tested.
 */
import { designProcedure, type DesignStep, type Param, type ProcedureDesign, type ReferenceElements } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { parseFormula } from "./formula";

export const FORMULA_API_NAME = "Reusable_Formula_Based_Pricing_Procedure";
export const FORMULA_LABEL = "Reusable Formula Based Pricing Procedure";
/** Formulas switched ON (each becomes a formula group in the Salesforce procedure). Switched-off ones don't count. */
export const MAX_RULES = 20;
/** Formulas kept in the list in total, including switched-off ones. */
export const MAX_SAVED_RULES = 50;
export const MAX_PRODUCTS_PER_RULE = 25;

export interface FormulaRule {
  /** Stable identifier of the rule (kept across edits, renames and reordering); its procedure steps are named from it. */
  id: string;
  name: string;
  /** As the user wrote it (plain names). */
  formula: string;
  /** Empty = every product. */
  products: { id: string; name: string }[];
  /** false = kept in the list but not built into the procedure. Missing = enabled. */
  enabled?: boolean;
  /** Plain-language description of what the rule does (from the AI or the user). */
  description?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Rules that are built into the procedure, in calculation order. */
export const enabledRules = (rules: FormulaRule[]) => rules.filter(r => r.enabled !== false);

/** What makes two rules the same pricing logic: formula (normalised Salesforce form) + product set. */
export function ruleSignature(r: Pick<FormulaRule, "formula" | "products">): string {
  const f = parseFormula(r.formula);
  return `${f.ok ? f.tags : r.formula.replace(/\s+/g, " ").trim()}|${r.products.map(p => p.id.slice(0, 15)).sort().join(",")}`;
}

/** Groups of enabled rules (positions are 1-based) that repeat the same formula on the same products. */
export function duplicateRules(rules: FormulaRule[]): { ids: string[]; names: string[]; positions: number[] }[] {
  const by = new Map<string, { ids: string[]; names: string[]; positions: number[] }>();
  rules.forEach((r, i) => {
    if (r.enabled === false || !r.formula.trim()) return;
    const k = ruleSignature(r);
    const g = by.get(k) ?? { ids: [], names: [], positions: [] };
    g.ids.push(r.id); g.names.push(r.name); g.positions.push(i + 1);
    by.set(k, g);
  });
  return [...by.values()].filter(g => g.ids.length > 1);
}

/** Short, stable hash of a rule id (FNV-1a, base 36): the same id always gives the same step names. */
export function idHash(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36).padStart(7, "0").slice(-7);
}

/**
 * The procedure group name of a rule: a readable part from its name + a hash of its STABLE id. Editing, renaming or
 * reordering a rule keeps the hash, so its steps stay recognisably the same group in every procedure version.
 */
export function ruleGroupName(r: Pick<FormulaRule, "id" | "name">): string {
  const words = r.name.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").map(w => (w[0]?.toUpperCase() ?? "") + w.slice(1)).join("") || "Formula";
  return `${words.replace(/^[^A-Za-z]+/, "F").slice(0, 30)}_${idHash(r.id)}`;
}
/** Marker kept in each formula group's description so a group can be traced back to its rule. */
export const ruleMarker = (id: string) => `[rule ${idHash(id)}]`;

const SF_ID = /^01t[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
const lit = (name: string, value: string): Param => ({ name, value, type: "Literal", input: true, output: false });

/** Problems with the rules, in plain words (empty when they can be built). */
export function validateRules(rules: FormulaRule[]): string[] {
  const errors: string[] = [];
  if (!rules.length) errors.push("Add at least one formula.");
  else if (!enabledRules(rules).length) errors.push("Every formula is turned off; turn at least one on.");
  const ids = rules.map(r => r.id);
  if (new Set(ids).size !== ids.length) errors.push("Two formulas share the same identifier; reload the page and try again.");
  for (const d of duplicateRules(rules)) errors.push(`Formulas #${d.positions.join(", #")} (${d.names[0]}) are identical. Keep one: delete or turn off the others.`);
  if (enabledRules(rules).length > MAX_RULES) errors.push(`Up to ${MAX_RULES} formulas can be switched on (${enabledRules(rules).length} are). Switch off or delete ${enabledRules(rules).length - MAX_RULES}.`);
  if (rules.length > MAX_SAVED_RULES) errors.push(`Up to ${MAX_SAVED_RULES} formulas in the list; delete ${rules.length - MAX_SAVED_RULES} you no longer need.`);
  rules.forEach((r, i) => {
    const label = r.name.trim() || `Formula ${i + 1}`;
    if (!r.name.trim()) errors.push(`Formula ${i + 1} needs a name.`);
    const f = parseFormula(r.formula);
    if (!f.ok) errors.push(`${label}: ${f.error}`);
    if (r.products.length > MAX_PRODUCTS_PER_RULE) errors.push(`${label}: up to ${MAX_PRODUCTS_PER_RULE} products per formula.`);
    if (r.products.some(p => !SF_ID.test(p.id))) errors.push(`${label}: a product isn't a valid Salesforce product.`);
  });
  return errors;
}


export function designFormulaProcedure(reference: ReferenceElements, rules: FormulaRule[]): ProcedureDesign {
  const base = designProcedure({
    scenario: {
      procedureName: FORMULA_LABEL,
      product: { id: "", name: "each product" },
      sellingModelTypes: ["OneTime", "TermDefined", "Evergreen"],
      text: "",
      ruleLabels: rules.map(r => r.name),
      hasAttributeRules: false,
    },
    features: [],
    reference,
    attributeScheduleId: null,
  });
  const errors = [...base.errors, ...validateRules(rules)];
  const ruleSteps = formulaRuleSteps(rules);
  // The formula groups go right after the list price/line amount steps, before the line totals.
  const at = base.steps.findIndex(s => s.name === "ListLineAmount") + 1;
  const steps = [...base.steps.slice(0, at), ...ruleSteps, ...base.steps.slice(at)];
  const notes = [
    "Each formula sets the line's Net Unit Price. Formulas run in the order listed; a later one that uses Net Unit Price builds on the earlier result, one that uses List Price replaces it.",
    "Line and quote totals are then worked out from the formula price (× quantity, and × the number of periods for term and evergreen lines).",
  ];
  return { steps, constants: base.constants, errors, notes };
}

/**
 * One group per formula rule (container → product filter → Formula Based Pricing element setting NetUnitPrice), in rule
 * order. `taken` holds step names already used in the procedure the groups go into; a clashing name gets a suffix.
 * `lineTotal`: also set the line's net total (ItemNetTotalPrice = NetUnitPrice × quantity) inside the group — needed when
 * the groups run after adjustment elements that already wrote the line total (the combined procedure), so the total
 * follows the formula price. Term/evergreen lines are recomputed again by the later Subscription Pricing step.
 */
export function formulaRuleSteps(rules: FormulaRule[], taken: Set<string> = new Set(), opts: { lineTotal?: boolean } = {}): DesignStep[] {
  const ruleSteps: DesignStep[] = [];
  const used = new Set(taken);
  const SUFFIXES = ["", "Filter", "Price", "Total"];
  const unique = (base: string) => { let n = base, k = 2; while (SUFFIXES.some(x => used.has(`${n}${x}`))) n = `${base}_${k++}`; SUFFIXES.forEach(x => used.add(`${n}${x}`)); return n; };
  enabledRules(rules).forEach(r => {
    const f = parseFormula(r.formula);
    if (!f.ok) return;
    const group = unique(ruleGroupName(r));
    const scope = r.products.length ? r.products.map(p => p.name).join(", ") : "every product";
    ruleSteps.push({ kind: "container", name: group, label: r.name.slice(0, 80), description: `${ruleMarker(r.id)} Formula price for ${scope}.`.slice(0, 255), why: `Groups "${r.name}" with the lines it applies to.` });
    const notLast = { field: "ItemPricingSource", operator: "NotEquals" as const, value: "'LastTransaction'" };
    ruleSteps.push(r.products.length
      ? {
          kind: "filter", name: `${group}Filter`, label: r.products.length === 1 ? `${r.products[0].name} Lines`.slice(0, 80) : `${r.products.length} Products`, parent: group,
          description: `Only ${scope} lines, except lines priced from their last transaction.`.slice(0, 255), why: "The formula is limited to these products.",
          criteria: [...r.products.map(p => ({ field: "Product", operator: "Equals" as const, value: `'${p.id}'` })), notLast],
          conditionLogic: r.products.length === 1 ? "1 AND 2" : `(${r.products.map((_, j) => j + 1).join(" OR ")}) AND ${r.products.length + 1}`,
        }
      : { kind: "filter", name: `${group}Filter`, label: "All Products", parent: group, description: "Every line, except lines priced from their last transaction.", why: "The formula applies to every product.", criteria: [notLast] });
    ruleSteps.push({
      kind: "element", name: `${group}Price`, label: `Formula: ${r.name}`.slice(0, 80), parent: group, actionType: "FormulaBasedPricing",
      description: `Net unit price = ${r.formula}`.slice(0, 255), why: "Sets the line's net unit price from the formula.",
      params: [
        { name: "Calculation Formula", value: f.tags, type: "Formula", input: true, output: false },
        lit("HideWaterfall", "false"), lit("sectionCount", "0"), lit("selectedFunction", "Get"), lit("IsRealTime", "false"),
        { name: "Output Variable", value: "NetUnitPrice", type: "Parameter", input: false, output: true },
      ],
    });
    if (opts.lineTotal) ruleSteps.push({
      kind: "element", name: `${group}Total`, label: `Line total: ${r.name}`.slice(0, 80), parent: group, actionType: "FormulaBasedPricing",
      description: "Line net total = net unit price × quantity (after the formula).", why: "Keeps the line total in step with the formula price.",
      params: [
        { name: "Calculation Formula", value: "NetUnitPrice * LineItemQuantity", type: "Formula", input: true, output: false },
        lit("HideWaterfall", "true"), lit("sectionCount", "0"), lit("selectedFunction", "Get"), lit("IsRealTime", "false"),
        { name: "Output Variable", value: "ItemNetTotalPrice", type: "Parameter", input: false, output: true },
      ],
    });
  });
  return ruleSteps;
}
