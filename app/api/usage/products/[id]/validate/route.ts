import type { NextRequest } from "next/server";
import { requireId, usageRoute } from "@/lib/usage/server/route";
import { validateUsageProducts } from "@/lib/usage/server/business";

type Params = { params: Promise<{ id: string }> };

// POST /api/usage/products/[id]/validate — Salesforce's Usage Product Validation API for this product. Validation doesn't change
// any record. Returns Salesforce's verdict with each error / warning tied to the records Salesforce named.
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return usageRoute(req, async client => ({ success: true, validation: await validateUsageProducts(client, [requireId(id, "productId", "01t")]) }), "Usage product validation failed");
}
