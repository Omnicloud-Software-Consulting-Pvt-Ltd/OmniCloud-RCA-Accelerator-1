import type { NextRequest } from "next/server";
import { droRoute } from "@/lib/dro/server/route";
import { resolveBlueprint } from "@/lib/dro/server/builder";
import { normalizeBlueprint } from "@/lib/dro/blueprint";

// POST /api/dro/builder/validate — { blueprint }. READ-ONLY: app checks + every name resolved against the org + the exact Composite
// request that Create would send.
export async function POST(req: NextRequest) {
  return droRoute(req, async (client, body) => ({ success: true, ...(await resolveBlueprint(client, normalizeBlueprint(body.blueprint))) }), "Validation failed");
}
