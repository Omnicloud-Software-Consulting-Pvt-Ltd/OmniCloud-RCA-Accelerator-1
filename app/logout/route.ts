import type { NextRequest } from "next/server";
import { readAuthConfig } from "@/lib/auth/server/config";
import { loadEncryptionKey } from "@/lib/contracts/docusign/crypto";
import { buildLogoutUrl } from "@/lib/auth/server/cognito";
import { endAppSession, redirectTo } from "@/lib/auth/server/session";
import { SESSION_COOKIE } from "@/lib/salesforce/client";
import { OAUTH_TX_COOKIE } from "@/lib/salesforce/oauth";
import { DS_COOKIE, DS_COOKIE_PATH } from "@/lib/contracts/docusign/server/session";

/**
 * GET /logout — ends the app session, signs this browser out of the Salesforce and DocuSign connections it holds, then
 * ends the Cognito session too. The browser ends up back on the sign-in page (/login).
 */
export async function GET(req: NextRequest) {
  const result = readAuthConfig();
  const signInPage = result.ok ? `${result.config.appUrl}/login` : new URL("/login", req.url).toString();
  const target = result.ok && result.config.mode === "cognito" && result.config.cognito ? buildLogoutUrl(result.config.cognito, signInPage) : signInPage;

  const res = redirectTo(target);
  for (const name of [SESSION_COOKIE, OAUTH_TX_COOKIE]) res.cookies.set(name, "", { maxAge: 0, path: "/" });
  for (const name of Object.values(DS_COOKIE)) res.cookies.set(name, "", { maxAge: 0, path: DS_COOKIE_PATH });
  // Even if the rest of the config is broken, still remove the server-side record when the key is readable.
  return endAppSession(req, res, result.ok ? result.config.sessionKey : loadEncryptionKey(process.env.APP_SESSION_SECRET));
}
