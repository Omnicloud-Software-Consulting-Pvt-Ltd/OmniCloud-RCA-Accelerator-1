import type { NextRequest } from "next/server";
import { usageRoute } from "@/lib/usage/server/route";
import { consumptionProblems } from "@/lib/usage/server/overview";

// GET /api/usage/consumption — READ-ONLY: consumption processing problems Salesforce recorded (failed journals, rating, invoicing).
export async function GET(req: NextRequest) {
  return usageRoute(req, async client => ({ success: true, problems: await consumptionProblems(client) }), "Failed to read consumption status");
}
