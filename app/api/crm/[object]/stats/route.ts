import type { NextRequest } from "next/server";
import { crmObjectParam, crmRoute } from "@/lib/crm/server/route";
import { crmStats } from "@/lib/crm/server/stats";

type Params = { params: Promise<{ object: string }> };

// GET /api/crm/[object]/stats — live record counts for the stat tiles + the most recently created records.
export async function GET(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async api => crmStats(api, crmObjectParam(object)), "Couldn't load stats");
}
