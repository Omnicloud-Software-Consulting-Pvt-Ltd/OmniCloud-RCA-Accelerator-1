/**
 * Designs this module's OWN Salesforce pricing procedure from the scenario (prompt, rules, product), step by step.
 *
 * Nothing is copied from the org's default procedure: the steps, their order, names, labels, descriptions, filters,
 * the price flow between them, the totals and the constants are all decided here. The default procedure is read only
 * for what Salesforce makes org-specific and an app can't know:
 *  - each pricing element's interface (the input/output parameter names Salesforce defines for that element type);
 *  - the lookup table (decision table) Ids and names, and the adjustment schedule Ids, those elements read.
 *
 * Pure (string in, string out), so it is unit-tested; server/procedureDeploy.ts retrieves, deploys and activates.
 */

/* ── Scenario ── */

export type Feature = "attribute" | "volume" | "tier" | "manual-discount";

export const FEATURES: Record<Feature, { title: string; description: string }> = {
  attribute: { title: "Attribute Based Adjustment", description: "Adjusts the price by the product's attribute combination (the rules of this procedure)." },
  volume: { title: "Volume Discount", description: "Discounts the whole quantity by the volume band it falls in (the org's volume schedule)." },
  tier: { title: "Tier Discount", description: "Discounts each quantity tier at its own rate (the org's tier schedule)." },
  "manual-discount": { title: "Manual Line Discount", description: "Applies the discount percent or amount entered on the quote line." },
};

export interface ScenarioInput {
  procedureName: string;
  product: { id: string; name: string };
  /** The product's selling model types (OneTime, TermDefined, Evergreen). */
  sellingModelTypes: string[];
  /** The prompt and rule text the procedure was built from. */
  text: string;
  /** Plain-language rules, e.g. 'Storage == "SSD Hard Drive 256GB" → +10%'. */
  ruleLabels: string[];
  hasAttributeRules: boolean;
}

export interface ScenarioAnalysis { features: Feature[]; reasons: Partial<Record<Feature, string>>; notes: string[] }

/** What the prompt asks for. Each feature carries the reason it was chosen, shown to the user. */
export function analyzeScenario(s: ScenarioInput): ScenarioAnalysis {
  const t = s.text.toLowerCase();
  const features: Feature[] = [];
  const reasons: Partial<Record<Feature, string>> = {};
  const notes: string[] = [];
  if (s.hasAttributeRules) { features.push("attribute"); reasons.attribute = `${s.ruleLabels.length} attribute rule(s): ${s.ruleLabels.join("; ")}`; }
  if (/\bvolume\b/.test(t)) { features.push("volume"); reasons.volume = "The prompt asks for a volume discount."; }
  if (/\btier(ed|s)?\b|\bslab/.test(t)) { features.push("tier"); reasons.tier = "The prompt asks for tiered pricing."; }
  if (/\bmanual\b|\bline[- ]level discount|\bline discount|\bdiscount (entered|on the (quote )?line)/.test(t)) { features.push("manual-discount"); reasons["manual-discount"] = "The prompt asks for manual line discounts."; }
  else notes.push("The prompt doesn't ask for manual line discounts, so a discount typed on the quote line isn't applied by this procedure. Add the Manual Line Discount step if you need it.");
  if (/\bround(ing|ed)?\b/.test(t)) notes.push("Rounding was requested, but Salesforce pricing procedures in this org have no rounding element. Prices are kept to 2 decimals (the procedure's decimal scale).");
  if (/\bbundle/.test(t)) notes.push("Bundle pricing was mentioned; it belongs to the Bundle-Based pricing module, not this procedure.");
  return { features, reasons, notes };
}

/* ── Reference: element interfaces and org-specific values only ── */

export interface Param { name: string; value: string; type: string; input: boolean; output: boolean }
export interface ReferenceElements {
  /** Parameter interface per element key (attribute/volume/tier are the non-contract variants). */
  interfaces: Partial<Record<ElementKey, Param[]>>;
  /** Constant variables of the reference (e.g. schedule Ids), by name. */
  constants: Record<string, { dataType: string; value: string }>;
}
export type ElementKey = "PricingSettings" | "ListPrice" | "AttributeDiscount" | "VolumeDiscount" | "VolumeTierDiscount" | "ManualDiscount" | "Proration" | "SubscriptionPricing";

