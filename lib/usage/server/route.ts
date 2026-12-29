import { NextResponse, type NextRequest } from "next/server";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { requireBillingClient } from "@/lib/billing/server/discovery";
import { billingErrorResponse } from "@/lib/billing/server/errors";

/** Input problems found before anything is sent to Salesforce (→ 400). */
export class UsageInputError extends Error {}

export const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
export function requireId(v: unknown, label: string, prefix?: string): string {
  if (typeof v !== "string" || !SF_ID.test(v) || (prefix && !v.startsWith(prefix))) throw new UsageInputError(`${label} must be a valid Salesforce Id${prefix ? ` (prefix ${prefix})` : ""}.`);
  return v;
}

/**
 * Every /api/usage/* request: this request's own Salesforce session (httpOnly cookie — per connected org and user, no token reaches
 * the browser) on the Usage Management API version, Salesforce errors translated by the shared billing error mapper.
 */
export async function usageRoute(req: NextRequest, run: (client: SalesforceClient, body: Record<string, unknown>) => Promise<unknown>, fallback: string): Promise<NextResponse> {
  const auth = requireBillingClient(req, { usage: true });
  if ("unauthorized" in auth) return auth.unauthorized;
  let body: Record<string, unknown> = {};
  if (req.method !== "GET") {
    try { body = ((await req.json()) ?? {}) as Record<string, unknown>; } catch { return NextResponse.json({ success: false, error: "Invalid request body.", code: "INVALID_REQUEST" }, { status: 400 }); }
  }
  try {
    const res = NextResponse.json(await run(auth.client, body));
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (err) {
    if (err instanceof UsageInputError) return NextResponse.json({ success: false, error: err.message, code: "INVALID_REQUEST" }, { status: 400 });
    if (err instanceof Error && (err as { status?: number }).status === 404) return NextResponse.json({ success: false, error: err.message, code: "NOT_FOUND" }, { status: 404 });
    return billingErrorResponse(err, fallback);
  }
}
