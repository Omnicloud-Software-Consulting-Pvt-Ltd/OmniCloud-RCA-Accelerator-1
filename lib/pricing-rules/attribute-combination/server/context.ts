import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { sessionIdentity } from "@/lib/salesforce/sessionIdentity";
import { resolveAnthropicKey } from "@/lib/config";
import { abpcStore, type AbpcStore } from "./store";

/**
 * Every /api/pricing-rules/attribute-combination/* request runs with this request's own Salesforce session, the org and user
 * that session belongs to (read from Salesforce, never from the browser), and that org's procedure store.
 */
export interface AbpcContext {
  client: SalesforceClient;
  orgId: string;
  userId: string | null;
  username: string | null;
  store: AbpcStore;
  aiKey: string | null;
}

export class AbpcInputError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const identityCache = new Map<string, { at: number; v: { orgId: string | null; userId: string | null; username: string | null } }>();

/** This request's context for another module (e.g. Quotes) that prices with active procedures. Null when the org can't be identified. */
export async function abpcContextFor(req: NextRequest, client: SalesforceClient): Promise<AbpcContext | null> {
  const key = createHash("sha256").update(`${client.instanceUrl}|${(client as unknown as { accessToken?: string }).accessToken ?? ""}`).digest("hex");
  let id = identityCache.get(key);
  if (!id || Date.now() - id.at > 5 * 60_000) { id = { at: Date.now(), v: await sessionIdentity(client) }; identityCache.set(key, id); }
  if (!id.v.orgId) return null;
  return { client, orgId: id.v.orgId, userId: id.v.userId, username: id.v.username, store: abpcStore(), aiKey: resolveAnthropicKey(req) };
}

export async function abpcRoute(req: NextRequest, run: (ctx: AbpcContext, body: Record<string, unknown>) => Promise<unknown>, fallback: string): Promise<NextResponse> {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  let body: Record<string, unknown> = {};
  if (req.method !== "GET") {
    try { body = (await req.json()) ?? {}; } catch { return NextResponse.json({ error: "Invalid request body.", code: "INVALID_REQUEST" }, { status: 400 }); }
  }
  try {
    const ctx = await abpcContextFor(req, auth.client);
    if (!ctx) return NextResponse.json({ error: "The Salesforce org couldn't be identified, so pricing procedures can't be loaded or saved.", code: "NO_ORG" }, { status: 409 });
    const result = await run(ctx, body);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AbpcInputError) return NextResponse.json({ error: err.message, code: "INVALID_REQUEST" }, { status: err.status });
    return sfErrorResponse(err, fallback);
  }
}

export const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
export function requireSfId(v: unknown, label: string): string {
  if (typeof v !== "string" || !SF_ID.test(v)) throw new AbpcInputError(`${label} must be a valid Salesforce Id.`);
  return v;
}
