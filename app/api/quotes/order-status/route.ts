import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { rampApiFor } from "@/lib/ramp/server/api";
import { quoteOrderStatuses } from "@/lib/quotes/server/createOrder";

const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/**
 * POST /api/quotes/order-status { quoteIds } — read-only. For each quote: the orders created from it and whether its lines
 * changed after the latest order (Quote History shows Create Order / Open Order / Create New Order from this).
 */
export async function POST(req: NextRequest) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  let ids: string[] = [];
  try { const b = await req.json(); ids = Array.isArray(b?.quoteIds) ? b.quoteIds.filter((x: unknown): x is string => typeof x === "string" && ID.test(x)) : []; }
  catch { return NextResponse.json({ error: "Invalid request body" }, { status: 400 }); }
  try {
    const version = await latestApiVersion(auth.client);
    return NextResponse.json({ statuses: await quoteOrderStatuses(rampApiFor(auth.client, version), ids) });
  } catch (err) { return sfErrorResponse(err, "Couldn't read the quotes' orders"); }
}
