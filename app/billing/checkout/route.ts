import type { NextRequest } from "next/server";
import { readAuthConfig } from "@/lib/auth/server/config";
import { DEFAULT_AFTER_LOGIN } from "@/lib/auth/server/loginTransaction";
import { authErrorPage, getAppSession, redirectTo } from "@/lib/auth/server/session";
import { getSessionStore } from "@/lib/auth/server/sessionStore";
import { getPool } from "@/lib/db/pool";
import { getStripe } from "@/lib/stripe/server";
import { CheckoutError, buyerRef, createCheckoutSession } from "@/lib/subscription/checkout";
import { ensureStripeCustomer, liveSubscription } from "@/lib/subscription/server/billing";

/**
 * GET /billing/checkout — where /signup sends a new customer once they're signed in. Takes the plan they picked on
 * the website (kept on the session) and redirects to Stripe's hosted Checkout page. Card details are entered on
 * Stripe's page, never in this app.
 *
 * - Signed in but no plan picked → the dashboard. (proxy.ts has already sent signed-out visitors to /login.)
 * - The company already has a live plan → Stripe's customer portal to change it, instead of buying a second one.
 * - Otherwise Checkout, on the company's one Stripe customer (created the first time).
 */
export async function GET(req: NextRequest) {
  const result = readAuthConfig();
  if (!result.ok) return authErrorPage("Sign-in isn't set up yet", result.problems, 503);
  const config = result.config;

  const session = await getAppSession(req, config.sessionKey);
  if (!session) return redirectTo(new URL(`/login?returnTo=${encodeURIComponent("/billing/checkout")}`, config.appUrl));
  if (!session.pendingPlan) return redirectTo(new URL(DEFAULT_AFTER_LOGIN, config.appUrl));

  const stripe = getStripe();
  if (!stripe) return authErrorPage("Payments aren't set up yet", "STRIPE_SECRET_KEY is missing on the server.", 503, config);
  const pool = getPool();

  try {
    let customerId: string | undefined;
    if (pool && session.companyId) {
      if (await liveSubscription(pool, session.companyId)) {
        await getSessionStore().update(session.id, { pendingPlan: undefined });
        return redirectTo(new URL("/billing/portal", config.appUrl));
      }
      customerId = await ensureStripeCustomer(stripe, pool, { companyId: session.companyId, email: session.email });
    }

    const url = await createCheckoutSession(stripe, {
      plan: session.pendingPlan,
      buyerRef: buyerRef(session),
      companyId: session.companyId,
      customerId,
      userSub: session.userSub,
      email: session.email,
      appUrl: config.appUrl,
      cancelUrl: `${config.websiteUrl}/pricing`,
    });
    return redirectTo(url);
  } catch (err) {
    const known = err instanceof CheckoutError;
    console.error("[billing] creating the Checkout Session failed", {
      plan: session.pendingPlan,
      code: known ? err.code : "UNEXPECTED",
      message: err instanceof Error ? err.message : String(err),
    });
    return authErrorPage(
      "We couldn't open the payment page",
      known
        ? "This plan isn't available to buy right now. Please contact OmniCloud support."
        : "Something went wrong starting your payment. Please try again, and contact OmniCloud support if it keeps happening.",
      502,
      config,
    );
  }
}
