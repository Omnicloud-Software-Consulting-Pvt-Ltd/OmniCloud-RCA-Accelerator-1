import type { NextRequest } from "next/server";
import { requireId, usageRoute } from "@/lib/usage/server/route";
import { loadUsageProductConfig } from "@/lib/usage/server/productConfig";
import { usageReadiness } from "@/lib/usage/readiness";

type Params = { params: Promise<{ id: string }> };

// GET /api/usage/products/[id]/config — READ-ONLY: the product's whole usage configuration from Salesforce plus the app's
// completeness checks (labelled as app checks; Salesforce validation is a separate, explicit call).
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return usageRoute(req, async client => {
    const config = await loadUsageProductConfig(client, requireId(id, "productId", "01t"));
    return { success: true, config, readiness: usageReadiness(config) };
  }, "Failed to read the usage product configuration");
}
