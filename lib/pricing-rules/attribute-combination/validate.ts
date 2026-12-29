/**
 * Validation. Every attribute and value a rule uses is checked against the product's real Salesforce attributes.
 * A rule with an invalid reference is never turned into a RuleSpec, so it can never reach a saved procedure.
 */
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { bestFuzzyMatch } from "@/lib/pricing-rules/attribute-based/fuzzyMatch";
import { checkboxValueFor, isCheckboxType } from "./checkbox";
import { conditionSignature, normalizeName, normalizeValue, sameAdjustment, adjustmentText, expressionText } from "./expression";
import type {
  Adjustment, AttributeCondition, AttributeOperator, CalculationMode, Condition, LogicOperator, QuantityOperator, QuantityScope,
  RuleSpec, ValidationArea, ValidationIssue, ValidationReport,
} from "./types";

/* ── Intents: what the interpreter understood, before validation ── */

export type IntentCondition =
  | { kind: "attribute"; attribute: string; operator: AttributeOperator; values: string[] }
  | { kind: "quantity"; operator: QuantityOperator; value: number; scope: QuantityScope };

export interface RuleIntent {
  id: string;
  logic: LogicOperator;
  conditions: IntentCondition[];
  adjustment: { direction: Adjustment["direction"] | null; method: Adjustment["method"] | null; value: number | null };
  /** "update" when the prompt asked to change an existing rule ("change the charge for 256 GB SSD to 10%"). */
  action: "set" | "update";
  sourceText: string;
  /** Problems the interpreter already found, such as a missing amount. */
  problems: string[];
}

export function findAttribute(name: string, attributes: DiscoveredAttribute[]): DiscoveredAttribute | null {
  const n = normalizeName(name);
  const singular = n.replace(/(es|s)$/, "");
  return attributes.find(a => normalizeName(a.name) === n || normalizeName(a.label) === n)
    ?? attributes.find(a => normalizeName(a.name) === singular || normalizeName(a.label) === singular)
    ?? null;
}

export function findValue(entered: string, attr: DiscoveredAttribute): string | null {
  if (isCheckboxType(attr.dataType)) {
    const v = checkboxValueFor(entered);
    if (v && attr.values.some(x => x.value === v)) return v;
  }
  const n = normalizeValue(entered);
  const hit = attr.values.find(v => normalizeValue(v.value) === n || normalizeValue(v.label) === n);
  return hit ? hit.value : null;
}

/**
 * "512 GB" for a value "SSD Hard Drive 512GB": the typed value is the distinctive end part of exactly one real value.
 * Must contain a digit and sit on a number boundary, so "8 GB" never matches "128GB". Returned only when unique; the
 * caller reports the match so the user sees which real value was used.
 */
export function findValueByPart(entered: string, attr: DiscoveredAttribute): string | null {
  const hits = attr.values.filter(v => [v.value, v.label].some(x => sizeMatches(entered, x ?? "")));
  return hits.length === 1 ? hits[0].value : null;
}

/**
 * Does a typed size ("512 GB", "4K", "27 inch") appear in an option ("SSD Hard Drive 512GB", "4k Built-in Display",
 * "27 Inch") as a whole token? The number must not be part of a bigger number ("8 GB" never matches "128GB") and the
 * unit must not run into more letters. Typed text without a number falls back to a whole-value suffix match.
 */
export function sizeMatches(entered: string, option: string): boolean {
  const m = entered.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z"]+)?$/);
  if (!m) {
    const n = normalizeValue(entered), s = normalizeValue(option);
    return n.length >= 2 && /\d/.test(n) && s.endsWith(n) && (s.length === n.length || !/\d/.test(s[s.length - n.length - 1]));
  }
  // "inches" → "inch", "gbs" → "gb": the option may use either form.
  const singular = m[2] && m[2].length > 3 && /(?:es|s)$/.test(m[2]) ? m[2].replace(/(?:es|s)$/, "") : m[2];
  const unit = singular ? `\\s*-?\\s*${singular.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:es|s)?` : "";
  return new RegExp(`(?<![a-z0-9.])${m[1].replace(".", "\\.")}${unit}(?![a-z0-9])`).test(option.toLowerCase());
}

const isNumericType = (t: string) => /^(number|numeric|double|integer|int|decimal|currency|percent)$/i.test(t);

export interface IntentResolution {
  intentId: string;
  status: "valid" | "invalid";
  rule: RuleSpec | null;
  issues: ValidationIssue[];
}

/**
 * Turns one interpreted rule into a RuleSpec, or explains exactly why it can't. Never substitutes a value the
 * user didn't choose: a close match is offered as a suggestion only.
 */
