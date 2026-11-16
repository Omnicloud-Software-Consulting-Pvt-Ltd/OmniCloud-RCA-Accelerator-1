import { randomBytes, timingSafeEqual } from "node:crypto";
import { pkceChallenge, seal, unseal } from "@/lib/contracts/docusign/crypto";
import { isPlanKey, type PlanKey } from "@/lib/subscription/plans";

/**
 * One sign-in attempt, kept in a short-lived encrypted httpOnly cookie between /login (or /signup) and /auth/callback:
 * a random `state` (so a callback started in another browser is refused), the PKCE verifier, the OIDC nonce, the plan
 * picked on the website, and where to go afterwards.
 */

export const LOGIN_TX_COOKIE = "rca_login_tx";
export const LOGIN_TX_MAX_AGE = 15 * 60;
export const LOGIN_TX_PATH = "/auth";
const PURPOSE = "app-login-tx-v1";

export interface LoginTransaction {
  state: string;
  verifier: string;
  nonce: string;
  plan?: PlanKey;
  returnTo: string;
  createdAt: number;
}

export function newLoginTransaction(p: { plan?: PlanKey; returnTo: string }, now = Date.now()): LoginTransaction & { challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return {
    state: randomBytes(24).toString("base64url"),
    verifier,
    challenge: pkceChallenge(verifier),
    nonce: randomBytes(24).toString("base64url"),
    plan: p.plan,
    returnTo: p.returnTo,
    createdAt: now,
  };
}

export function sealLoginTransaction(tx: LoginTransaction, key: Buffer): string {
  const { state, verifier, nonce, plan, returnTo, createdAt } = tx;
  return seal({ state, verifier, nonce, plan, returnTo, createdAt }, key, PURPOSE);
}

export function readLoginTransaction(raw: string | undefined, key: Buffer, now = Date.now()): LoginTransaction | null {
  const tx = unseal<Partial<LoginTransaction>>(raw, key, PURPOSE);
  if (!tx || typeof tx.state !== "string" || typeof tx.verifier !== "string" || typeof tx.nonce !== "string" || typeof tx.createdAt !== "number") return null;
  if (now - tx.createdAt > LOGIN_TX_MAX_AGE * 1000) return null;
  return {
    state: tx.state,
    verifier: tx.verifier,
    nonce: tx.nonce,
    plan: isPlanKey(tx.plan) ? tx.plan : undefined,
    returnTo: safeReturnTo(tx.returnTo),
    createdAt: tx.createdAt,
  };
}

export function stateMatches(expected: string, received: string | null): boolean {
  if (!received) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function loginTxCookieOptions(maxAge = LOGIN_TX_MAX_AGE) {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: LOGIN_TX_PATH, maxAge };
}

export const DEFAULT_AFTER_LOGIN = "/dashboard";
const AUTH_PATHS = /^\/(login|signup|logout|auth)(\/|\?|$)/;

/** Only a path inside this app (never another site, never a login route), else the dashboard. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value.length > 512) return DEFAULT_AFTER_LOGIN;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\u0000-\u001f]/.test(value)) return DEFAULT_AFTER_LOGIN;
  if (AUTH_PATHS.test(value) || value.startsWith("/api/")) return DEFAULT_AFTER_LOGIN;
  return value;
}
