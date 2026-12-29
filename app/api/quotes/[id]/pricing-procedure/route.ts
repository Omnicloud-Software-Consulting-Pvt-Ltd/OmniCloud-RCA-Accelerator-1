import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { abpcContextFor, SF_ID } from "@/lib/pricing-rules/attribute-combination/server/context";
import { priceAndSaveQuote, quoteProcedureOptions, setQuoteProcedure } from "@/lib/pricing-rules/formula-pricing/server/quoteRouting";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";

type Params = { params: Promise<{ id: string }> };

async function withCtx(req: NextRequest, id: string, run: (ctx: NonNullable<Awaited<ReturnType<typeof abpcContextFor>>>) => Promise<unknown>) {
  if (!SF_ID.test(id)) return NextResponse.json({ error: "Invalid quote Id." }, { status: 400 });
  const base = requireSFClient(req);
  if ("unauthorized" in base) return base.unauthorized;
  try {
    // The org's latest API version: the plan/settings metadata read here only exists in newer versions.
    const version = await latestApiVersion(base.client);
    const auth = version === base.client.apiVersion ? base : requireSFClient(req, version);
    if ("unauthorized" in auth) return auth.unauthorized;
    const ctx = await abpcContextFor(req, auth.client);
    if (!ctx) return NextResponse.json({ error: "The Salesforce org couldn't be identified." }, { status: 409 });
    return NextResponse.json(await run(ctx));
  } catch (err) {
    return sfErrorResponse(err, "Couldn't read or set the quote's pricing procedure.");
  }
}

/** GET: the quote's pricing procedure and the procedures it can be routed to (blank = the org's default pricing). */
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return withCtx(req, id, ctx => quoteProcedureOptions(ctx, id));
}

/**
 * POST { apiName: string | null, price?: boolean }: sets the quote's pricing procedure (null = default pricing). With price,
 * Salesforce then prices and SAVES the quote through the plan, so its prices match the procedure it now uses.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  let apiName: string | null = null, price = false;
  try { const b = await req.json(); apiName = typeof b?.apiName === "string" && b.apiName ? b.apiName : null; price = b?.price === true; } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  return withCtx(req, id, async ctx => {
    const options = await setQuoteProcedure(ctx, id, apiName);
    return { ...options, pricing: price ? await priceAndSaveQuote(ctx, id) : null };
  });
}