export function resolveIntent(intent: RuleIntent, attributes: DiscoveredAttribute[], sequence: number): IntentResolution {
  const issues: ValidationIssue[] = [];
  const push = (i: Omit<ValidationIssue, "ruleId">) => issues.push({ ...i, ruleId: intent.id });

  for (const p of intent.problems) push({ area: "rule", severity: "error", message: p });

  const conditions: Condition[] = [];
  if (intent.conditions.length === 0) push({ area: "expression", severity: "error", message: `No attribute or quantity condition was found in "${intent.sourceText}".` });

  for (const c of intent.conditions) {
    if (c.kind === "quantity") {
      if (!Number.isFinite(c.value) || c.value < 0 || !Number.isInteger(c.value)) {
        push({ area: "expression", severity: "error", message: `Quantity threshold "${c.value}" must be a whole number of 0 or more.` });
        continue;
      }
      conditions.push({ kind: "quantity", operator: c.operator, value: c.value, scope: c.scope });
      continue;
    }
    const attr = findAttribute(c.attribute, attributes);
    if (!attr) {
      const sug = bestFuzzyMatch(c.attribute, attributes.map(a => ({ value: a.name, label: a.label })));
      push({
        area: "attribute", severity: "error", attributeName: c.attribute,
        message: `"${c.attribute}" is not an attribute of this product. It must be configured on the product before it can be priced.`,
        availableValues: attributes.map(a => a.label || a.name),
        suggestion: sug?.candidate.value ?? null,
      });
      continue;
    }
    if (c.values.length === 0) {
      push({ area: "attribute", severity: "error", attributeName: attr.name, message: `No value was given for ${attr.label || attr.name}.` });
      continue;
    }
    const resolved: string[] = [];
    for (const entered of c.values) {
      if (attr.values.length === 0) {
        if (isNumericType(attr.dataType) && !Number.isFinite(Number(entered))) {
          push({ area: "attribute", severity: "error", attributeName: attr.name, enteredValue: entered, message: `${attr.label || attr.name} is a number attribute, so "${entered}" is not a valid value.` });
          continue;
        }
        push({ area: "attribute", severity: "warning", attributeName: attr.name, enteredValue: entered, message: `${attr.label || attr.name} has no picklist values in Salesforce, so "${entered}" is used exactly as entered.` });
        resolved.push(entered);
        continue;
      }
      const real = findValue(entered, attr);
      if (real) { resolved.push(real); continue; }
      const byPart = findValueByPart(entered, attr);
      if (byPart) {
        push({ area: "attribute", severity: "warning", attributeName: attr.name, enteredValue: entered, message: `"${entered}" was matched to ${attr.label || attr.name} "${byPart}", the only configured value it fits.` });
        resolved.push(byPart);
        continue;
      }
      const sug = bestFuzzyMatch(entered, attr.values.map(v => ({ value: v.value, label: v.label })));
      push({
        area: "attribute", severity: "error", attributeName: attr.name, enteredValue: entered,
        message: `${entered} ${attr.label || attr.name} is not currently available as a configured attribute value for this product.`,
        availableValues: attr.values.map(v => v.label || v.value),
        suggestion: sug?.candidate.value ?? null,
      });
    }
    if (c.operator === "neq" && resolved.length > 1) {
      push({ area: "expression", severity: "error", attributeName: attr.name, message: `"not equal" can compare ${attr.label || attr.name} with one value only.` });
      continue;
    }
    if (resolved.length === c.values.length) {
      const operator: AttributeOperator = resolved.length > 1 ? "in" : c.operator === "in" ? "eq" : c.operator;
      conditions.push({ kind: "attribute", attributeName: attr.name, attributeDefinitionId: attr.attributeDefinitionId ?? null, operator, values: resolved } satisfies AttributeCondition);
    }
  }

  const { direction, method, value } = intent.adjustment;
  if (direction === null || method === null || value === null) {
    push({ area: "rule", severity: "error", message: `No price adjustment (a percentage or an amount) was found in "${intent.sourceText}".` });
  }

  if (issues.some(i => i.severity === "error")) return { intentId: intent.id, status: "invalid", rule: null, issues };

  const adjustment: Adjustment = { direction: direction!, method: method!, value: value! };
  const rule: RuleSpec = {
    id: intent.id,
    sequence,
    label: `${expressionText(intent.logic, conditions)} → ${adjustmentText(adjustment)}`,
    logic: intent.logic,
    conditions,
    adjustment,
    sourceText: intent.sourceText,
  };
  return { intentId: intent.id, status: "valid", rule, issues };
}

/* ── Full validation of a rule set (run on every generate, save, and activate) ── */

export interface ValidateOptions {
  attributes: DiscoveredAttribute[];
  calculationMode: CalculationMode;
  productId: string | null;
  basePrice: number | null;
}

