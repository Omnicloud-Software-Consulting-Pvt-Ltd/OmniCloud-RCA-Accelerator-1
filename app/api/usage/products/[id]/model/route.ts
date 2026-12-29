import type { NextRequest } from "next/server";
import { UsageInputError, requireId, usageRoute } from "@/lib/usage/server/route";
import { usageModelTypeOptions } from "@/lib/usage/server/overview";
import { clearBillingStatsCache } from "@/lib/billing/server/stats";

type Params = { params: Promise<{ id: string }> };

// PATCH /api/usage/products/[id]/model — { usageModelType, confirm: true }. WRITES Product2.UsageModelType (guided setup step 2 for
// an existing product). The value must be one of the org's own picklist values; the product is read back to confirm the save.
export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return usageRoute(req, async (client, body) => {
    const productId = requireId(id, "productId", "01t");
    if (body.confirm !== true) throw new UsageInputError("Changing the usage model type must be confirmed explicitly (confirm: true).");
    const value = typeof body.usageModelType === "string" ? body.usageModelType : "";
    const options = await usageModelTypeOptions(client);
    if (!options.some(o => o.value === value)) throw new UsageInputError(`"${value}" isn't a Usage Model Type in this org (${options.map(o => o.value).join(", ")}).`);
    await client.request(`/sobjects/Product2/${productId}`, { method: "PATCH", body: JSON.stringify({ UsageModelType: value }) });
    const back = (await client.query<{ UsageModelType: string | null }>(`SELECT UsageModelType FROM Product2 WHERE Id = '${productId}'`)).records[0];
    clearBillingStatsCache();
    if (back?.UsageModelType !== value) return { success: false, error: "Salesforce accepted the update but the product doesn't show the new Usage Model Type." };
    return { success: true, usageModelType: back.UsageModelType };
  }, "Failed to set the usage model type");
}
