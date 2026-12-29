import type { NextRequest } from "next/server";
import { routeOrderToQuoteProcedure } from "@/lib/billing/server/orderBilling";
import { orderBillingMutation, tokenOf } from "@/lib/billing/server/orderBillingRoute";

type Params = { params: Promise<{ id: string }> };

// POST /api/billing/orders/[id]/route-procedure — { stateToken }. On the user's explicit request: sets up order routing to the
// quote's pricing procedure (Order field, context mapping, Order procedure plan — skipped when already there), copies the
// procedure to the order and re-prices it. Nothing is activated; the result says whether the order now matches its quote.
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return orderBillingMutation(req, (client, body) => routeOrderToQuoteProcedure(client, id, tokenOf(body)), "Failed to price the order with the quote's procedure");
}
