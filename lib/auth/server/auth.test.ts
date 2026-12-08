import { test } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { checkAuthConfigAtStartup, normalizeOrigin, readAuthConfig, regionFromUserPoolId } from "./config";
import { readSessionCookie, sealSessionCookie, shouldRefreshSessionCookie, SESSION_IDLE_SECONDS } from "./sessionCookie";
import { LOGIN_TX_MAX_AGE, newLoginTransaction, readLoginTransaction, safeReturnTo, sealLoginTransaction, stateMatches } from "./loginTransaction";
import { buildCognitoUrl, buildLogoutUrl, CognitoError, exchangeCode, verifyIdToken, type JwksSource } from "./cognito";
import { isApiPath, isPublicPath, loginRedirectPath } from "./proxyRules";
import { MemorySessionStore } from "./sessionStore";
import { isPlanKey, PLAN_KEYS } from "@/lib/subscription/plans";

const KEY_B64 = randomBytes(32).toString("base64");
const key = Buffer.from(KEY_B64, "base64");

const COGNITO_ENV = {
  NODE_ENV: "production",
  APP_URL: "https://rca.omnicloudconsulting.com/",
  APP_SESSION_SECRET: KEY_B64,
  COGNITO_DOMAIN: "auth.omnicloudconsulting.com",
  COGNITO_USER_POOL_ID: "eu-west-2_AbC123xyz",
  COGNITO_CLIENT_ID: "client123",
  COGNITO_CLIENT_SECRET: "secret456",
  DATABASE_URL: "postgres://app:pw@db.example.internal:5432/rca_accelerator",
};

// ── Plans ────────────────────────────────────────────────────────────────────

test("only the six website plan keys are accepted", () => {
  assert.deepEqual([...PLAN_KEYS], ["rca_monthly", "rca_yearly", "rcb_monthly", "rcb_yearly", "bundle_monthly", "bundle_yearly"]);
  for (const k of PLAN_KEYS) assert.equal(isPlanKey(k), true);
  for (const k of ["", "RCA_MONTHLY", "rca", "enterprise", null, undefined, 1]) assert.equal(isPlanKey(k), false);
});

// ── Config ───────────────────────────────────────────────────────────────────

test("a complete Cognito configuration is read and normalized", () => {
  const r = readAuthConfig(COGNITO_ENV);
  assert.ok(r.ok);
  assert.equal(r.config.appUrl, "https://rca.omnicloudconsulting.com");
  assert.equal(r.config.websiteUrl, "https://omnicloudconsulting.com");
  assert.equal(r.config.mode, "cognito");
  assert.equal(r.config.cognito?.domain, "https://auth.omnicloudconsulting.com");
  assert.equal(r.config.cognito?.region, "eu-west-2");
  assert.equal(r.config.cognito?.issuer, "https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_AbC123xyz");
});

test("every missing setting is reported by name, never with a value", () => {
  const r = readAuthConfig({ NODE_ENV: "production" });
  assert.equal(r.ok, false);
  if (r.ok) return;
  const text = r.problems.join("\n");
  for (const name of ["APP_URL", "APP_SESSION_SECRET", "COGNITO_DOMAIN", "COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID", "COGNITO_CLIENT_SECRET", "DATABASE_URL"]) assert.match(text, new RegExp(name));
  const withoutDb = { ...COGNITO_ENV, DATABASE_URL: undefined };
  assert.equal(readAuthConfig(withoutDb).ok, false, "production needs a database");
  assert.equal(readAuthConfig({ ...withoutDb, NODE_ENV: "development" }).ok, true, "development may run without one");
  const leaky = readAuthConfig({ ...COGNITO_ENV, APP_SESSION_SECRET: "too-short-secret-value" });
  assert.equal(leaky.ok, false);
  if (!leaky.ok) assert.doesNotMatch(leaky.problems.join(" "), /too-short-secret-value/);
});

test("production refuses to start without its settings; development only warns", () => {
  assert.throws(() => checkAuthConfigAtStartup({ NODE_ENV: "production" }, () => {}), /will not start/);
  const logs: string[] = [];
  assert.doesNotThrow(() => checkAuthConfigAtStartup({ NODE_ENV: "development" }, (m) => logs.push(m)));
  assert.match(logs.join(""), /COGNITO_CLIENT_ID/);
  assert.doesNotThrow(() => checkAuthConfigAtStartup(COGNITO_ENV, () => {}));
});

test("AUTH_DEV_BYPASS works only in development and never in production", () => {
  const dev = readAuthConfig({ NODE_ENV: "development", AUTH_DEV_BYPASS: "true", APP_URL: "http://localhost:3000", APP_SESSION_SECRET: KEY_B64 });
  assert.ok(dev.ok);
  assert.equal(dev.config.mode, "dev-bypass");
  assert.equal(dev.config.cognito, null);
  const prod = readAuthConfig({ ...COGNITO_ENV, AUTH_DEV_BYPASS: "true" });
  assert.equal(prod.ok, false);
  if (!prod.ok) assert.match(prod.problems.join(" "), /AUTH_DEV_BYPASS/);
});

