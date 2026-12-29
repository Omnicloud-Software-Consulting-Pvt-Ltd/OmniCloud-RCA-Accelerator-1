/**
 * Publishing a procedure version as NATIVE Salesforce attribute-based adjustments, so Salesforce's own pricing engine
 * applies it and shows it in the quote line's Calculation Details ("Attribute Discount Entries").
 *
 * How Salesforce matches (verified on p16, Attribute_Based_Adjustment_Decision_Table metadata, 2026-11-27): the lookup
 * is an exact match on ProductId + ProductSellingModelId + PriceAdjustmentScheduleId + AttributeAdjConditionsHash, the
 * hash of the line's COMPLETE set of price-impacting attribute values, and returns one row (no stacking). So:
 *  - every native row pins one value for EVERY price-impacting attribute of the product;
 *  - the product's price-impacting attributes are set to exactly the attributes the rules use (the user's choice, so the
 *    combination count stays small); attributes the rules don't use stop being price-impacting;
 *  - one row per combination whose combined adjustment is non-zero, computed by the same deterministic engine the app
 *    uses (so sequential / additive / priority modes keep their meaning). A combination with no adjustment gets no row.
 * Quantity conditions can't be expressed natively, so a version that uses them can't be published.
 *
 * This module is pure (no Salesforce calls), so it is unit-tested; server/nativePublish.ts does the writes.
 */
import { calculate } from "./engine";
import type { BreakdownComponent, ProcedureVersion } from "./types";

export interface NativeAttributeInput {
  name: string;
  definitionId: string | null;
  /** The ProductAttributeDefinition record on the product itself, when there is one (needed to change the flag). */
  productAttributeDefinitionId: string | null;
  isPriceImpacting: boolean;
  /** The values exactly as Salesforce stores them on quote line attributes. */
  values: string[];
}

export interface NativeSelection { attributeName: string; definitionId: string; value: string }

export interface NativeRow {
  key: string;
  selections: NativeSelection[];
  adjustmentType: "Percentage" | "Amount" | "Override";
  /** The price change per unit, signed: positive is a charge, negative is a discount (percent or amount per adjustmentType). For Override, the new unit price. */
  priceChange: number;
  /** The value stored in Salesforce. Salesforce treats Percentage/Amount AttributeBasedAdjustment values as DISCOUNTS (a positive
   * value lowers the price; verified on p16 2026-11-27: +10 Percentage priced 1,049 at 944.10), so this is priceChange negated.
   * For Override it is the price itself. */
  adjustmentValue: number;
  /** Plain-language explanation, e.g. "Storage SSD 256GB +10% · Memory RAM 16GB +2,000". */
  description: string;
  /** True when percent and amount rules both apply: stored as an amount computed on the reference list price. */
  approximate: boolean;
}

export interface FlagChange { attributeName: string; definitionId: string | null; productAttributeDefinitionId: string | null; to: boolean }

export interface NativePlan {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  flagChanges: FlagChange[];
  rows: NativeRow[];
  combinationsChecked: number;
  referenceListPrice: number | null;
}

export const MAX_NATIVE_ROWS = 200;

/** The distinct values a version's "is" / "is one of" conditions name for an attribute, in first-seen order. */
function ruleValuesFor(version: ProcedureVersion, a: NativeAttributeInput): string[] {
  const out: string[] = [];
  for (const r of version.rules) for (const c of r.conditions) {
    if (c.kind !== "attribute" || c.operator === "neq") continue;
    const same = (c.attributeDefinitionId && a.definitionId && c.attributeDefinitionId.slice(0, 15) === a.definitionId.slice(0, 15)) || c.attributeName.toLowerCase() === a.name.toLowerCase();
    if (!same) continue;
    for (const v of c.values) if (v.trim() && !out.includes(v)) out.push(v);
  }
  return out;
}
const MAX_COMBINATIONS = 5000;

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
const fmt = (x: number) => (Number.isInteger(x) ? String(x) : String(round(x, 4)));

