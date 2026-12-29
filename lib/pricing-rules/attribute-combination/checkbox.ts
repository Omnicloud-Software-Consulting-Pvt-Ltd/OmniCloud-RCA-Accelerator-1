/**
 * Checkbox (boolean) attributes. Salesforce stores a checkbox attribute's value on quote/order lines as the text "true" or
 * "false" (verified on p16: OrderItemAttribute "Wireless" = "false"), and a checkbox has no picklist, so the shared
 * attribute discovery finds no real values for it. Here a checkbox always has exactly those two values, shown as
 * Checked / Unchecked, and the usual ways of saying them in a prompt ("is checked", "ticked", "yes", "off") map to them.
 * Pure, so it is unit-tested.
 */
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";

export const isCheckboxType = (dataType: string | null | undefined): boolean => /^(checkbox|boolean|bool)$/i.test((dataType ?? "").trim());

export const CHECKBOX_VALUES = [
  { value: "true", label: "Checked" },
  { value: "false", label: "Unchecked" },
] as const;

const TRUE_WORDS = /^(true|checked|check|ticked|tick|selected|select|yes|y|on|enabled|enable|1)$/i;
const FALSE_WORDS = /^(false|unchecked|uncheck|not\s+checked|unticked|not\s+ticked|unselected|not\s+selected|no|n|off|disabled|disable|0)$/i;

/** The stored value ("true"/"false") a typed checkbox value means, or null when it isn't a checkbox word. */
export function checkboxValueFor(entered: string): "true" | "false" | null {
  const s = entered.trim().replace(/\s+/g, " ");
  if (TRUE_WORDS.test(s)) return "true";
  if (FALSE_WORDS.test(s)) return "false";
  return null;
}

/** "true"/"false" → "Checked"/"Unchecked" for display; anything else unchanged. */
export function checkboxLabel(value: string): string {
  return value === "true" ? "Checked" : value === "false" ? "Unchecked" : value;
}

export type ConditionValueFields =
  | { BooleanValue: "True" | "False" }
  | { StringValue: string }
  | { DoubleValue: number }
  | { DateValue: string }
  | { DateTimeValue: string };

/**
 * The value field of a Salesforce AttributeAdjustmentCondition. Salesforce requires the field that matches the attribute's
 * data type ("Select the same data type as the attribute definition's data type", p16 2026-12-01): a checkbox uses the
 * BooleanValue picklist ("True"/"False"); number, currency and percent use DoubleValue; date uses DateValue; date/time
 * uses DateTimeValue; text and picklist attributes use StringValue. A value that doesn't parse as its type stays text,
 * so Salesforce reports the mismatch instead of the app guessing.
 */
export function conditionValueFields(dataType: string | null | undefined, value: string): ConditionValueFields {
  const t = (dataType ?? "").trim().toLowerCase();
  if (isCheckboxType(t)) return { BooleanValue: (checkboxValueFor(value) ?? value) === "true" ? "True" : "False" };
  const v = value.trim();
  if (t === "number" || t === "currency" || t === "percent") {
    const n = Number(v.replace(/[,%]/g, ""));
    if (v && Number.isFinite(n)) return { DoubleValue: n };
  }
  if (t === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return { DateValue: v };
  if (t === "datetime" && !Number.isNaN(Date.parse(v))) return { DateTimeValue: new Date(v).toISOString() };
  return { StringValue: value };
}

/** Gives every checkbox attribute exactly its two real values (whatever discovery returned for it is not a value list). */
export function normalizeCheckboxAttributes<T extends DiscoveredAttribute>(attributes: T[]): T[] {
  return attributes.map(a => (isCheckboxType(a.dataType) ? { ...a, values: CHECKBOX_VALUES.map(v => ({ ...v })) } : a));
}

/** Text, number, currency, percent, date and date/time attributes: the seller types the value, so there is no value list. */
export const isFreeEntryType = (dataType: string | null | undefined): boolean => /^(text|number|currency|percent|date|datetime)$/i.test((dataType ?? "").trim());

/**
 * Gives every checkbox attribute exactly its two real values, and every free-entry attribute (text, number, date…) none.
 * Whatever the shared discovery returned for those isn't a value list: once attribute adjustments exist, its generic
 * fallback reads the attribute's child records (e.g. AttributeAdjustmentCondition rows) as values (p16 2026-12-01).
 */
export function normalizeAttributeValues<T extends DiscoveredAttribute>(attributes: T[]): T[] {
  return normalizeCheckboxAttributes(attributes).map(a => (isFreeEntryType(a.dataType) ? { ...a, values: [] } : a));
}
