import { loadEncryptionKey } from "@/lib/contracts/docusign/crypto";

/**
 * Configuration for app login (Amazon Cognito) and the app session, read from the server environment only.
 *
 * There are no fallback values for secrets: in production the app refuses to start if anything required is missing
 * (see instrumentation.ts). In development a missing value is reported on the login routes instead, so the rest of
 * the app can still be worked on.
 *
 * AUTH_DEV_BYPASS=true (development only) signs in a local developer without Cognito, for working on the app before a
 * user pool exists. It is refused in any other environment.
 */

export const DEFAULT_WEBSITE_URL = "https://omnicloudconsulting.com";

export interface CognitoConfig {
  /** Managed login domain, e.g. https://auth.omnicloudconsulting.com or https://<prefix>.auth.<region>.amazoncognito.com */
  domain: string;
  userPoolId: string;
  region: string;
  /** Token issuer: https://cognito-idp.<region>.amazonaws.com/<userPoolId> */
  issuer: string;
  clientId: string;
  clientSecret: string;
}

export interface AuthConfig {
  /** This app's public origin, e.g. https://rca.omnicloudconsulting.com (no trailing slash). */
  appUrl: string;
  /** The company website, for "back to pricing" / "Start a free trial". */
  websiteUrl: string;
  /** AES-256-GCM key for the session cookie. */
  sessionKey: Buffer;
  mode: "cognito" | "dev-bypass";
  /** Null only in dev-bypass mode. */
  cognito: CognitoConfig | null;
}

export type AuthConfigResult = { ok: true; config: AuthConfig } | { ok: false; problems: string[] };

type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** An absolute origin (scheme + host [+ port]), https unless it's a local address. Null if invalid. */
export function normalizeOrigin(raw: string | undefined, { allowLocalHttp }: { allowLocalHttp: boolean }): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && allowLocalHttp && LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

/** Cognito user pool ids look like "eu-west-2_AbC123xyz"; the region is the part before the underscore. */
export function regionFromUserPoolId(userPoolId: string): string | null {
  const m = /^([a-z]{2}(?:-[a-z]+)+-\d)_[A-Za-z0-9]+$/.exec(userPoolId.trim());
  return m ? m[1] : null;
}

export function readAuthConfig(env: Env = process.env): AuthConfigResult {
  const problems: string[] = [];
  const isDev = env.NODE_ENV === "development";
  const bypassRequested = (env.AUTH_DEV_BYPASS ?? "").trim().toLowerCase() === "true";

  if (bypassRequested && !isDev) problems.push("AUTH_DEV_BYPASS is set, but it is only allowed in development. Remove it.");

  const appUrl = normalizeOrigin(env.APP_URL, { allowLocalHttp: true });
  if (!appUrl) problems.push("APP_URL is missing or invalid (for example https://rca.omnicloudconsulting.com, or http://localhost:3000 for local work).");

  const websiteUrl = env.WEBSITE_URL?.trim() ? normalizeOrigin(env.WEBSITE_URL, { allowLocalHttp: true }) : DEFAULT_WEBSITE_URL;
  if (!websiteUrl) problems.push("WEBSITE_URL is invalid (for example https://omnicloudconsulting.com).");

  const sessionKey = loadEncryptionKey(env.APP_SESSION_SECRET);
  if (!sessionKey) problems.push("APP_SESSION_SECRET is missing or invalid (32 random bytes, as base64 or 64 hex characters).");

  // Sessions, users and companies live in Postgres. Only local development may run without it (in-memory sessions).
  if (env.NODE_ENV === "production" && !env.DATABASE_URL?.trim()) {
    problems.push("DATABASE_URL is missing (the Postgres connection string, for example postgres://user:password@host:5432/rca_accelerator).");
  }

  const mode: AuthConfig["mode"] = bypassRequested && isDev ? "dev-bypass" : "cognito";
  let cognito: CognitoConfig | null = null;
  if (mode === "cognito") {
    const domain = normalizeOrigin(env.COGNITO_DOMAIN, { allowLocalHttp: false });
    if (!domain) problems.push("COGNITO_DOMAIN is missing or invalid (the managed login domain, for example https://auth.omnicloudconsulting.com).");
    const userPoolId = (env.COGNITO_USER_POOL_ID ?? "").trim();
    const region = regionFromUserPoolId(userPoolId);
    if (!region) problems.push("COGNITO_USER_POOL_ID is missing or invalid (for example eu-west-2_AbC123xyz).");
    const clientId = (env.COGNITO_CLIENT_ID ?? "").trim();
    if (!clientId) problems.push("COGNITO_CLIENT_ID is missing.");
    const clientSecret = (env.COGNITO_CLIENT_SECRET ?? "").trim();
    if (!clientSecret) problems.push("COGNITO_CLIENT_SECRET is missing.");
    if (domain && region && clientId && clientSecret) {
      cognito = { domain, userPoolId, region, issuer: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`, clientId, clientSecret };
    }
  }

  if (problems.length || !appUrl || !websiteUrl || !sessionKey) return { ok: false, problems };
  return { ok: true, config: { appUrl, websiteUrl, sessionKey, mode, cognito } };
}

/**
 * Called once at server start (instrumentation.ts). Production: throws, so the server doesn't start with missing
 * login secrets. Development: logs the problems and lets the server start.
 */
export function checkAuthConfigAtStartup(env: Env = process.env, log: (msg: string) => void = console.warn): void {
  const result = readAuthConfig(env);
  if (result.ok) {
    if (result.config.mode === "dev-bypass") log("[auth] AUTH_DEV_BYPASS is on: /login signs in a local developer without Cognito (development only).");
    return;
  }
  const message = `App login is not configured:\n  - ${result.problems.join("\n  - ")}`;
  if (env.NODE_ENV === "production") throw new Error(`${message}\nThe server will not start without these settings.`);
  log(`[auth] ${message}\nThe login routes will show this error until it is fixed.`);
}
