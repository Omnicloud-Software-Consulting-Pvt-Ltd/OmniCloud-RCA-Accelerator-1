import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";

/** GET /api/quotes/currency?quoteId= — the currency to show prices in (quote, org default, or org locale). Read-only. */
export async function GET(req: NextRequest) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  const quoteId = req.nextUrl.searchParams.get("quoteId");
  try {
    return NextResponse.json({ currency: await resolveQuoteCurrency(auth.client, quoteId && /^[a-zA-Z0-9]{15,18}$/.test(quoteId) ? quoteId : null) });
  } catch (err) {
    return sfErrorResponse(err, "Couldn't resolve the currency");
  }
}
