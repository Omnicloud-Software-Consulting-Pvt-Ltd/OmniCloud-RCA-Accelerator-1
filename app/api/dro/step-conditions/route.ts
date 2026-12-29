import type { NextRequest } from "next/server";
import { DroInputError, droRoute, requireId } from "@/lib/dro/server/route";
import { setStepCondition, stepConditions } from "@/lib/dro/server/conditions";
import { normalizeCondition } from "@/lib/dro/blueprint";

// GET /api/dro/step-conditions[?groupId=|?stepId=] — READ-ONLY: step definition groups, and one group's steps with their
// "runs only when …" conditions in plain terms (product names, actions).
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const groupId = sp.get("groupId");
  const stepId = sp.get("stepId");
  return droRoute(req, async client => ({ success: true, ...(await stepConditions(client, { groupId: groupId ? requireId(groupId, "groupId") : null, stepId: stepId ? requireId(stepId, "stepId") : null })) }), "Failed to load step conditions");
}

// POST /api/dro/step-conditions — { stepId, condition: { logic, rules: [{ field, operator, value }] } | null, confirm: true }.
// WRITES the step definition's condition (null removes it) and returns it read back from Salesforce.
export async function POST(req: NextRequest) {
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Changing a step's condition changes Salesforce — confirm it first.");
    const stepId = requireId(body.stepId, "stepId");
    const condition = body.condition === null ? null : normalizeCondition(body.condition);
    if (body.condition !== null && !condition) throw new DroInputError("The condition has no rules — add one, or send null to remove the condition.");
    return { success: true, ...(await setStepCondition(client, stepId, condition)) };
  }, "Saving the step condition failed");
}
