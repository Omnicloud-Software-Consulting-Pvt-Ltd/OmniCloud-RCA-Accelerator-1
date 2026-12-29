import { NextResponse, type NextRequest } from "next/server";
import { getSFSession } from "@/lib/salesforce/serverSession";

// GET /api/auth/status — is there a server-side Salesforce session (the httpOnly sf_session cookie) for this browser?
// Cookie check only: never calls Salesforce and never clears anything, so it is safe to call on every page load.
// The browser's "signed in" header comes from localStorage and can outlive this cookie (e.g. after an access-token session
// expired and was cleared server-side) — pages use this to offer "Reconnect Salesforce" instead of failing with "Not authenticated".
export async function GET(req: NextRequest) {
  const s = getSFSession(req);
  const res = NextResponse.json({ authenticated: !!s?.accessToken, instanceUrl: s?.instanceUrl ?? null, canRefresh: !!s?.refreshToken });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
