import type { NextRequest } from "next/server";
import { readAuthConfig, DEFAULT_WEBSITE_URL } from "@/lib/auth/server/config";
import { redirectTo } from "@/lib/auth/server/session";
import { startLogin } from "@/lib/auth/server/startLogin";
import { CHECKOUT_PATH } from "@/lib/subscription/checkout";
import { isPlanKey } from "@/lib/subscription/plans";

/**
 * GET /signup?plan=<lookup_key> — the website's "Start free trial" buttons land here. The plan must be one of the six
 * plan keys; it is kept through the Cognito round trip (in the sign-in transaction, then the session) for Checkout.
 * A missing or unknown plan goes back to the website's pricing page.
 */
export async function GET(req: NextRequest) {
  const plan = req.nextUrl.searchParams.get("plan");
  if (!isPlanKey(plan)) {
    const config = readAuthConfig();
    return redirectTo(`${config.ok ? config.config.websiteUrl : DEFAULT_WEBSITE_URL}/pricing`);
  }
  // After sign-in, /billing/checkout hands the customer to Stripe Checkout for `plan`.
  return startLogin(req, { screen: "signup", plan, returnTo: CHECKOUT_PATH });
}
