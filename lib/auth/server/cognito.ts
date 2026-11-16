import { createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";
import type { CognitoConfig } from "./config";

/**
 * Amazon Cognito managed login: authorization code flow with PKCE (server only).
 *
 * The app sends the browser to Cognito's own login or sign-up page, Cognito sends it back to /auth/callback with a
 * code, and the server exchanges the code for an ID token, verifies it, and starts an app session. Cognito keeps the
 * passwords, MFA and resets; the app keeps no Cognito tokens (only the user's id, email and name in the session).
 */

export const CALLBACK_PATH = "/auth/callback";
export const COGNITO_SCOPES = "openid email profile";

export function callbackUrl(appUrl: string): string {
  return `${appUrl}${CALLBACK_PATH}`;
}

/** The managed login page: "login" → /oauth2/authorize, "signup" → /signup (the same parameters; Cognito returns to the callback after sign-up). */
export function buildCognitoUrl(
  cognito: Pick<CognitoConfig, "domain" | "clientId">,
  p: { screen: "login" | "signup"; redirectUri: string; state: string; challenge: string; nonce: string },
): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: cognito.clientId,
    redirect_uri: p.redirectUri,
    scope: COGNITO_SCOPES,
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  });
  return `${cognito.domain}${p.screen === "signup" ? "/signup" : "/oauth2/authorize"}?${q}`;
}

/** Ends the Cognito session too, then Cognito sends the browser to `logoutUri` (must be an allowed sign-out URL on the app client). */
export function buildLogoutUrl(cognito: Pick<CognitoConfig, "domain" | "clientId">, logoutUri: string): string {
  return `${cognito.domain}/logout?${new URLSearchParams({ client_id: cognito.clientId, logout_uri: logoutUri })}`;
}

export class CognitoError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "CognitoError";
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Exchanges the authorization code for tokens. Returns only the ID token; the access and refresh tokens are not kept. */
export async function exchangeCode(
  cognito: Pick<CognitoConfig, "domain" | "clientId" | "clientSecret">,
  p: { code: string; verifier: string; redirectUri: string },
  fetchImpl: FetchLike = fetch,
): Promise<string> {
  const basic = Buffer.from(`${encodeURIComponent(cognito.clientId)}:${encodeURIComponent(cognito.clientSecret)}`).toString("base64");
  let res: Response;
  try {
    res = await fetchImpl(`${cognito.domain}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: cognito.clientId,
        code: p.code,
        redirect_uri: p.redirectUri,
        code_verifier: p.verifier,
      }).toString(),
      cache: "no-store",
    });
  } catch {
    throw new CognitoError("COGNITO_UNREACHABLE", "The login service couldn't be reached.");
  }
  const body = (await res.json().catch(() => null)) as { id_token?: string; error?: string } | null;
  if (!res.ok || !body?.id_token) {
    // Cognito's error codes (invalid_grant, invalid_client, …) are safe to log; the response body is never echoed to the browser.
    throw new CognitoError("COGNITO_TOKEN_EXCHANGE_FAILED", `The login service refused the sign-in (${body?.error ?? `HTTP ${res.status}`}).`);
  }
  return body.id_token;
}

export interface IdTokenClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

type Jwk = JsonWebKey & { kid?: string; alg?: string; use?: string };

export interface JwksSource {
  /** `force` asks for a fresh copy (a key rotation can introduce a kid the cached set doesn't have). */
  get(force: boolean): Promise<Jwk[]>;
}

const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFRESH_MS = 5 * 60 * 1000;
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();

/** The user pool's public signing keys, cached for an hour (a cache only — safe per server instance). */
export function cognitoJwks(issuer: string, fetchImpl: FetchLike = fetch): JwksSource {
  return {
    async get(force) {
      const cached = jwksCache.get(issuer);
      const now = Date.now();
      if (cached && (now - cached.at < JWKS_TTL_MS) && !(force && now - cached.at > JWKS_MIN_REFRESH_MS)) return cached.keys;
      const res = await fetchImpl(`${issuer}/.well-known/jwks.json`, { cache: "no-store" }).catch(() => null);
      const body = res?.ok ? ((await res.json().catch(() => null)) as { keys?: Jwk[] } | null) : null;
      if (!body?.keys?.length) {
        if (cached) return cached.keys;
        throw new CognitoError("COGNITO_JWKS_UNAVAILABLE", "The login service's signing keys couldn't be loaded.");
      }
      jwksCache.set(issuer, { at: now, keys: body.keys });
      return body.keys;
    },
  };
}

const CLOCK_SKEW_MS = 60 * 1000;

function decodePart<T>(part: string): T {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
  } catch {
    throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token is malformed.");
  }
}

/**
 * Verifies a Cognito ID token: RS256 signature against the pool's keys, issuer, audience (this app client), token use,
 * expiry and the nonce this browser's sign-in started with.
 */
export async function verifyIdToken(
  token: string,
  p: { issuer: string; clientId: string; nonce: string; jwks: JwksSource; now?: number },
): Promise<IdTokenClaims> {
  const now = p.now ?? Date.now();
  const parts = token.split(".");
  if (parts.length !== 3) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token is malformed.");
  const header = decodePart<{ alg?: string; kid?: string }>(parts[0]);
  if (header.alg !== "RS256" || !header.kid) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token uses an unexpected signature.");

  let jwk = (await p.jwks.get(false)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await p.jwks.get(true)).find((k) => k.kid === header.kid);
  if (!jwk || jwk.kty !== "RSA") throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token was signed with an unknown key.");

  let valid = false;
  try {
    valid = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(parts[2], "base64url"),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token's signature is invalid.");

  const c = decodePart<Record<string, unknown>>(parts[1]);
  if (c.iss !== p.issuer) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token was issued by a different user pool.");
  if (c.aud !== p.clientId) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token was issued for a different app.");
  if (c.token_use !== "id") throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token is not an ID token.");
  if (typeof c.exp !== "number" || c.exp * 1000 + CLOCK_SKEW_MS <= now) throw new CognitoError("ID_TOKEN_EXPIRED", "The sign-in token has expired.");
  if (typeof c.iat === "number" && c.iat * 1000 - CLOCK_SKEW_MS > now) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token was issued in the future.");
  if (c.nonce !== p.nonce) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token doesn't belong to this sign-in attempt.");
  if (typeof c.sub !== "string" || !c.sub) throw new CognitoError("ID_TOKEN_INVALID", "The sign-in token has no user id.");
  if (typeof c.email !== "string" || !c.email) throw new CognitoError("ID_TOKEN_NO_EMAIL", "The sign-in has no email address. Check the app client's scopes include email.");

  return {
    sub: c.sub,
    email: c.email,
    emailVerified: c.email_verified === true || c.email_verified === "true",
    name: typeof c.name === "string" && c.name ? c.name : undefined,
  };
}
