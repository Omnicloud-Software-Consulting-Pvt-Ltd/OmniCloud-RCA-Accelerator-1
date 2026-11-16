import type { NextRequest } from "next/server";
import { startLogin } from "@/lib/auth/server/startLogin";
import { safeReturnTo } from "@/lib/auth/server/loginTransaction";

/**
 * GET /login/start — the welcome page's "Sign in" button. Already signed in → the dashboard (or `returnTo`); otherwise
 * → Cognito's managed login page, which comes back to /auth/callback.
 */
export async function GET(req: NextRequest) {
  return startLogin(req, { screen: "login", returnTo: safeReturnTo(req.nextUrl.searchParams.get("returnTo")) });
}
