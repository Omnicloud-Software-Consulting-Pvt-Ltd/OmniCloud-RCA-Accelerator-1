import type { NextRequest } from "next/server";
import { DroInputError, droRoute } from "@/lib/dro/server/route";
import { createBlueprint } from "@/lib/dro/server/builder";
import { normalizeBlueprint } from "@/lib/dro/blueprint";

// POST /api/dro/builder/create — { blueprint, confirm: true }. WRITES: re-validates, then creates the group, steps, dependencies,
// scenarios, rules and workspace in ONE all-or-nothing Composite request (Salesforce rolls everything back on any error).
export async function POST(req: NextRequest) {
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Creating the orchestration writes to Salesforce — confirm it first.");
    return createBlueprint(client, normalizeBlueprint(body.blueprint));
  }, "Creating the orchestration failed");
}
