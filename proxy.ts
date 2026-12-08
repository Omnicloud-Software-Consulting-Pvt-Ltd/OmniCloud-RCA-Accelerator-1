import { NextResponse, type NextRequest } from "next/server";
import { loadEncryptionKey } from "@/lib/contracts/docusign/crypto";
import { APP_SESSION_COOKIE, appSessionCookieOptions, readSessionCookie, sealSessionCookie, shouldRefreshSessionCookie } from "@/lib/auth/server/sessionCookie";
import { isApiPath, isPublicPath, loginRedirectPath } from "@/lib/auth/server/proxyRules";

/**
 * App login gate. Every page and API route needs a valid app session cookie (encrypted, unexpired); the sign-in routes
 * and static files don't. Pages without one redirect to /login, API routes get 401. A valid cookie is re-issued with a
 * fresh expiry as the user works (8-hour sliding window).
 *
 * This only checks the cookie: Next.js proxy must not rely on shared state, so the server-side session record is
 * checked in route code (getAppSession). Module entitlement checks (RCA / RCB) come here later, in Phase 2.
 */
export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();

  const key = loadEncryptionKey(process.env.APP_SESSION_SECRET);
  const session = key ? readSessionCookie(req.cookies.get(APP_SESSION_COOKIE)?.value, key) : null;

  if (!session) {
    if (isApiPath(pathname)) {
      return NextResponse.json({ error: "Not signed in", code: "APP_UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    // APP_URL, not the request URL: behind the load balancer the proxy sees the container's own address
    // (http://0.0.0.0:3000), which the browser can't reach.
    return NextResponse.redirect(new URL(loginRedirectPath(pathname, search), process.env.APP_URL?.trim() || req.url));
  }

  const res = NextResponse.next();
  if (key && shouldRefreshSessionCookie(session)) {
    res.cookies.set(APP_SESSION_COOKIE, sealSessionCookie(session.sid, key).value, appSessionCookieOptions());
  }
  return res;
}

export const config = {
  // Everything except Next.js build assets; proxyRules decides what's public.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
