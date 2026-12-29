import type { NextRequest } from "next/server";
import { DroInputError, droRoute, requireId } from "@/lib/dro/server/route";
import { recoverStep } from "@/lib/dro/server/runtime";
import { RECOVERY, type RecoveryAction } from "@/lib/dro/orchestration";

// POST /api/dro/steps/:id/recover — { action: retry | skip | complete | hold | resume, confirm: true }. WRITES FulfillmentStep.State
// (the control DRO exposes for operator recovery) after checking the transition against the step's current state; returns the state
// read back from Salesforce.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Recovering a step changes Salesforce — confirm it first.");
    const action = typeof body.action === "string" && Object.prototype.hasOwnProperty.call(RECOVERY, body.action) ? (body.action as RecoveryAction) : null;
    if (!action) throw new DroInputError(`action must be one of ${Object.keys(RECOVERY).join(", ")}.`);
    const flowDefinitionName = typeof body.flowDefinitionName === "string" ? body.flowDefinitionName : null;
    return { success: true, action, ...(await recoverStep(client, requireId(id, "Step Id"), action, { flowDefinitionName })) };
  }, "Step recovery failed");
}
