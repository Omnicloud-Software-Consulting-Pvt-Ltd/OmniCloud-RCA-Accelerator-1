/**
 * Reusable Volume Based Pricing: range pricing — EVERY unit on the line gets the rate of the band the line's total quantity
 * falls in (1–10 → 10% off, 11–20 → 20% off: a quantity of 15 prices all 15 units at 20% off). Quantities outside every
 * band stay at list price. Band rows, parsing and validation are shared with the tier card (tier-shared/tiers.ts).
 * Pure, so it is unit-tested.
 */
import { tierUnitPrice, type TierRow } from "@/lib/pricing-rules/tier-shared/tiers";
import type { SlabResult } from "@/lib/pricing-rules/tier-shared/tiers";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The band a quantity falls in (null when none). */
export function bandFor(quantity: number, bands: TierRow[]): TierRow | null {
  return bands.find(b => quantity >= b.from && (b.to === null || quantity <= b.to)) ?? null;
}

/** Range pricing, in the same shape as the tier card's slab result (one band row covering every unit). */
export function rangePrice(listPrice: number, quantity: number, bands: TierRow[]): SlabResult {
  const qty = Math.max(0, Math.floor(quantity));
  if (!qty) return { quantity: 0, listPrice, bands: [], total: 0, averageUnitPrice: 0 };
  const band = bandFor(qty, bands);
  const unitPrice = band ? tierUnitPrice(listPrice, band) : r2(listPrice);
  const total = r2(unitPrice * qty);
  return { quantity: qty, listPrice, bands: [{ from: 1, to: qty, units: qty, unitPrice, subtotal: total, tier: band }], total, averageUnitPrice: unitPrice };
}