test("origins must be https (http only for localhost) and carry no path", () => {
  assert.equal(normalizeOrigin("http://localhost:3000", { allowLocalHttp: true }), "http://localhost:3000");
  assert.equal(normalizeOrigin("http://localhost:3000", { allowLocalHttp: false }), null);
  assert.equal(normalizeOrigin("http://rca.omnicloudconsulting.com", { allowLocalHttp: true }), null);
  assert.equal(normalizeOrigin("https://rca.omnicloudconsulting.com/login", { allowLocalHttp: true }), null);
  assert.equal(normalizeOrigin("javascript:alert(1)", { allowLocalHttp: true }), null);
  assert.equal(regionFromUserPoolId("us-east-1_Xyz9"), "us-east-1");
  assert.equal(regionFromUserPoolId("ap-southeast-2_Xyz9"), "ap-southeast-2");
  assert.equal(regionFromUserPoolId("not-a-pool"), null);
});

// ── Session cookie ───────────────────────────────────────────────────────────

test("session cookie holds only the session id + expiry, and is unreadable without the key", () => {
  const now = 1_000_000;
  const { value } = sealSessionCookie("sid-1", key, now);
  assert.doesNotMatch(value, /sid-1/);
  assert.deepEqual(readSessionCookie(value, key, now + 1000), { sid: "sid-1", exp: now + SESSION_IDLE_SECONDS * 1000 });
  assert.equal(readSessionCookie(value, randomBytes(32), now), null, "another key");
  assert.equal(readSessionCookie(value.slice(0, -2) + "AA", key, now), null, "tampered");
  assert.equal(readSessionCookie(value, key, now + SESSION_IDLE_SECONDS * 1000), null, "expired after 8 hours idle");
  assert.equal(readSessionCookie(undefined, key, now), null);
});

test("the sliding window re-issues the cookie only after a few minutes, not on every request", () => {
  const now = 5_000_000;
  const { data } = sealSessionCookie("sid", key, now);
  assert.equal(shouldRefreshSessionCookie(data, now + 60_000), false);
  assert.equal(shouldRefreshSessionCookie(data, now + 6 * 60_000), true);
});

// ── Sign-in transaction ──────────────────────────────────────────────────────

test("the sign-in transaction keeps state, PKCE, nonce, plan and returnTo through the round trip", () => {
  const now = 9_000_000;
  const tx = newLoginTransaction({ plan: "bundle_yearly", returnTo: "/data?tab=billing" }, now);
  const back = readLoginTransaction(sealLoginTransaction(tx, key), key, now + 1000);
  assert.ok(back);
  assert.equal(back.state, tx.state);
  assert.equal(back.verifier, tx.verifier);
  assert.equal(back.nonce, tx.nonce);
  assert.equal(back.plan, "bundle_yearly");
  assert.equal(back.returnTo, "/data?tab=billing");
  assert.equal(readLoginTransaction(sealLoginTransaction(tx, key), key, now + LOGIN_TX_MAX_AGE * 1000 + 1), null, "abandoned attempt expires");
  assert.equal(stateMatches(tx.state, tx.state), true);
  assert.equal(stateMatches(tx.state, "other"), false);
  assert.equal(stateMatches(tx.state, null), false);
});

test("returnTo only ever points inside this app", () => {
  assert.equal(safeReturnTo("/data?x=1"), "/data?x=1");
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/login", "/signup?plan=x", "/auth/callback", "/logout", "/api/sf/query", "data", "", null, "/a\nb"]) {
    assert.equal(safeReturnTo(bad), "/dashboard", String(bad));
  }
});

// ── Cognito URLs and token exchange ──────────────────────────────────────────

test("login and sign-up go to Cognito's managed pages with PKCE, state and nonce", () => {
  const cog = { domain: "https://auth.example.com", clientId: "cid" };
  const p = { redirectUri: "https://rca.example.com/auth/callback", state: "st", challenge: "ch", nonce: "no" };
  const login = new URL(buildCognitoUrl(cog, { ...p, screen: "login" }));
  assert.equal(login.origin + login.pathname, "https://auth.example.com/oauth2/authorize");
  assert.equal(login.searchParams.get("response_type"), "code");
  assert.equal(login.searchParams.get("code_challenge_method"), "S256");
  assert.equal(login.searchParams.get("code_challenge"), "ch");
  assert.equal(login.searchParams.get("state"), "st");
  assert.equal(login.searchParams.get("nonce"), "no");
  assert.equal(login.searchParams.get("scope"), "openid email profile");
  assert.equal(new URL(buildCognitoUrl(cog, { ...p, screen: "signup" })).pathname, "/signup");
  const out = new URL(buildLogoutUrl(cog, "https://omnicloudconsulting.com"));
  assert.equal(out.pathname, "/logout");
  assert.equal(out.searchParams.get("logout_uri"), "https://omnicloudconsulting.com");
});

