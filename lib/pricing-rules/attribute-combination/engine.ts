/**
 * The pricing engine. It runs a saved procedure version's Expression Set and Lookup Tables against one quote line.
 * Deterministic: no AI is involved, and the same inputs always give the same price.
 *
 * Calculation semantics (chosen per procedure, never assumed):
 *  - sequential: matching rules apply in sequence order, and each percentage is taken from the running price.
 *  - additive:   every matching rule is computed from the base price, and the amounts are summed.
 *  - priority:   only the matching rule with the lowest sequence applies.
 * Fixed amounts are per unit. Each component is rounded to 2 decimals, and the final price is the base price plus the
 * rounded components, so the breakdown always adds up exactly. The line's own manual discount % is applied last.
 */
import { evaluateConditions, normalizeValue } from "./expression";
import type { Adjustment, BreakdownComponent, CalculationMode, EvaluationContext, ExpressionSet, LookupTable, PricingBreakdown } from "./types";

export const round2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;

interface Hit {
  ruleId: string;
  sequence: number;
  label: string;
  expressionText: string;
  source: "expression" | "lookup";
  lookupTableName: string | null;
  adjustment: Adjustment;
}

/** Every rule that matches this line, from both expression steps and lookup tables, in sequence order. */
export function matchRules(expressionSet: ExpressionSet, lookupTables: LookupTable[], ctx: EvaluationContext): Hit[] {
  const hits: Hit[] = [];
  for (const step of expressionSet.steps) {
    if (step.kind === "expression") {
      if (evaluateConditions(step.logic, step.conditions, ctx)) {
        hits.push({ ruleId: step.ruleId, sequence: step.sequence, label: step.name, expressionText: step.expressionText, source: "expression", lookupTableName: null, adjustment: step.output });
      }
      continue;
    }
    const table = lookupTables.find(t => t.id === step.lookupTableId);
    if (!table) continue;
    const input = table.inputAttributes[0];
    const actual = (input.attributeDefinitionId && ctx.attributesById[input.attributeDefinitionId] !== undefined)
      ? ctx.attributesById[input.attributeDefinitionId]
      : ctx.attributesByName[input.name.toLowerCase()];
    if (actual === undefined || actual === null || actual === "") continue;
    const wanted = normalizeValue(actual);
    // Rows saved earlier keep the key the older normalization made, so the row's own value is compared too.
    const row = table.rows.find(r => r.key === wanted || normalizeValue(String(r.inputs[input.name] ?? "")) === wanted);
    if (row) {
      hits.push({ ruleId: row.ruleId, sequence: row.sequence, label: row.label, expressionText: `${input.name} == "${row.inputs[input.name]}"`, source: "lookup", lookupTableName: table.name, adjustment: row.output });
    }
  }
  return hits.sort((a, b) => a.sequence - b.sequence);
}

function signedAmount(adj: Adjustment, basis: number): number {
  // Override: the price becomes the value, so the change is the difference from the price it applies to.
  if (adj.method === "override") return round2(adj.value - basis);
  const magnitude = adj.method === "percent" ? (basis * adj.value) / 100 : adj.value;
  return round2(adj.direction === "charge" ? magnitude : -magnitude);
}

export function calculate(input: {
  expressionSet: ExpressionSet;
  lookupTables: LookupTable[];
  calculationMode: CalculationMode;
  ctx: EvaluationContext;
}): PricingBreakdown {
  const { ctx, calculationMode } = input;
  const errors: string[] = [];
  const base = round2(ctx.basePrice);
  if (!Number.isFinite(ctx.basePrice) || ctx.basePrice < 0) errors.push("The line has no valid base (list) price.");

  const hits = matchRules(input.expressionSet, input.lookupTables, ctx);
  const components: BreakdownComponent[] = [];
  let running = base;

  hits.forEach((h, i) => {
    const skip = calculationMode === "priority" && i > 0;
    const basis = calculationMode === "sequential" ? running : base;
    const amount = skip ? 0 : signedAmount(h.adjustment, basis);
    if (!skip) running = round2(running + amount);
    components.push({
      ruleId: h.ruleId, sequence: h.sequence, label: h.label, expressionText: h.expressionText, source: h.source, lookupTableName: h.lookupTableName,
      adjustment: h.adjustment, basis: skip ? 0 : basis, amount, applied: !skip,
      skippedReason: skip ? `Priority mode: rule ${hits[0].sequence} already applied.` : null,
    });
  });

  const adjustedUnitPrice = running;
  if (adjustedUnitPrice < 0) errors.push(`The adjustments bring the unit price below zero (${adjustedUnitPrice}). Review the discounts before applying.`);

  const pct = Number.isFinite(ctx.lineDiscountPercent) ? ctx.lineDiscountPercent : 0;
  const lineDiscountAmount = round2((adjustedUnitPrice * pct) / 100);
  const finalUnitPrice = round2(adjustedUnitPrice - lineDiscountAmount);
  const quantity = Number.isFinite(ctx.quantity) ? ctx.quantity : 0;

  return {
    basePrice: base, calculationMode, components, adjustedUnitPrice,
    lineDiscountPercent: pct, lineDiscountAmount, finalUnitPrice,
    quantity, finalTotalPrice: round2(finalUnitPrice * quantity), errors,
  };
}
