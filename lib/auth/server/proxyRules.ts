/**
 * Which requests proxy.ts lets through without an app session. Everything else needs a valid session cookie:
 * pages redirect to /login, API routes answer 401.
 */

/**
 * The sign-in routes themselves, the Stripe webhook (Stripe has no app session; the route checks Stripe's signature
 * instead), the load balancer's health check, plus the Next.js development overlay's own endpoints.
 */
const PUBLIC_EXACT = new Set(["/login", "/login/start", "/signup", "/logout", "/api/stripe/webhook", "/api/health"]);
const PUBLIC_PREFIXES = ["/auth/", "/__nextjs"];

/** Static files served from /public (logos, mascot images) and app icons. Never applies under /api. */
const STATIC_FILE = /\.(png|jpe?g|gif|svg|webp|ico|txt|xml|webmanifest|woff2?)$/i;

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) return true;
  return !pathname.startsWith("/api/") && STATIC_FILE.test(pathname);
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** /login?returnTo=<where the user was going>, for page requests only. */
export function loginRedirectPath(pathname: string, search: string): string {
  if (pathname === "/" || pathname === "/dashboard") return "/login";
  return `/login?${new URLSearchParams({ returnTo: `${pathname}${search}` })}`;
}
