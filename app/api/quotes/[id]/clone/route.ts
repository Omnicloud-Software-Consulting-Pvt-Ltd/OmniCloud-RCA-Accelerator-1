import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { cloneQuote } from "@/lib/clone/server";

type Params = { params: Promise<{ id: string }> };
export const maxDuration = 120;

/** POST /api/quotes/[id]/clone { confirmed: true } — creates a copy of the quote with all its line items, attributes and bundles. */
export async function POST(req: NextRequest, { params }: Params) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  if (body?.confirmed !== true) return NextResponse.json({ error: "Cloning writes to Salesforce — confirm it first.", code: "CONFIRMATION_REQUIRED" }, { status: 400 });
  try {
    const out = await cloneQuote(auth.client, id);
    if (!out.ok) return NextResponse.json({ success: false, error: out.error }, { status: out.status });
    return NextResponse.json({ success: true, ...out });
  } catch (err) { return sfErrorResponse(err, "Couldn't clone the quote"); }
}
