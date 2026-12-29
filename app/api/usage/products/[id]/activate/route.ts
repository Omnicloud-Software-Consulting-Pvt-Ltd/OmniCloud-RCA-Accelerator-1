import type { NextRequest } from "next/server";
import { UsageInputError, requireId, usageRoute } from "@/lib/usage/server/route";
import { activateUsageProducts, validateUsageProducts } from "@/lib/usage/server/business";
import { loadUsageProductConfig } from "@/lib/usage/server/productConfig";
import { usageReadiness } from "@/lib/usage/readiness";
import { clearBillingStatsCache } from "@/lib/billing/server/stats";

type Params = { params: Promise<{ id: string }> };

// POST /api/usage/products/[id]/activate — { confirm: true }. WRITES: Salesforce's Usage Product Activation API. The product is
// validated by Salesforce first in the same request; activation is only called when that validation succeeded. Afterwards the
// configuration is re-read from Salesforce so the page shows the real statuses. Success is reported only if Salesforce reports it.
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return usageRoute(req, async (client, body) => {
    const productId = requireId(id, "productId", "01t");
    if (body.confirm !== true) throw new UsageInputError("Activation must be confirmed explicitly (confirm: true).");
    const validation = await validateUsageProducts(client, [productId]);
    if (!validation.success) return { success: false, stage: "validation", validation, activation: null, config: null, readiness: null };
    const activation = await activateUsageProducts(client, [productId]);
    clearBillingStatsCache();
    const config = await loadUsageProductConfig(client, productId).catch(() => null);
    return { success: activation.success, stage: "activation", validation, activation, config, readiness: config ? usageReadiness(config) : null };
  }, "Usage product activation failed");
}
