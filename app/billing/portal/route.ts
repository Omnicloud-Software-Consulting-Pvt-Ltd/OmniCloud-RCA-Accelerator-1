import type { NextRequest } from "next/server";
import { readAuthConfig } from "@/lib/auth/server/config";
import { DEFAULT_AFTER_LOGIN } from "@/lib/auth/server/loginTransaction";
import { authErrorPage, getAppSession, redirectTo } from "@/lib/auth/server/session";
import { getPool } from "@/lib/db/pool";
import { getStripe } from "@/lib/stripe/server";

/**
 * GET /billing/portal — opens Stripe's customer portal for the signed-in user's company: change plan, update the
 * card, download invoices, cancel. Also where /billing/checkout sends a company that already has a plan.
 * A company without a Stripe customer yet (never bought) → the dashboard.
 */
export async function GET(req: NextRequest) {
  const result = readAuthConfig();
  if (!result.ok) return authErrorPage("Sign-in isn't set up yet", result.problems, 503);
  const config = result.config;

  const session = await getAppSession(req, config.sessionKey);
  if (!session) return redirectTo(new URL(`/login?returnTo=${encodeURIComponent("/billing/portal")}`, config.appUrl));

  const stripe = getStripe();
  const pool = getPool();
  if (!stripe || !pool) return authErrorPage("Billing isn't set up yet", "Stripe or the database isn't configured on the server.", 503, config);
  if (!session.companyId) return redirectTo(new URL(DEFAULT_AFTER_LOGIN, config.appUrl));

  const { rows } = await pool.query<{ stripe_customer_id: string | null }>("SELECT stripe_customer_id FROM companies WHERE id = $1", [session.companyId]);
  const customer = rows[0]?.stripe_customer_id;
  if (!customer) return redirectTo(new URL(DEFAULT_AFTER_LOGIN, config.appUrl));

  try {
    const portal = await stripe.billingPortal.sessions.create({ customer, return_url: `${config.appUrl}${DEFAULT_AFTER_LOGIN}` });
    return redirectTo(portal.url);
  } catch (err) {
    console.error("[billing] opening the customer portal failed", { message: err instanceof Error ? err.message : String(err) });
    return authErrorPage("We couldn't open your billing page", "Please try again, and contact OmniCloud support if it keeps happening.", 502, config);
  }
}