/** The combined native adjustment for one combination, from the engine's applied components. */
export function combineComponents(applied: BreakdownComponent[], mode: ProcedureVersion["calculationMode"], base: number, adjustedUnitPrice: number): { type: "Percentage" | "Amount" | "Override"; value: number; approximate: boolean } | null {
  if (!applied.length) return null;
  if (applied.some(c => c.adjustment.method === "override")) {
    // Sequential/priority: once an override applies, the final price no longer depends on the list price, so it's an exact
    // Salesforce Override (the value is the price). Additive mixes it with base-relative changes: an amount at the list price.
    if (mode !== "additive") return { type: "Override", value: round(adjustedUnitPrice, 2), approximate: false };
    const value = round(adjustedUnitPrice - base, 2);
    return Math.abs(value) < 1e-9 ? null : { type: "Amount", value, approximate: true };
  }
  const sign = (c: BreakdownComponent) => (c.adjustment.direction === "discount" ? -1 : 1) * c.adjustment.value;
  if (applied.every(c => c.adjustment.method === "percent")) {
    // Exact and independent of the base price. Sequential compounds; additive sums; priority has one component.
    const value = mode === "sequential" ? (applied.reduce((p, c) => p * (1 + sign(c) / 100), 1) - 1) * 100 : applied.reduce((t, c) => t + sign(c), 0);
    return Math.abs(value) < 1e-9 ? null : { type: "Percentage", value: round(value, 6), approximate: false };
  }
  if (applied.every(c => c.adjustment.method === "amount")) {
    const value = applied.reduce((t, c) => t + sign(c), 0);
    return Math.abs(value) < 1e-9 ? null : { type: "Amount", value: round(value, 2), approximate: false };
  }
  const value = round(adjustedUnitPrice - base, 2);
  return Math.abs(value) < 1e-9 ? null : { type: "Amount", value, approximate: true };
}

