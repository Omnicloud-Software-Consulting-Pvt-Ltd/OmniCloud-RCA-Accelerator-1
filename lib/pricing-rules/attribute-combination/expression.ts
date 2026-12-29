/**
 * Expression layer: renders conditions as readable expressions, builds stable condition signatures (used for
 * duplicate, conflict, and update detection), and evaluates conditions against a quote line. Pure and deterministic.
 */
import type { Adjustment, AttributeCondition, Condition, EvaluationContext, LogicOperator, QuantityCondition } from "./types";

/**
 * Compares attribute values loosely: "256 GB", "256GB" and "256-gb" are the same value. Numbers and date/times compare by
 * value, because Salesforce stores number, currency and percent attributes as "15.0" and date/times as
 * "2026-12-25T10:00:00.000Z" on quote lines (p16 2026-12-01), while a rule says "15" or "2026-12-25T10:00:00Z".
 */
export function normalizeValue(v: string): string {
  const t = v.trim();
  if (/^[-+]?\d+(\.\d+)?$/.test(t)) return String(Number(t));
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t) && !Number.isNaN(Date.parse(t))) return new Date(t).toISOString().toLowerCase();
  return v.toLowerCase().replace(/[\s_\-]+/g, "").trim();
}

export function normalizeName(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const QTY_SYMBOL: Record<QuantityCondition["operator"], string> = { gt: ">", gte: ">=", lt: "<", lte: "<=", eq: "==" };

function quote(v: string): string {
  return `"${v.replace(/"/g, '\\"')}"`;
}

export function conditionText(c: Condition): string {
  if (c.kind === "quantity") return `${c.scope === "quote" ? "QuoteQuantity" : "Quantity"} ${QTY_SYMBOL[c.operator]} ${c.value}`;
  if (c.operator === "in") return `${c.attributeName} IN (${c.values.map(quote).join(", ")})`;
  return `${c.attributeName} ${c.operator === "eq" ? "==" : "!="} ${quote(c.values[0] ?? "")}`;
}

export function expressionText(logic: LogicOperator, conditions: Condition[]): string {
  if (conditions.length === 0) return "TRUE";
  return conditions.map(conditionText).join(` ${logic} `);
}

export function adjustmentText(a: Adjustment, currencySymbol = ""): string {
  if (a.method === "override") return `= ${currencySymbol}${a.value.toLocaleString("en-IN")}`;
  const sign = a.direction === "charge" ? "+" : "−";
  return a.method === "percent" ? `${sign}${a.value}%` : `${sign}${currencySymbol}${a.value.toLocaleString("en-IN")}`;
}

/** A stable identity for a set of conditions, independent of their order. Two rules with the same signature target the same situation. */
export function conditionSignature(logic: LogicOperator, conditions: Condition[]): string {
  const parts = conditions.map(c => c.kind === "quantity"
    ? `qty:${c.scope}:${c.operator}:${c.value}`
    : `attr:${normalizeName(c.attributeName)}:${c.operator}:${[...c.values].map(normalizeValue).sort().join("|")}`);
  parts.sort();
  // With a single condition the logic operator doesn't change the meaning.
  return `${conditions.length > 1 ? logic : "AND"}#${parts.join("&")}`;
}

export function sameAdjustment(a: Adjustment, b: Adjustment): boolean {
  return a.direction === b.direction && a.method === b.method && Math.abs(a.value - b.value) < 1e-9;
}

export function lookupAttributeValue(ctx: EvaluationContext, c: AttributeCondition): string | null {
  if (c.attributeDefinitionId && ctx.attributesById[c.attributeDefinitionId] !== undefined) return ctx.attributesById[c.attributeDefinitionId];
  const byName = ctx.attributesByName[c.attributeName.toLowerCase()];
  return byName === undefined ? null : byName;
}

export function evaluateCondition(c: Condition, ctx: EvaluationContext): boolean {
  if (c.kind === "quantity") {
    const q = c.scope === "quote" ? ctx.quoteQuantity : ctx.quantity;
    switch (c.operator) {
      case "gt": return q > c.value;
      case "gte": return q >= c.value;
      case "lt": return q < c.value;
      case "lte": return q <= c.value;
      case "eq": return q === c.value;
    }
  }
  const actual = lookupAttributeValue(ctx, c);
  if (actual === null || actual === "") return c.operator === "neq";
  const a = normalizeValue(actual);
  const hit = c.values.some(v => normalizeValue(v) === a);
  return c.operator === "neq" ? !hit : hit;
}

export function evaluateConditions(logic: LogicOperator, conditions: Condition[], ctx: EvaluationContext): boolean {
  if (conditions.length === 0) return false;
  return logic === "OR" ? conditions.some(c => evaluateCondition(c, ctx)) : conditions.every(c => evaluateCondition(c, ctx));
}
