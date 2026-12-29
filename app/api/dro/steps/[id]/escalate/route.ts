import type { NextRequest } from "next/server";
import { DroInputError, droRoute, requireId } from "@/lib/dro/server/route";
import { escalateStep, escalationTargets } from "@/lib/dro/server/escalation";

// GET  /api/dro/steps/:id/escalate — the queues / users a step can be reassigned to (read-only).
// POST /api/dro/steps/:id/escalate — { reassignTo?: queue / user name or Id, notify: boolean, note?, confirm: true }. Jeopardy escalation
// Salesforce doesn't do itself: reassigns the step (AssignedToId + OwnerId, read back) and/or posts a Chatter notification @mentioning
// the assignee on the order.
export async function GET(req: NextRequest) {
  return droRoute(req, async client => ({ success: true, targets: await escalationTargets(client) }), "Couldn't read queues and users");
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Escalating a step changes Salesforce — confirm it first.");
    const reassignTo = typeof body.reassignTo === "string" && body.reassignTo.trim() ? body.reassignTo.trim() : null;
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) || null : null;
    return { success: true, ...(await escalateStep(client, requireId(id, "Step Id"), { reassignTo, notify: body.notify === true, note })) };
  }, "Step escalation failed");
}
