import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { LoginPage } from "@/components/auth/LoginPage";
import { DEFAULT_WEBSITE_URL, readAuthConfig } from "@/lib/auth/server/config";
import { safeReturnTo } from "@/lib/auth/server/loginTransaction";
import { getAppSessionFromCookie } from "@/lib/auth/server/session";
import { APP_SESSION_COOKIE } from "@/lib/auth/server/sessionCookie";

/**
 * /login — the welcome page signed-out visitors see (the website's "Log in" links land here too). Its "Sign in"
 * button goes to /login/start, which hands over to Cognito's login page; passwords never touch this app.
 * Already signed in → straight on to the dashboard (or wherever they were going).
 */
export default async function LoginRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).returnTo;
  const returnTo = safeReturnTo(Array.isArray(raw) ? raw[0] : raw);
  const result = readAuthConfig();

  if (result.ok) {
    const session = await getAppSessionFromCookie((await cookies()).get(APP_SESSION_COOKIE)?.value, result.config.sessionKey);
    if (session) redirect(returnTo);
  }

  const websiteUrl = result.ok ? result.config.websiteUrl : DEFAULT_WEBSITE_URL;
  return (
    <LoginPage
      signInHref={`/login/start?${new URLSearchParams({ returnTo })}`}
      trialHref={`${websiteUrl}/pricing`}
      devMode={result.ok && result.config.mode === "dev-bypass"}
    />
  );
}