export function planNativePublish(input: { version: ProcedureVersion; attributes: NativeAttributeInput[]; referenceListPrice: number | null }): NativePlan {
  const { version, attributes } = input;
  const blockers: string[] = [];
  const warnings: string[] = [];

  const quantityRules = version.rules.filter(r => r.conditions.some(c => c.kind === "quantity"));
  if (quantityRules.length) blockers.push(`Salesforce attribute adjustments can't check quantity. These rules use a quantity condition: ${quantityRules.map(r => r.label).join("; ")}. Remove the quantity condition or keep this procedure app-only.`);

  // The attributes the rules use, resolved against the product.
  const used = new Map<string, NativeAttributeInput>();
  const freeEntry: string[] = [];
  for (const r of version.rules) for (const c of r.conditions) {
    if (c.kind !== "attribute") continue;
    const a = attributes.find(x => (c.attributeDefinitionId && x.definitionId && x.definitionId.slice(0, 15) === c.attributeDefinitionId.slice(0, 15)) || x.name.toLowerCase() === c.attributeName.toLowerCase());
    if (!a) { blockers.push(`The attribute "${c.attributeName}" is no longer on the product.`); continue; }
    if (!a.definitionId) { blockers.push(`The attribute "${a.name}" has no Salesforce attribute definition Id.`); continue; }
    if (used.has(a.definitionId)) continue;
    if (a.values.length) { used.set(a.definitionId, a); continue; }
    // Text, number, currency, percent, date and date/time attributes have no fixed value list: the values are what the
    // seller types. Salesforce can only match exact values, so rows are made for the values the rules name.
    const named = ruleValuesFor(version, a);
    if (!named.length) { blockers.push(`"${a.name}" has no fixed list of values, and the rules don't name a value for it (only "is not"), so there is no value to publish.`); continue; }
    used.set(a.definitionId, { ...a, values: named });
    freeEntry.push(`${a.name} (${named.join(", ")})`);
  }
  const usedAttrs = [...used.values()].sort((x, y) => x.name.localeCompare(y.name));
  if (!usedAttrs.length && !blockers.length) blockers.push("This version has no attribute conditions, so there is nothing to publish.");

  // Price-impacting flags: exactly the used attributes.
  const flagChanges: FlagChange[] = [];
  for (const a of attributes) {
    const want = !!a.definitionId && used.has(a.definitionId);
    if (a.isPriceImpacting === want) continue;
    if (!a.productAttributeDefinitionId) {
      blockers.push(`"${a.name}" is inherited from the product classification, so its price-impacting flag can't be changed for this product alone. Add it to the product directly in the Products module first.`);
      continue;
    }
    flagChanges.push({ attributeName: a.name, definitionId: a.definitionId, productAttributeDefinitionId: a.productAttributeDefinitionId, to: want });
  }

  const combos = usedAttrs.reduce((n, a) => n * a.values.length, 1);
  if (combos > MAX_COMBINATIONS) blockers.push(`The rules' attributes have ${combos} value combinations, more than ${MAX_COMBINATIONS} can be checked.`);
  if (blockers.length) return { ok: false, blockers, warnings, flagChanges, rows: [], combinationsChecked: 0, referenceListPrice: input.referenceListPrice };

  // Percent-only rules don't need a price; mixed ones are computed on the reference list price.
  const base = input.referenceListPrice ?? 100;
  const rows: NativeRow[] = [];
  let approximate = 0;
  const walk = (i: number, picked: NativeSelection[]) => {
    if (i === usedAttrs.length) {
      const attributesById: Record<string, string> = {};
      const attributesByName: Record<string, string> = {};
      for (const p of picked) { attributesById[p.definitionId] = p.value; attributesByName[p.attributeName.toLowerCase()] = p.value; }
      const b = calculate({ expressionSet: version.expressionSet, lookupTables: version.lookupTables, calculationMode: version.calculationMode, ctx: { basePrice: base, quantity: 1, quoteQuantity: 1, lineDiscountPercent: 0, attributesById, attributesByName } });
      const applied = b.components.filter(c => c.applied);
      const combined = combineComponents(applied, version.calculationMode, b.basePrice, b.adjustedUnitPrice);
      if (!combined) return;
      if (combined.approximate) approximate++;
      if (b.adjustedUnitPrice < 0) warnings.push(`${picked.map(p => p.value).join(" + ")} takes the price below zero.`);
      rows.push({
        key: picked.map(p => `${p.definitionId.slice(0, 15)}=${p.value}`).join("|"),
        selections: picked,
        adjustmentType: combined.type,
        priceChange: combined.value,
        adjustmentValue: combined.type === "Override" ? combined.value : combined.value === 0 ? 0 : -combined.value,
        description: applied.map(c => c.adjustment.method === "override" ? `${c.label} = ${fmt(c.adjustment.value)}` : `${c.label} ${c.adjustment.direction === "discount" ? "-" : "+"}${fmt(c.adjustment.value)}${c.adjustment.method === "percent" ? "%" : ""}`).join(" · "),
        approximate: combined.approximate,
      });
      return;
    }
    const a = usedAttrs[i];
    for (const v of a.values) walk(i + 1, [...picked, { attributeName: a.name, definitionId: a.definitionId!, value: v }]);
  };
  walk(0, []);

  if (!rows.length) blockers.push("No attribute combination changes the price, so there is nothing to publish.");
  if (rows.length > MAX_NATIVE_ROWS) blockers.push(`This would need ${rows.length} Salesforce adjustment rows (limit ${MAX_NATIVE_ROWS}). Narrow the rules or split the procedure.`);
  if (approximate) {
    if (input.referenceListPrice === null) blockers.push("Some combinations mix percent and amount adjustments, which need the product's list price, and none was found.");
    else warnings.push(`${approximate} combination(s) mix percent and amount adjustments. Salesforce can store only one type per row, so they are stored as a fixed amount computed on the list price ${input.referenceListPrice}. They are exact only at that list price.`);
  }
  if (freeEntry.length) warnings.push(`${freeEntry.join("; ")} ${freeEntry.length === 1 ? "has" : "have"} no fixed list of values, so Salesforce adjustments are made only for the values the rules name. Salesforce matches all price-impacting attributes together, so a quote line with any other typed value gets no Salesforce adjustment at all (the list price), even when other rules apply. The app's own pricing still applies every rule.`);
  if (flagChanges.some(f => !f.to)) warnings.push(`Salesforce matches attribute adjustments on all price-impacting attributes together, so ${flagChanges.filter(f => !f.to).map(f => f.attributeName).join(", ")} will stop being price-impacting for this product.`);

  return { ok: blockers.length === 0, blockers, warnings, flagChanges, rows, combinationsChecked: combos, referenceListPrice: input.referenceListPrice };
}
