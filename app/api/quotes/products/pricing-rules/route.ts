import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { abpcContextFor } from "@/lib/pricing-rules/attribute-combination/server/context";
import { productPricingRules } from "@/lib/quotes/server/linePricingInsight";

const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

// POST /api/quotes/products/pricing-rules { productIds } — the pricing rules set up for these products (formula, tier,
// volume, attribute, bundle), shown on a line as soon as the product is added to a quote. Read-only.
export async function POST(req: NextRequest) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  let productIds: string[];
  try {
    const body = await req.json();
    productIds = Array.isArray(body?.productIds) ? [...new Set((body.productIds as unknown[]).map(String).filter(id => SF_ID.test(id)))].slice(0, 200) : [];
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  try {
    const ctx = await abpcContextFor(req, auth.client).catch(() => null);
    const { byProduct, everyProduct } = await productPricingRules(auth.client, ctx?.orgId ?? null, productIds);
    return NextResponse.json({ success: true, byProduct: Object.fromEntries(byProduct), everyProduct });
  } catch (err) {
    return sfErrorResponse(err, "Failed to read the products' pricing rules");
  }
}
