import type { NextRequest } from "next/server";
import { readAuthConfig, DEFAULT_WEBSITE_URL } from "@/lib/auth/server/config";
import { DEFAULT_AFTER_LOGIN } from "@/lib/auth/server/loginTransaction";
import { redirectTo } from "@/lib/auth/server/session";
import { startLogin } from "@/lib/auth/server/startLogin";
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
  // TODO(Stripe, Phase 3): after sign-up, go to Stripe Checkout for `plan` instead of the dashboard.
  return startLogin(req, { screen: "signup", plan, returnTo: DEFAULT_AFTER_LOGIN });
}
