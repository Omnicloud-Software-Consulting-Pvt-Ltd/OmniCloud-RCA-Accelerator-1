import type { ProductAttribute } from "@/lib/quotes/types";

/**
 * True when the seller has a real choice to make: a picklist attribute with more than one value. Such a product must open the
 * configurator even though nothing is REQUIRED — otherwise its optional attributes silently take their defaults and the seller can
 * never pick (p15 2026-11-26, quote 00000051). Text / single-value attributes don't force the dialog.
 */
export function hasChoosableAttributes(attributes: ProductAttribute[] | null | undefined): boolean {
  return (attributes ?? []).some(a => (a.options?.length ?? 0) > 1);
}