test("the code exchange authenticates the client and sends the PKCE verifier", async () => {
  let seen: { url: string; init?: RequestInit } | null = null;
  const fake = async (url: string, init?: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ id_token: "a.b.c", access_token: "x" }), { status: 200 });
  };
  const idToken = await exchangeCode({ domain: "https://auth.example.com", clientId: "cid", clientSecret: "sec" }, { code: "the-code", verifier: "ver", redirectUri: "https://rca.example.com/auth/callback" }, fake);
  assert.equal(idToken, "a.b.c");
  assert.ok(seen);
  const s = seen as { url: string; init?: RequestInit };
  assert.equal(s.url, "https://auth.example.com/oauth2/token");
  assert.equal((s.init?.headers as Record<string, string>).Authorization, `Basic ${Buffer.from("cid:sec").toString("base64")}`);
  const body = new URLSearchParams(String(s.init?.body));
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code_verifier"), "ver");

  const refused = async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
  await assert.rejects(exchangeCode({ domain: "https://a", clientId: "c", clientSecret: "s" }, { code: "c", verifier: "v", redirectUri: "r" }, refused), (e: unknown) => e instanceof CognitoError && /invalid_grant/.test(e.message));
});

// ── ID token verification ────────────────────────────────────────────────────

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "kid-1", alg: "RS256", use: "sig" };
const ISSUER = "https://cognito-idp.eu-west-2.amazonaws.com/eu-west-2_AbC123xyz";
const NOW = 1_700_000_000_000;

function signToken(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "kid-1" }, signer = privateKey): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const data = `${part(header)}.${part(claims)}`;
  return `${data}.${createSign("RSA-SHA256").update(data).sign(signer).toString("base64url")}`;
}

const goodClaims = { iss: ISSUER, aud: "client123", token_use: "id", sub: "user-sub", email: "owner@client.com", email_verified: true, name: "Owner Name", nonce: "n1", iat: NOW / 1000 - 10, exp: NOW / 1000 + 3600 };
const jwks: JwksSource = { get: async () => [jwk] };
const verify = (token: string, nonce = "n1") => verifyIdToken(token, { issuer: ISSUER, clientId: "client123", nonce, jwks, now: NOW });

test("a correctly signed Cognito ID token yields the user's id, email and name", async () => {
  assert.deepEqual(await verify(signToken(goodClaims)), { sub: "user-sub", email: "owner@client.com", emailVerified: true, name: "Owner Name" });
});

test("ID tokens are refused for the wrong pool, app, use, nonce, expiry, key or signature", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const cases: [string, string][] = [
    ["wrong issuer", signToken({ ...goodClaims, iss: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Other" })],
    ["wrong audience", signToken({ ...goodClaims, aud: "another-app" })],
    ["access token", signToken({ ...goodClaims, token_use: "access" })],
    ["expired", signToken({ ...goodClaims, exp: NOW / 1000 - 120 })],
    ["no email", signToken({ ...goodClaims, email: undefined })],
    ["unknown key", signToken(goodClaims, { alg: "RS256", kid: "kid-2" })],
    ["alg none", signToken(goodClaims, { alg: "none", kid: "kid-1" })],
    ["forged signature", signToken(goodClaims, { alg: "RS256", kid: "kid-1" }, other)],
    ["malformed", "not-a-jwt"],
  ];
  for (const [label, token] of cases) await assert.rejects(verify(token), CognitoError, label);
  await assert.rejects(verify(signToken(goodClaims), "another-nonce"), CognitoError, "replayed into another sign-in");
});

// ── Proxy rules ──────────────────────────────────────────────────────────────

test("only the sign-in routes, static images, the signed Stripe webhook and the health check are public; every other API route needs a session", () => {
  for (const p of ["/login", "/login/start", "/signup", "/logout", "/auth/callback", "/omnion.png", "/icon.png", "/api/stripe/webhook", "/api/health"]) assert.equal(isPublicPath(p), true, p);
  for (const p of ["/", "/dashboard", "/data", "/setup", "/metadata", "/api/sf/query", "/api/auth/me", "/api/files/report.png", "/api/auth/callback/salesforce", "/loginx", "/api/stripe/webhookx", "/api/stripe", "/billing/checkout", "/billing/portal", "/api/healthx", "/api/health/details"]) assert.equal(isPublicPath(p), false, p);
  assert.equal(isApiPath("/api/orders"), true);
  assert.equal(isApiPath("/apiary"), false);
  assert.equal(loginRedirectPath("/dashboard", ""), "/login");
  assert.equal(loginRedirectPath("/data", "?tab=quotes"), "/login?returnTo=%2Fdata%3Ftab%3Dquotes");
});

// ── Session store ────────────────────────────────────────────────────────────

test("the session store keeps, updates and deletes records, and prunes long-unused ones", async () => {
  const store = new MemorySessionStore();
  const base = { userSub: "u", email: "e@x.com", provider: "cognito" as const };
  await store.create({ ...base, id: "a", createdAt: 0, lastSeenAt: 0 });
  await store.update("a", { pendingPlan: "rca_monthly" });
  assert.equal((await store.get("a"))?.pendingPlan, "rca_monthly");
  await store.create({ ...base, id: "b", createdAt: 25 * 3600_000, lastSeenAt: 25 * 3600_000 });
  assert.equal(await store.get("a"), null, "pruned after 24h unused");
  await store.delete("b");
  assert.equal(await store.get("b"), null);
});
