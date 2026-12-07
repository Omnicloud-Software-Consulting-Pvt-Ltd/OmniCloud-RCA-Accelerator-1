import type { NextRequest } from "next/server";
import { accountForSession } from "@/lib/accounts/server/accounts";
import { readAuthConfig } from "@/lib/auth/server/config";
import { CognitoError, callbackUrl, cognitoJwks, exchangeCode, verifyIdToken } from "@/lib/auth/server/cognito";
import { LOGIN_TX_COOKIE, loginTxCookieOptions, readLoginTransaction, stateMatches } from "@/lib/auth/server/loginTransaction";
import { authErrorPage, redirectTo, startAppSession } from "@/lib/auth/server/session";

/** Cognito's own error codes that mean "the user backed out", not a fault. */
const USER_CANCELLED = new Set(["access_denied"]);

/**
 * GET /auth/callback — Cognito returns here after login or sign-up. Checks the state against this browser's sign-in
 * transaction, exchanges the code (with the PKCE verifier) for an ID token, verifies it, and starts the app session.
 *
 * Finds or creates the user (and, on their first sign-in, their company with them as Owner) when a database is
 * configured. A sign-up from a plan card has `returnTo` = /billing/checkout, which goes on to Stripe Checkout.
 */
export async function GET(req: NextRequest) {
  const result = readAuthConfig();
  if (!result.ok) return authErrorPage("Sign-in isn't set up yet", result.problems, 503);
  const config = result.config;
  if (config.mode !== "cognito" || !config.cognito) return redirectTo(new URL("/login", config.appUrl));
  const cognito = config.cognito;

  const q = req.nextUrl.searchParams;
  const tx = readLoginTransaction(req.cookies.get(LOGIN_TX_COOKIE)?.value, config.sessionKey);
  const fail = (title: string, detail: string, status: number) => {
    const res = authErrorPage(title, detail, status, config);
    res.cookies.set(LOGIN_TX_COOKIE, "", loginTxCookieOptions(0));
    return res;
  };

  const error = q.get("error");
  if (error) {
    if (USER_CANCELLED.has(error)) return fail("Sign-in cancelled", "You cancelled the sign-in. You can start again whenever you're ready.", 400);
    console.warn("[auth] Cognito returned an error to the callback", { error });
    return fail("Sign-in didn't complete", "The login service reported a problem. Please try again.", 400);
  }
  if (!tx) return fail("Sign-in expired", "The sign-in took too long or was started in another browser. Please try again.", 400);
  if (!stateMatches(tx.state, q.get("state"))) return fail("Sign-in couldn't be verified", "This sign-in response doesn't match the sign-in started in this browser. Please try again.", 400);
  const code = q.get("code");
  if (!code) return fail("Sign-in didn't complete", "The login service didn't return a sign-in code. Please try again.", 400);

  try {
    const idToken = await exchangeCode(cognito, { code, verifier: tx.verifier, redirectUri: callbackUrl(config.appUrl) });
    const user = await verifyIdToken(idToken, { issuer: cognito.issuer, clientId: cognito.clientId, nonce: tx.nonce, jwks: cognitoJwks(cognito.issuer) });
    const signedIn = { userSub: user.sub, email: user.email, name: user.name, provider: "cognito" as const };
    const account = await accountForSession(signedIn);
    const res = redirectTo(new URL(tx.returnTo, config.appUrl));
    res.cookies.set(LOGIN_TX_COOKIE, "", loginTxCookieOptions(0));
    return startAppSession(res, { ...signedIn, ...account, pendingPlan: tx.plan }, config.sessionKey);
  } catch (err) {
    const code = err instanceof CognitoError ? err.code : "UNEXPECTED";
    console.error("[auth] sign-in callback failed", { code, message: err instanceof Error ? err.message : String(err) });
    return fail("Sign-in didn't complete", "We couldn't complete your sign-in. Please try again, and contact OmniCloud support if it keeps happening.", 502);
  }
}
