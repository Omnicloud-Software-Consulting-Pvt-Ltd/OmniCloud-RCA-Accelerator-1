import type { NextRequest } from "next/server";
import { droRoute, requireId } from "@/lib/dro/server/route";
import { readActual, readinessForOrder } from "@/lib/dro/server/fulfillment";

// GET /api/dro/readiness?orderId=801… — READ-ONLY: what each order line will do in DRO (decomposition rules → fulfillment products →
// scenarios → steps), the errors that would make fulfillment incomplete, the duplicate-submission decision, and what Salesforce has
// created so far for the order (request, fulfillment order lines, plan step count).
export async function GET(req: NextRequest) {
  return droRoute(req, async client => {
    const orderId = requireId(req.nextUrl.searchParams.get("orderId"), "orderId", "801");
    const [check, actual] = await Promise.all([readinessForOrder(client, orderId), readActual(client, orderId)]);
    return { success: true, ...check, actual };
  }, "Failed to check the order's DRO readiness");
}
