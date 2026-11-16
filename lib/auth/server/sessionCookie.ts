import { seal, unseal } from "@/lib/contracts/docusign/crypto";

/**
 * The app session cookie: encrypted (AES-256-GCM), httpOnly, and holding only a session ID and its expiry. Everything
 * else about the session lives on the server (sessionStore.ts). The sealed expiry gives the 8-hour sliding window:
 * proxy.ts re-issues the cookie with a fresh expiry as the user keeps working.
 *
 * Pure functions with no shared state, so proxy.ts can use them (Next.js proxy must not rely on shared modules or globals).
 */

export const APP_SESSION_COOKIE = "rca_session";
export const SESSION_IDLE_SECONDS = 8 * 60 * 60;
/** Re-issue the cookie only when at least this much of the window has been used, not on every request. */
export const SESSION_REFRESH_AFTER_SECONDS = 5 * 60;

const PURPOSE = "app-session-v1";

export interface SessionCookieData {
  sid: string;
  /** Expiry, epoch milliseconds. */
  exp: number;
}

export function sealSessionCookie(sid: string, key: Buffer, now = Date.now()): { value: string; data: SessionCookieData } {
  const data: SessionCookieData = { sid, exp: now + SESSION_IDLE_SECONDS * 1000 };
  return { value: seal(data, key, PURPOSE), data };
}

/** Null when missing, tampered with, sealed with another key, or expired. */
export function readSessionCookie(raw: string | undefined, key: Buffer, now = Date.now()): SessionCookieData | null {
  const data = unseal<SessionCookieData>(raw, key, PURPOSE);
  if (!data || typeof data.sid !== "string" || !data.sid || typeof data.exp !== "number") return null;
  return data.exp > now ? data : null;
}

export function shouldRefreshSessionCookie(data: SessionCookieData, now = Date.now()): boolean {
  return data.exp - now < (SESSION_IDLE_SECONDS - SESSION_REFRESH_AFTER_SECONDS) * 1000;
}

export function appSessionCookieOptions(maxAge = SESSION_IDLE_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax: sent when the user arrives from the website or returns from Cognito (top-level navigations), never on cross-site POSTs.
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}
