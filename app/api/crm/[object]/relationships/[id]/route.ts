import type { NextRequest } from "next/server";
import { crmRoute } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { crmRelationships } from "@/lib/crm/server/records";

type Params = { params: Promise<{ object: string; id: string }> };

// GET /api/crm/[accounts|contacts]/relationships/[id] — the Relationship Map's related records (read-only).
export async function GET(req: NextRequest, { params }: Params) {
  const { object, id } = await params;
  return crmRoute(req, async api => {
    if (object !== "accounts" && object !== "contacts") throw new CrmInputError("The Relationship Map is available for Accounts and Contacts.");
    return crmRelationships(api, object, id);
  }, "Couldn't load the relationships");
}