export function validateRules(rules: RuleSpec[], opts: ValidateOptions): ValidationReport {
  const issues: ValidationIssue[] = [];
  const add = (area: ValidationArea, severity: ValidationIssue["severity"], message: string, ruleId?: string, extra: Partial<ValidationIssue> = {}) =>
    issues.push({ area, severity, message, ruleId, ...extra });

  if (!opts.productId) add("dependency", "error", "No target product is selected.");
  if (rules.length === 0) add("rule", "error", "The procedure has no pricing rules.");
  if (!["sequential", "additive", "priority"].includes(opts.calculationMode)) add("rule", "error", "Choose how matching rules combine (sequential, additive, or priority).");
  if (opts.basePrice === null) add("dependency", "warning", "The product has no Standard Price Book price. Quote lines will use their own list price.");

  const seqSeen = new Map<number, string>();
  const sigSeen = new Map<string, RuleSpec>();

  for (const r of rules) {
    // Rule shape
    if (!Number.isInteger(r.sequence) || r.sequence <= 0) add("rule", "error", `"${r.label}": sequence must be a positive whole number.`, r.id);
    else if (seqSeen.has(r.sequence)) add("rule", "error", `Sequence ${r.sequence} is used by more than one rule. Each rule needs its own sequence so the order is defined.`, r.id);
    else seqSeen.set(r.sequence, r.id);

    const a = r.adjustment;
    if (!a || !["charge", "discount"].includes(a.direction) || !["percent", "amount", "override"].includes(a.method)) add("rule", "error", `"${r.label}": the adjustment type is incomplete.`, r.id);
    else if (!Number.isFinite(a.value) || a.value <= 0) add("rule", "error", `"${r.label}": the adjustment value must be greater than 0.`, r.id);
    else if (a.method === "percent" && a.direction === "discount" && a.value > 100) add("rule", "error", `"${r.label}": a discount can't be more than 100%.`, r.id);

    // Expression
    if (!Array.isArray(r.conditions) || r.conditions.length === 0) { add("expression", "error", `"${r.label}" has no conditions.`, r.id); continue; }
    if (r.logic !== "AND" && r.logic !== "OR") add("expression", "error", `"${r.label}": logic must be AND or OR.`, r.id);
    for (const c of r.conditions) {
      if (c.kind === "quantity") {
        if (!["gt", "gte", "lt", "lte", "eq"].includes(c.operator) || !Number.isInteger(c.value) || c.value < 0) add("expression", "error", `"${r.label}": invalid quantity condition.`, r.id);
        continue;
      }
      if (!["eq", "neq", "in"].includes(c.operator) || c.values.length === 0 || (c.operator !== "in" && c.values.length !== 1)) {
        add("expression", "error", `"${r.label}": invalid comparison on ${c.attributeName}.`, r.id);
      }
      // Attribute references, always against live discovery
      const attr = findAttribute(c.attributeName, opts.attributes);
      if (!attr) { add("attribute", "error", `"${c.attributeName}" is no longer an attribute of this product.`, r.id, { attributeName: c.attributeName }); continue; }
      if (attr.values.length > 0) {
        for (const v of c.values) {
          if (!findValue(v, attr)) add("attribute", "error", `"${v}" is not a configured value of ${attr.label || attr.name}.`, r.id, { attributeName: attr.name, enteredValue: v, availableValues: attr.values.map(x => x.label || x.value) });
        }
      }
      if (attr.isPriceImpacting === false) add("dependency", "warning", `${attr.label || attr.name} is not marked Price Impacting in Salesforce. This module still prices it, but Salesforce's own pricing ignores it.`, r.id);
      if (!c.attributeDefinitionId && !attr.attributeDefinitionId) add("dependency", "warning", `${attr.name}: the AttributeDefinition Id couldn't be resolved, so quote lines are matched by attribute name.`, r.id);
    }

    // Duplicates and conflicts
    const sig = conditionSignature(r.logic, r.conditions);
    const prior = sigSeen.get(sig);
    if (prior) {
      if (sameAdjustment(prior.adjustment, r.adjustment)) add("rule", "error", `"${r.label}" duplicates rule ${prior.sequence}. Remove one of them.`, r.id);
      else add("rule", "error", `"${r.label}" conflicts with rule ${prior.sequence}: the same conditions have different adjustments (${adjustmentText(prior.adjustment)} vs ${adjustmentText(r.adjustment)}). Keep one.`, r.id);
    } else sigSeen.set(sig, r);
  }

  if (opts.calculationMode === "priority" && rules.length > 1) {
    add("rule", "warning", "Priority mode: when several rules match, only the one with the lowest sequence applies.");
  }

  const areas = {} as ValidationReport["areas"];
  for (const area of ["attribute", "expression", "lookup", "rule", "dependency"] as ValidationArea[]) {
    const mine = issues.filter(i => i.area === area);
    areas[area] = mine.some(i => i.severity === "error") ? "Failed" : mine.length ? "Requires Attention" : "Validated";
  }
  return { ok: !issues.some(i => i.severity === "error"), areas, issues };
}
