/**
 * Turns Salesforce's native attribute adjustments (AttributeBasedAdjustment rows) into this module's rules, so a
 * product's existing adjustments can be edited here. Pure and deterministic.
 *
 * Salesforce's sign convention: a positive AdjustmentValue is a DISCOUNT and a negative one is a CHARGE
 * (Percentage and Amount); an Override row stores the unit price itself. Each native row matches one exact
 * combination of attribute values, and Salesforce applies only the single matching row, so imported rules
 * calculate in "priority" mode to give the same price.
 */
import { adjustmentText, expressionText, normalizeName, normalizeValue } from "./expression";
import type { Adjustment, AttributeCondition, CalculationMode, RuleSpec } from "./types";

export interface NativeRowInput {
  ruleId: string;
  conditions: { attribute: string; attributeDefinitionId: string | null; operator: string | null; value: string }[];
  adjustmentType: string | null;
  adjustmentValue: number | null;
}

export interface ImportAttribute { name: string; attributeDefinitionId: string | null; values: string[] }

export interface NativeImport {
  rules: RuleSpec[];
  /** Rows that couldn't be turned into a rule, with the reason. */
  skipped: { ruleId: string; reason: string }[];
  calculationMode: CalculationMode;
}

export function nativeAdjustment(type: string | null, value: number | null): Adjustment | null {
  if (value === null || !Number.isFinite(value)) return null;
  const t = (type ?? "").toLowerCase();
  if (t.startsWith("override")) return value > 0 ? { direction: "charge", method: "override", value } : null;
  if (value === 0) return null;
  const method = t.startsWith("percent") ? "percent" : t.startsWith("amount") ? "amount" : null;
  if (!method) return null;
  return { direction: value > 0 ? "discount" : "charge", method, value: Math.abs(value) };
}

export function importNativeRows(rows: NativeRowInput[], attributes: ImportAttribute[]): NativeImport {
  const rules: RuleSpec[] = [];
  const skipped: NativeImport["skipped"] = [];
  const find = (c: NativeRowInput["conditions"][number]) =>
    attributes.find(a => c.attributeDefinitionId && a.attributeDefinitionId && a.attributeDefinitionId.slice(0, 15) === c.attributeDefinitionId.slice(0, 15))
    ?? attributes.find(a => normalizeName(a.name) === normalizeName(c.attribute)) ?? null;

  rows.forEach((row, i) => {
    const adjustment = nativeAdjustment(row.adjustmentType, row.adjustmentValue);
    if (!adjustment) { skipped.push({ ruleId: row.ruleId, reason: `Adjustment "${row.adjustmentType ?? "?"} ${row.adjustmentValue ?? ""}" can't be read.` }); return; }
    if (row.conditions.length === 0) { skipped.push({ ruleId: row.ruleId, reason: "The rule has no attribute conditions." }); return; }
    const conditions: AttributeCondition[] = [];
    for (const c of row.conditions) {
      const op = (c.operator ?? "equals").toLowerCase();
      if (op !== "equals" && op !== "eq" && op !== "=") { skipped.push({ ruleId: row.ruleId, reason: `Operator "${c.operator}" isn't supported.` }); return; }
      const a = find(c);
      if (!a) { skipped.push({ ruleId: row.ruleId, reason: `Attribute "${c.attribute}" isn't on the product.` }); return; }
      const value = a.values.find(v => normalizeValue(v) === normalizeValue(c.value)) ?? (a.values.length ? null : c.value);
      if (value === null) { skipped.push({ ruleId: row.ruleId, reason: `"${c.value}" isn't a value of ${a.name}.` }); return; }
      conditions.push({ kind: "attribute", attributeName: a.name, attributeDefinitionId: a.attributeDefinitionId, operator: "eq", values: [value] });
    }
    rules.push({
      id: `sf_${row.ruleId.replace(/[^A-Za-z0-9]/g, "").slice(0, 18) || i}`,
      sequence: (rules.length + 1) * 10,
      label: `${expressionText("AND", conditions)} → ${adjustmentText(adjustment)}`,
      logic: "AND", conditions, adjustment,
      sourceText: `Imported from Salesforce attribute adjustment ${row.ruleId}`,
    });
  });
  return { rules, skipped, calculationMode: "priority" };
}