const tag = (s: string, t: string) => (s.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;
const paramsOf = (step: string): Param[] => [...step.matchAll(/<parameters>([\s\S]*?)<\/parameters>/g)].map(m => ({
  name: tag(m[1], "name") ?? "", value: tag(m[1], "value") ?? "", type: tag(m[1], "type") ?? "Parameter", input: tag(m[1], "input") === "true", output: tag(m[1], "output") === "true",
}));

/** Reads element interfaces and constants from the reference procedure. Steps themselves are not used. */
export function readReference(referenceXml: string): ReferenceElements {
  const steps = [...referenceXml.matchAll(/<steps>[\s\S]*?<\/steps>/g)].map(m => m[0]);
  const action = (s: string) => tag(s.replace(/<customElement>[\s\S]*?<\/customElement>/g, ""), "actionType") ?? tag(s, "actionType");
  const schedule = (s: string) => paramsOf(s).find(p => p.name === "PriceAdjustmentScheduleId")?.value ?? "";
  const pick = (a: ElementKey, ok: (s: string) => boolean = () => true) => steps.find(s => action(s) === a && ok(s));
  const interfaces: ReferenceElements["interfaces"] = {};
  const set = (k: ElementKey, s: string | undefined) => { if (s) interfaces[k] = paramsOf(s); };
  set("PricingSettings", pick("PricingSettings"));
  // The price-book list price (not the contract list price).
  set("ListPrice", pick("ListPrice", s => paramsOf(s).some(p => p.name === "Pricebook2Id")));
  // Schedule-driven (non-contract) variants: their schedule comes from a constant, not the line's contract.
  set("AttributeDiscount", pick("AttributeDiscount", s => /Constant$/.test(schedule(s))));
  set("VolumeDiscount", pick("VolumeDiscount", s => /Constant$/.test(schedule(s))));
  set("VolumeTierDiscount", pick("VolumeTierDiscount", s => /Constant$/.test(schedule(s))));
  // The line-level (quote line) manual discount, not the contract discount.
  set("ManualDiscount", pick("ManualDiscount", s => /^ItemDiscount(Percentage|Amount)$/.test(paramsOf(s).find(p => p.name === "AdjustmentValue")?.value ?? "")));
  set("Proration", pick("Proration"));
  set("SubscriptionPricing", pick("SubscriptionPricing", s => paramsOf(s).some(p => p.name === "ProrationMultiplier" && p.value === "PricingTermCount")));
  const constants: ReferenceElements["constants"] = {};
  for (const m of referenceXml.matchAll(/<variables>([\s\S]*?)<\/variables>/g)) {
    if (tag(m[1], "type") === "Constant") constants[tag(m[1], "name") ?? ""] = { dataType: tag(m[1], "dataType") ?? "Text", value: tag(m[1], "value") ?? "" };
  }
  return { interfaces, constants };
}

/* ── Design ── */

export interface Criterion { field: string; operator: "Equals" | "NotEquals"; value: string }
export interface DesignStep {
  name: string;
  label: string;
  description: string;
  /** Why this step exists, in the scenario's terms (shown to the user, not deployed). */
  why: string;
  kind: "element" | "container" | "filter";
  actionType?: string;
  params?: Param[];
  parent?: string;
  criteria?: Criterion[];
  /** Filter logic over the criteria by number, e.g. "(1 OR 2) AND 3". Default: all criteria ANDed. */
  conditionLogic?: string;
}
export interface Constant { name: string; dataType: string; value: string; description: string }
export interface ProcedureDesign { steps: DesignStep[]; constants: Constant[]; errors: string[]; notes: string[] }

const lit = (name: string, value: string): Param => ({ name, value, type: "Literal", input: true, output: false });
const inp = (name: string, value: string, type = "Parameter"): Param => ({ name, value, type, input: true, output: false });
const out = (name: string, value: string): Param => ({ name, value, type: "Parameter", input: false, output: true });
const STD = [lit("sectionCount", "0"), lit("selectedFunction", "Get"), lit("IsRealTime", "false")];
const jsonAssign = (i: number, from: string, to: string) => JSON.stringify({ whereConditions: [{ field: { dataType: "Currency", name: `section-${i}-input1`, value: from, allowCompatibleDataTypes: true }, value: { dataType: "Currency", name: `section-${i}-output`, value: to, allowCompatibleDataTypes: true } }] });
/** An assignment: each pair copies one context value into another. */
function assignment(pairs: [string, string][]): Param[] {
  return [
    ...pairs.map(([from], i) => inp(`section-${i}-input1`, from)),
    lit("sectionCount", String(pairs.length)),
    lit("sectionJsonString1", JSON.stringify({ whereConditions: [] })),
    ...pairs.map(([from, to], i) => lit(`sectionJsonString${i + 2}`, jsonAssign(i, from, to))),
    ...pairs.map(([, to], i) => out(`section-${i}-output`, to)),
  ];
}
const formula = (expr: string, target: string, hide = true): Param[] => [inp("Calculation Formula", expr, "Formula"), lit("HideWaterfall", String(hide)), ...STD, out("Output Variable", target)];
function sum(tagName: string, target: string): Param[] {
  return [
    lit("section-count", "1"), lit("section-0-group-count", "0"), lit("section-0-aggr-func", "SUM"), lit("section-0-aggr-func-tag-type", "Currency"),
    inp("section-0-aggr-func-tag", tagName), lit("section-0-output-type", "Currency"),
    inp("condition-0-input", tagName), lit("condition-0-operator", "isNotNull"), lit("condition-0-input-data-type", "Currency"),
    lit("write-back-data-type", "Text"), lit("rollup-condition-data-type", "Text"), lit("where-condition-count", "1"), lit("RollUpPrice", "false"),
    out("section-0-output", target),
  ];
}
/** Takes an element's interface and rebinds the named inputs; literals like HideWaterfall are set explicitly. */
function bind(iface: Param[] | undefined, rebind: Record<string, string>, literals: Record<string, string> = {}): Param[] | null {
  if (!iface) return null;
  return iface.map(p => (p.name in rebind ? { ...p, value: rebind[p.name] } : p.name in literals ? { ...p, value: literals[p.name] } : p));
}
const word = (s: string) => s.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").map(w => w[0]?.toUpperCase() + w.slice(1)).join("") || "Product";

export function designProcedure(input: { scenario: ScenarioInput; features: Feature[]; reference: ReferenceElements; attributeScheduleId: string | null }): ProcedureDesign {
  const { scenario: sc, features, reference: ref } = input;
  const errors: string[] = [];
  const notes: string[] = [];
  const steps: DesignStep[] = [];
  const constants: Constant[] = [];
  const P = word(sc.product.name);
  const has = (f: Feature) => features.includes(f);
  const need = (k: ElementKey, why: string) => { if (!ref.interfaces[k]) errors.push(`Salesforce's ${k} element isn't configured in this org's pricing procedures, so the "${why}" step can't be built.`); return ref.interfaces[k]; };
  const constant = (name: string, refName: string, description: string) => {
    const c = ref.constants[refName];
    if (!c) { errors.push(`The org has no ${refName} value to use for ${description}.`); return name; }
    constants.push({ name, dataType: c.dataType, value: c.value, description });
    return name;
  };
  const el = (s: Omit<DesignStep, "kind">) => steps.push({ kind: "element", ...s });

  // 1. Start: initialise pricing, look up the list price, start the running price from it.
  el({ name: "InitializePricing", label: "Pricing Setting", description: "Initialises line pricing and the price waterfall.", why: "Every pricing procedure starts here.", actionType: "PricingSettings",
    params: bind(need("PricingSettings", "Pricing Setting"), {}) ?? [] });
  const listField = constant("PriceBookListPriceField", "Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP", "the price book field the list price is read from");
  el({ name: "LookUpListPrice", label: "List Price", description: `Reads ${sc.product.name}'s list price from the price book.`, why: "The adjustments are calculated from the list price.", actionType: "ListPrice",
    params: bind(need("ListPrice", "List Price"), { ListPriceField: listField }, { HideWaterfall: "false" }) ?? [] });
  el({ name: "StartFromListPrice", label: "Start From List Price", description: "Sets the running net unit price to the list price.", why: "Each adjustment below changes this running price.", actionType: "AssignmentElement",
    params: assignment([["ListPrice", "NetUnitPrice"]]) });
  el({ name: "ListLineAmount", label: "List Line Amount", description: "List price × quantity, before adjustments.", why: "Salesforce shows it as the line's subtotal.", actionType: "FormulaBasedPricing",
    params: formula("ListPrice * LineItemQuantity", "TotalLineAmount") });

  // 2. The scenario's adjustments, each limited to the product the procedure is for.
  const productOnly = (container: string, label: string): DesignStep => ({ kind: "filter", name: `${container}Filter`, label, description: `Only ${sc.product.name} lines.`, why: `The rules are for ${sc.product.name} only.`, parent: container, criteria: [{ field: "Product", operator: "Equals", value: `'${sc.product.id}'` }] });
  if (has("attribute")) {
    const sched = input.attributeScheduleId ? (constants.push({ name: `${P}AttributeScheduleId`, dataType: "Text", value: input.attributeScheduleId, description: `The adjustment schedule ${sc.product.name}'s attribute adjustments are published to.` }), `${P}AttributeScheduleId`) : constant(`${P}AttributeScheduleId`, "AttributePASIdConstant", "the attribute adjustment schedule");
    steps.push({ kind: "container", name: `${P}AttributeCombinations`, label: `${sc.product.name} Attribute Combinations`, description: `Attribute combination pricing for ${sc.product.name}.`, why: "Groups the attribute step with its product filter." });
    steps.push(productOnly(`${P}AttributeCombinations`, `${sc.product.name} Lines Only`));
    el({ name: "AttributeBasedAdjustment", label: "Attribute Based Adjustment", parent: `${P}AttributeCombinations`, actionType: "AttributeDiscount",
      description: `${sc.procedureName}: ${sc.ruleLabels.join("; ")}`.slice(0, 255), why: "Applies the adjustment for the line's attribute combination (published rules).",
      params: bind(need("AttributeDiscount", "Attribute Based Adjustment"), { PriceAdjustmentScheduleId: sched, InputUnitPrice: "NetUnitPrice" }, { HideWaterfall: "false", IsContractEnabled: "false" }) ?? [] });
  }
  if (has("volume")) {
    const sched = constant(`${P}VolumeScheduleId`, "VolumePASIdConstant", "the volume discount schedule");
    steps.push({ kind: "container", name: `${P}VolumeDiscount`, label: `${sc.product.name} Volume Discount`, description: `Volume discount for ${sc.product.name}.`, why: "Groups the volume step with its product filter." });
    steps.push(productOnly(`${P}VolumeDiscount`, `${sc.product.name} Lines Only`));
    el({ name: "VolumeDiscountStep", label: "Volume Discount", parent: `${P}VolumeDiscount`, actionType: "VolumeDiscount", description: "Discount by the volume band of the line quantity.", why: "The prompt asks for a volume discount.",
      params: bind(need("VolumeDiscount", "Volume Discount"), { PriceAdjustmentScheduleId: sched, InputUnitPrice: "NetUnitPrice" }, { HideWaterfall: "false" }) ?? [] });
  }
  if (has("tier")) {
    const sched = constant(`${P}TierScheduleId`, "TierPASIdConstant", "the tier discount schedule");
    steps.push({ kind: "container", name: `${P}TierDiscount`, label: `${sc.product.name} Tier Discount`, description: `Tier discount for ${sc.product.name}.`, why: "Groups the tier step with its product filter." });
    steps.push(productOnly(`${P}TierDiscount`, `${sc.product.name} Lines Only`));
    el({ name: "TierDiscountStep", label: "Tier Discount", parent: `${P}TierDiscount`, actionType: "VolumeTierDiscount", description: "Discount per quantity tier.", why: "The prompt asks for tiered pricing.",
      params: bind(need("VolumeTierDiscount", "Tier Discount"), { PriceAdjustmentScheduleId: sched, InputUnitPrice: "NetUnitPrice" }, { HideWaterfall: "false" }) ?? [] });
  }
  if (has("manual-discount")) {
    const pct = constant("PercentDiscountType", "PercentageStringConstant", "the percent discount type");
    const amt = constant("AmountDiscountType", "AmountStringConstant", "the amount discount type");
    const iface = need("ManualDiscount", "Manual Line Discount");
    el({ name: "LineDiscountPercent", label: "Manual Discount (%)", description: "The discount percent entered on the quote line.", why: "The prompt asks for manual line discounts.", actionType: "ManualDiscount",
      params: bind(iface, { AdjustmentType: pct, AdjustmentValue: "ItemDiscountPercentage", InputUnitPrice: "NetUnitPrice" }, { HideWaterfall: "false" }) ?? [] });
    el({ name: "LineDiscountAmount", label: "Manual Discount (Amount)", description: "The discount amount entered on the quote line.", why: "The prompt asks for manual line discounts.", actionType: "ManualDiscount",
      params: bind(iface, { AdjustmentType: amt, AdjustmentValue: "ItemDiscountAmount", InputUnitPrice: "NetUnitPrice" }, { HideWaterfall: "false" }) ?? [] });
  }

  // 3. Line totals, by the product's selling models.
  const recurring = sc.sellingModelTypes.filter(t => t !== "OneTime");
  if (!recurring.length) {
    el({ name: "LineNetTotal", label: "Line Net Total", description: "Net unit price × quantity.", why: `${sc.product.name} is sold one-time, so the line total is price × quantity.`, actionType: "FormulaBasedPricing",
      params: formula("NetUnitPrice * LineItemQuantity", "ItemNetTotalPrice") });
  } else {
    steps.push({ kind: "container", name: "OneTimeLines", label: "One-Time Lines", description: "Line totals for one-time lines.", why: "One-time lines are totalled as price × quantity." });
    steps.push({ kind: "filter", name: "OneTimeLinesFilter", label: "One-Time Selling Model", description: "Only one-time lines.", why: "Recurring lines are totalled below.", parent: "OneTimeLines", criteria: [{ field: "SellingModelType", operator: "Equals", value: "'OneTime'" }] });
    el({ name: "OneTimeLineNetTotal", label: "Line Net Total", parent: "OneTimeLines", description: "Net unit price × quantity.", why: "One-time line total.", actionType: "FormulaBasedPricing", params: formula("NetUnitPrice * LineItemQuantity", "ItemNetTotalPrice") });
    steps.push({ kind: "container", name: "RecurringLines", label: "Subscription Lines", description: `Prorated totals for ${recurring.join(" and ")} lines.`, why: `${sc.product.name} has ${recurring.join(" and ")} selling models.` });
    steps.push({ kind: "filter", name: "RecurringLinesFilter", label: "Recurring Selling Models", description: "Only term and evergreen lines.", why: "Only these are prorated.", parent: "RecurringLines", criteria: [{ field: "SellingModelType", operator: "NotEquals", value: "'OneTime'" }] });
    el({ name: "ProrateTerm", label: "Proration", parent: "RecurringLines", description: "Works out the number of pricing periods in the term.", why: "Subscription totals depend on the term.", actionType: "Proration", params: bind(need("Proration", "Proration"), {}) ?? [] });
    el({ name: "SubscriptionTotal", label: "Subscription Total", parent: "RecurringLines", description: "Net unit price × quantity × periods.", why: "Subscription line total.", actionType: "SubscriptionPricing", params: bind(need("SubscriptionPricing", "Subscription Total"), {}, { HideWaterfall: "false" }) ?? [] });
  }

  // 4. Quote totals and the line values Salesforce saves.
  el({ name: "QuoteSubtotal", label: "Quote Subtotal", description: "Sum of the list line amounts.", why: "The quote's subtotal.", actionType: "GroupingAndAggregatePricing", params: sum("TotalLineAmount", "Subtotal") });
  el({ name: "QuoteTotal", label: "Quote Total", description: "Sum of the line net totals.", why: "The quote's total.", actionType: "GroupingAndAggregatePricing", params: sum("ItemNetTotalPrice", "TotalAmount") });
  el({ name: "SaveLineTotals", label: "Save Line Totals", description: "Writes the line subtotal and total.", why: "So Salesforce saves the line amounts.", actionType: "AssignmentElement",
    params: assignment([["TotalLineAmount", "ItemSubtotal"], ["ItemNetTotalPrice", "ItemTotalPrice"]]) });

  return { steps, constants, errors, notes };
}

/* ── Rendering ── */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const FLAGS = "<resultIncluded>false</resultIncluded>";
const TAIL = "<shouldExposExecPathMsgOnly>true</shouldExposExecPathMsgOnly><shouldExposeConditionDetails>false</shouldExposeConditionDetails><shouldShowExplExternally>false</shouldShowExplExternally>";

export function renderStep(s: DesignStep, sequence: number): string {
  const head = `<hasNestedExplainability>false</hasNestedExplainability><label>${esc(s.label)}</label><name>${s.name}</name>${s.parent ? `<parentStep>${s.parent}</parentStep>` : ""}${FLAGS}<sequenceNumber>${sequence}</sequenceNumber>${TAIL}`;
  if (s.kind === "container") return `<steps><description>${esc(s.description)}</description>${head}<stepType>ListGroup</stepType></steps>`;
  if (s.kind === "filter") {
    const crit = s.criteria!.map((c, i) => `<criteria><operator>${c.operator}</operator><sequenceNumber>${i + 1}</sequenceNumber><sourceFieldName>${c.field}</sourceFieldName><value>${esc(c.value)}</value><valueType>Literal</valueType></criteria>`).join("");
    return `<steps><advancedCondition><conditionLogic>${esc(s.conditionLogic ?? s.criteria!.map((_, i) => i + 1).join(" AND "))}</conditionLogic>${crit}</advancedCondition><description>${esc(s.description)}</description>${head}<stepType>AdvancedListFilter</stepType></steps>`;
  }
  const params = (s.params ?? []).map(p => `<parameters><input>${p.input}</input><name>${esc(p.name)}</name><output>${p.output}</output><type>${p.type}</type><value>${esc(p.value)}</value></parameters>`).join("");
  return `<steps><actionType>${s.actionType}</actionType><customElement>${params}</customElement><description>${esc(s.description)}</description>${head}<stepType>BusinessKnowledgeModel</stepType></steps>`;
}

export interface RenderInput { apiName: string; label: string; description: string; versionNumber: number; startDate: string; contextDefinition: string; usageSubtype: string; processType: string; design: ProcedureDesign }

/** Sequence numbers count within each parent (top level and each container), in design order. */
export function renderProcedure(r: RenderInput): string {
  const counters = new Map<string, number>();
  const steps = r.design.steps.map(s => { const k = s.parent ?? ""; const n = (counters.get(k) ?? 0) + 1; counters.set(k, n); return renderStep(s, n); }).join("\n");
  const vars = r.design.constants.map(c => `<variables><collection>false</collection><dataType>${c.dataType}</dataType><decimalPlaces>2</decimalPlaces><description>${esc(c.description)}</description><input>false</input><name>${c.name}</name><output>false</output><type>Constant</type><value>${esc(c.value)}</value></variables>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<ExpressionSetDefinition xmlns="http://soap.sforce.com/2006/04/metadata">
<contextDefinitions>${r.contextDefinition}</contextDefinitions>
<interfaceSourceType>PricingProcedure</interfaceSourceType>
<label>${esc(r.label)}</label>
<processType>${r.processType}</processType>
<template>false</template>
<usageSubtype>${r.usageSubtype}</usageSubtype>
<versions>
<fullName>${r.apiName}_V${r.versionNumber}</fullName>
<decimalScale>2</decimalScale>
<description>${esc(r.description)}</description>
<expressionSetDefinition>${r.apiName}</expressionSetDefinition>
<interfaceSourceType>PricingProcedure</interfaceSourceType>
<label>${esc(r.label)} V${r.versionNumber}</label>
<processType>${r.processType}</processType>
<rank>${r.versionNumber}</rank>
<shouldShowExplExternally>false</shouldShowExplExternally>
<startDate>${r.startDate}</startDate>
<status>Active</status>
${steps}
${vars}
<versionNumber>${r.versionNumber}</versionNumber>
</versions>
</ExpressionSetDefinition>
`;
}

const criterionText = (c: Criterion) => `${c.field} ${c.operator === "Equals" ? "=" : "≠"} ${c.value}`;
function filterText(s: DesignStep): string {
  const parts = s.criteria!.map(criterionText);
  return s.conditionLogic ? s.conditionLogic.replace(/\d+/g, n => parts[Number(n) - 1] ?? n) : parts.join(" AND ");
}

/** Top-level design summary for the UI: each step with its children, in run order. */
export function outline(d: ProcedureDesign): { sequence: string; label: string; element: string; why: string }[] {
  const counters = new Map<string, number>();
  const seqOf = new Map<string, string>();
  return d.steps.map(s => {
    const k = s.parent ?? ""; const n = (counters.get(k) ?? 0) + 1; counters.set(k, n);
    const seq = s.parent ? `${seqOf.get(s.parent)}.${n}` : String(n);
    seqOf.set(s.name, seq);
    return { sequence: seq, label: s.label, element: s.kind === "container" ? "Group" : s.kind === "filter" ? `Filter: ${filterText(s)}` : s.actionType!, why: s.why };
  });
}

/** A Salesforce-safe API name: letters, digits, underscores; starts with a letter; ≤ 70 chars. */
export function procedureApiName(name: string): string {
  return (`ABPC_${name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/__+/g, "_")}`).slice(0, 70).replace(/_+$/, "");
}
