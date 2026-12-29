import type { NextRequest } from "next/server";
import { requireId, usageRoute } from "@/lib/usage/server/route";
import { accountEntitlements } from "@/lib/usage/server/overview";

type Params = { params: Promise<{ id: string }> };

// GET /api/usage/accounts/[id]/entitlements — READ-ONLY: the account's usage entitlement buckets (grant balance, consumed, rollovers).
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return usageRoute(req, async client => ({ success: true, ...(await accountEntitlements(client, requireId(id, "accountId", "001"))) }), "Failed to read usage entitlements");
}
