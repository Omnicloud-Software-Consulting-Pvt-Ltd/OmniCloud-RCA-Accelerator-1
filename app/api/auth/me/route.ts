import { NextResponse, type NextRequest } from "next/server";
import { readAuthConfig } from "@/lib/auth/server/config";
import { getAppSession } from "@/lib/auth/server/session";

/**
 * GET /api/auth/me — who is signed in to the app (not the Salesforce connection). Never returns the session ID or any token.
 */
export async function GET(req: NextRequest) {
  const result = readAuthConfig();
  const session = result.ok ? await getAppSession(req, result.config.sessionKey) : null;
  if (!session) {
    return NextResponse.json({ error: "Not signed in", code: "APP_UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(
    { user: { email: session.email, name: session.name ?? null, provider: session.provider }, pendingPlan: session.pendingPlan ?? null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
