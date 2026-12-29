import type { NextRequest } from "next/server";
import { UsageInputError, requireId, usageRoute } from "@/lib/usage/server/route";
import { assetUsageDetails } from "@/lib/usage/server/business";

type Params = { params: Promise<{ id: string }> };

// GET /api/usage/assets/[id]/usage-details?effectiveDate=YYYY-MM-DD — READ-ONLY: Salesforce's asset usage details (grants,
// entitlement balances and consumption for the asset on that date).
export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return usageRoute(req, async client => {
    const date = req.nextUrl.searchParams.get("effectiveDate") ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UsageInputError("effectiveDate must be YYYY-MM-DD.");
    return { success: true, details: await assetUsageDetails(client, requireId(id, "assetId", "02i"), date) };
  }, "Failed to read asset usage details");
}
