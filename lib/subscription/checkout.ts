import type Stripe from "stripe";
import { TRIAL_DAYS, type PlanKey } from "./plans";

/** Where /signup sends a new customer after sign-in: the route that hands them to Stripe Checkout. */
export const CHECKOUT_PATH = "/billing/checkout";
export const CHECKOUT_SUCCESS_PATH = "/billing/success";

/** Who is buying, as sent to Stripe: the company when there's a database (always in production), else the user. */
export function buyerRef(session: { companyId?: string; userSub: string }): string {
  return session.companyId ?? session.userSub;
}

export class CheckoutError extends Error {
  constructor(
    public readonly code: "PRICE_NOT_FOUND",
    message: string,
  ) {
    super(message);
  }
}

// Stripe rejects addresses it considers invalid (e.g. the dev-bypass user's developer@localhost); leave those out
// and let the customer type their email on the Checkout page instead.
const LOOKS_LIKE_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Creates a Stripe Checkout Session (subscription mode) for one plan and returns the hosted page URL.
 *
 * The price is found by its lookup key (same as the plan key), so prices can be replaced in Stripe without a code
 * change. The buyer reference (the company ID when there is a database, else the user's sub) travels as
 * client_reference_id and in metadata, so the webhook can tie the subscription back to the company.
 *
 * With `customerId` (the company's Stripe customer, see ensureStripeCustomer) every purchase lands on the same
 * customer; the address and name entered at Checkout are saved onto it. Without one, Checkout creates a customer.
 */
export async function createCheckoutSession(
  stripe: Stripe,
  p: { plan: PlanKey; buyerRef: string; companyId?: string; customerId?: string; userSub: string; email: string; appUrl: string; cancelUrl: string },
): Promise<string> {
  const prices = await stripe.prices.list({ lookup_keys: [p.plan], active: true, limit: 1 });
  const price = prices.data[0];
  if (!price) throw new CheckoutError("PRICE_NOT_FOUND", `No active Stripe price has the lookup key "${p.plan}".`);

  const metadata: Record<string, string> = { plan: p.plan, user_sub: p.userSub, ...(p.companyId ? { company_id: p.companyId } : {}) };
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: price.id, quantity: 1 }],
    client_reference_id: p.buyerRef,
    ...(p.customerId
      ? { customer: p.customerId, customer_update: { address: "auto", name: "auto" } }
      : { customer_email: LOOKS_LIKE_EMAIL.test(p.email) ? p.email : undefined }),
    metadata,
    subscription_data: { metadata, ...(TRIAL_DAYS ? { trial_period_days: TRIAL_DAYS } : {}) },
    billing_address_collection: "required",
    allow_promotion_codes: true,
    success_url: `${p.appUrl}${CHECKOUT_SUCCESS_PATH}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: p.cancelUrl,
  });
  if (!session.url) throw new Error("Stripe created the Checkout Session but returned no URL.");
  return session.url;
}
