/**
 * The subscription plans the company website sells. The website's "Start free trial" buttons link to
 * `/signup?plan=<key>` with one of these six keys, and the same keys are the Stripe price `lookup_key`s.
 *
 * Prices, trial length and seat counts are NOT decided yet. When they are, they go in this file (one config,
 * clearly marked) — never scattered across components.
 */
export const PLAN_KEYS = [
  "rca_monthly",
  "rca_yearly",
  "rcb_monthly",
  "rcb_yearly",
  "bundle_monthly",
  "bundle_yearly",
] as const;

export type PlanKey = (typeof PLAN_KEYS)[number];

const PLAN_KEY_SET: ReadonlySet<string> = new Set(PLAN_KEYS);

export function isPlanKey(value: unknown): value is PlanKey {
  return typeof value === "string" && PLAN_KEY_SET.has(value);
}
