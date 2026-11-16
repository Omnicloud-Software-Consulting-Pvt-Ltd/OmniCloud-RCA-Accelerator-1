import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { AuthConfig } from "./config";
import { APP_SESSION_COOKIE, appSessionCookieOptions, readSessionCookie, sealSessionCookie } from "./sessionCookie";
import { getSessionStore, type AppSessionRecord, type SessionStore } from "./sessionStore";

/**
 * The app session as route handlers see it: cookie (session ID) → server-side record. proxy.ts already turned away
 * requests without a valid cookie; this also checks the record still exists (it's removed on sign-out).
 */
export async function getAppSession(req: NextRequest, key: Buffer, store: SessionStore = getSessionStore(), now = Date.now()): Promise<AppSessionRecord | null> {
  return getAppSessionFromCookie(req.cookies.get(APP_SESSION_COOKIE)?.value, key, store, now);
}

/** The same check from a raw cookie value (server components read cookies through next/headers, not a request). */
export async function getAppSessionFromCookie(raw: string | undefined, key: Buffer, store: SessionStore = getSessionStore(), now = Date.now()): Promise<AppSessionRecord | null> {
  const cookie = readSessionCookie(raw, key, now);
  if (!cookie) return null;
  const record = await store.get(cookie.sid);
  if (!record) return null;
  await store.update(record.id, { lastSeenAt: now });
  return { ...record, lastSeenAt: now };
}

export type NewSession = Omit<AppSessionRecord, "id" | "createdAt" | "lastSeenAt">;

/** Creates the server-side record and sets the session cookie on `res`. */
export async function startAppSession<T extends NextResponse>(res: T, user: NewSession, key: Buffer, store: SessionStore = getSessionStore(), now = Date.now()): Promise<T> {
  const id = randomBytes(32).toString("base64url");
  await store.create({ ...user, id, createdAt: now, lastSeenAt: now });
  res.cookies.set(APP_SESSION_COOKIE, sealSessionCookie(id, key, now).value, appSessionCookieOptions());
  return res;
}

/** Removes the server-side record (if the cookie still identifies one) and clears the cookie on `res`. */
export async function endAppSession<T extends NextResponse>(req: NextRequest, res: T, key: Buffer | null, store: SessionStore = getSessionStore()): Promise<T> {
  if (key) {
    // An expired cookie still names a record worth deleting, so read it without the expiry check.
    const cookie = readSessionCookie(req.cookies.get(APP_SESSION_COOKIE)?.value, key, 0);
    if (cookie) await store.delete(cookie.sid);
  }
  res.cookies.set(APP_SESSION_COOKIE, "", appSessionCookieOptions(0));
  return res;
}

/** The fixed local user for AUTH_DEV_BYPASS (development only). */
export const DEV_BYPASS_USER: NewSession = { userSub: "dev-local", email: "developer@localhost", name: "Local developer", provider: "dev" };

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A plain page for sign-in problems (the login screens themselves are Cognito's). Never includes secrets or token contents. */
export function authErrorPage(title: string, detail: string | string[], status: number, config?: Pick<AuthConfig, "websiteUrl"> | null): NextResponse {
  const items = Array.isArray(detail) ? `<ul>${detail.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>` : `<p>${escapeHtml(detail)}</p>`;
  const website = config?.websiteUrl ? ` · <a href="${escapeHtml(config.websiteUrl)}">Back to the website</a>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#F5F8FF;color:#1E2430;margin:0;padding:48px 16px}main{max-width:560px;margin:0 auto;background:#fff;border:1px solid #D8DFE8;border-radius:8px;padding:28px}h1{font-size:20px;margin:0 0 12px;color:#12305B}li,p{line-height:1.5}a{color:#0E7C86}@media (prefers-color-scheme:dark){body{background:#000508;color:#E6EAF0}main{background:#0B1420;border-color:#1E2A3A}h1{color:#9FC3FF}a{color:#5FD3DA}}</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${items}<p><a href="/login">Try signing in again</a>${website}</p></main></body></html>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export function redirectTo(url: string | URL): NextResponse {
  const res = NextResponse.redirect(url, 303);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
