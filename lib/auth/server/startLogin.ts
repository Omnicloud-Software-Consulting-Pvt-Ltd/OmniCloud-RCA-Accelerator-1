import type { NextRequest, NextResponse } from "next/server";
import { accountForSession } from "@/lib/accounts/server/accounts";
import type { PlanKey } from "@/lib/subscription/plans";
import { readAuthConfig } from "./config";
import { buildCognitoUrl, callbackUrl } from "./cognito";
import { LOGIN_TX_COOKIE, loginTxCookieOptions, newLoginTransaction, sealLoginTransaction } from "./loginTransaction";
import { DEV_BYPASS_USER, authErrorPage, getAppSession, redirectTo, startAppSession } from "./session";
import { getSessionStore } from "./sessionStore";

/**
 * Shared by /login and /signup: already signed in → straight on; otherwise send the browser to Cognito's login or
 * sign-up page with a fresh sign-in transaction.
 */
export async function startLogin(
  req: NextRequest,
  p: { screen: "login" | "signup"; plan?: PlanKey; returnTo: string },
): Promise<NextResponse> {
  const result = readAuthConfig();
  if (!result.ok) return authErrorPage("Sign-in isn't set up yet", result.problems, 503);
  const config = result.config;
  const store = getSessionStore();

  const existing = await getAppSession(req, config.sessionKey, store);
  if (existing) {
    // A signed-in user arriving from a plan card goes on to Checkout (returnTo is /billing/checkout for /signup).
    // TODO(Phase 3): send them to the dashboard / billing portal instead if their company already has a plan.
    if (p.plan) await store.update(existing.id, { pendingPlan: p.plan });
    return redirectTo(new URL(p.returnTo, config.appUrl));
  }

  if (config.mode === "dev-bypass") {
    const account = await accountForSession(DEV_BYPASS_USER);
    return startAppSession(redirectTo(new URL(p.returnTo, config.appUrl)), { ...DEV_BYPASS_USER, ...account, pendingPlan: p.plan }, config.sessionKey, store);
  }

  const cognito = config.cognito!;
  const tx = newLoginTransaction({ plan: p.plan, returnTo: p.returnTo });
  const res = redirectTo(
    buildCognitoUrl(cognito, { screen: p.screen, redirectUri: callbackUrl(config.appUrl), state: tx.state, challenge: tx.challenge, nonce: tx.nonce }),
  );
  res.cookies.set(LOGIN_TX_COOKIE, sealLoginTransaction(tx, config.sessionKey), loginTxCookieOptions());
  return res;
}
