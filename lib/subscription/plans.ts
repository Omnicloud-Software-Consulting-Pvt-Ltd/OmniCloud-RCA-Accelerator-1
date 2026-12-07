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

/**
 * Free-trial length added at Stripe Checkout. TODO(confirm): not decided yet; null = no trial, the customer pays
 * straight away. Keep it in step with TRIAL_DAYS on the website (lib/rca-accelerator.ts).
 */
export const TRIAL_DAYS: number | null = null;

const PLAN_NAMES: Record<string, string> = { rca: "RCA", rcb: "RCB", bundle: "Bundle (RCA + RCB)" };

/** "bundle_monthly" → "Bundle (RCA + RCB), billed monthly", for pages the customer sees. */
export function planLabel(key: PlanKey): string {
  const [plan, interval] = key.split("_");
  return `${PLAN_NAMES[plan] ?? plan}, billed ${interval === "yearly" ? "yearly" : "monthly"}`;
}
