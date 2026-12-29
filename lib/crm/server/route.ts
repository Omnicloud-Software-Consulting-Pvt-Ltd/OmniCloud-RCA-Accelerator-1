import { NextResponse, type NextRequest } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { isCrmObjectId, type CrmObjectId } from "@/lib/crm/objects";
import { crmApiFor, CrmInputError, type CrmApi } from "./api";

export const todayUtc = () => new Date().toISOString().slice(0, 10);

/**
 * Every /api/crm/* request: this request's own Salesforce session (httpOnly cookie — no token reaches the browser). Bad input → 400,
 * Salesforce errors → the app's standard error shape (sfErrorResponse).
 */
export async function crmRoute(req: NextRequest, run: (api: CrmApi, body: Record<string, unknown>) => Promise<unknown>, fallback: string): Promise<NextResponse> {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  let body: Record<string, unknown> = {};
  if (req.method !== "GET" && req.method !== "HEAD") {
    try { body = (await req.json()) ?? {}; } catch { return NextResponse.json({ error: "Invalid request body.", code: "INVALID_REQUEST" }, { status: 400 }); }
  }
  try {
    const out = await run(crmApiFor(auth.client), body);
    return out instanceof NextResponse ? out : NextResponse.json(out);
  } catch (err) {
    if (err instanceof CrmInputError) return NextResponse.json({ error: err.message, code: "INVALID_REQUEST" }, { status: 400 });
    return sfErrorResponse(err, fallback);
  }
}

export function crmObjectParam(v: string): CrmObjectId {
  if (!isCrmObjectId(v)) throw new CrmInputError(`Unknown CRM object "${v}".`);
  return v;
}
