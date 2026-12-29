import type { NextRequest } from "next/server";
import { droRoute, requireId } from "@/lib/dro/server/route";
import { listOrders, orderStatus } from "@/lib/dro/server/runtime";

// GET /api/dro/orders[?q=] — READ-ONLY: recent orders with their latest DRO fulfillment request (decomposition / plan / assetization status).
// GET /api/dro/orders?id=801… — READ-ONLY: that one order and its latest fulfillment request ({ order: null } when it doesn't exist).
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (id) return droRoute(req, async client => ({ success: true, order: await orderStatus(client, requireId(id, "Order Id")) }), "Failed to load the order");
  return droRoute(req, async client => ({ success: true, orders: await listOrders(client, { q: req.nextUrl.searchParams.get("q") }) }), "Failed to load orders");
}
