import Stripe from "stripe";

/**
 * The Stripe client, server side only. STRIPE_SECRET_KEY comes from the environment (.env.local locally; Secrets
 * Manager in AWS) and never reaches the browser. Returns null when it isn't set, so callers can show a clear
 * "payments aren't set up" page instead of failing.
 *
 * The API version is the one this SDK release is pinned to; upgrading the `stripe` package is how it moves.
 */
let client: Stripe | null = null;

export function getStripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) return null;
  client ??= new Stripe(key, { appInfo: { name: "OmniCloud RCA Accelerator" } });
  return client;
}
