import type { NextRequest } from "next/server";
import { crmObjectParam, crmRoute } from "@/lib/crm/server/route";
import { crmMeta } from "@/lib/crm/server/api";

type Params = { params: Promise<{ object: string }> };

// GET /api/crm/[object]/meta — the org's own picklist values/defaults for the form, and which mapped fields this user can't write.
export async function GET(req: NextRequest, { params }: Params) {
  const { object } = await params;
  return crmRoute(req, async api => crmMeta(api, crmObjectParam(object)), "Couldn't load the object's fields");
}
