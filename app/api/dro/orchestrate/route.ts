import type { NextRequest } from "next/server";
import { DroInputError, droRoute, requireId } from "@/lib/dro/server/route";
import { submitToOrchestration } from "@/lib/dro/server/runtime";
import { submitVerified } from "@/lib/dro/server/fulfillment";
import { FULFILLMENT_ADAPTERS, FULFILLMENT_PRIORITIES, INTAKE_TYPES, PRIORITY_LIMIT_ACTIONS } from "@/lib/dro/orchestration";

// POST /api/dro/orchestrate — { salesTransactionId, mode: "orchestrate" | "decompose", confirm: true, fulfillmentAdapter?, intakeRequestType?,
// fulfillmentPriority?, priorityLimitAction?, allowOverrideOfPointOfNoReturn? }. WRITES: submits the order / quote to DRO through
// Salesforce's invocable action and returns Salesforce's response (parsed, never upgraded to success). Requires an explicit confirm flag.
export async function POST(req: NextRequest) {
  return droRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new DroInputError("Submitting to orchestration changes Salesforce — confirm it first.");
    const id = requireId(body.salesTransactionId, "salesTransactionId");
    if (!/^(801|0Q0|1Os)/.test(id)) throw new DroInputError("Pick an order (801…), quote (0Q0…) or order summary (1Os…).");
    const mode = body.mode === "decompose" ? "decompose" : body.mode === "orchestrate" ? "orchestrate" : body.mode === "verified" ? "verified" : null;
    if (!mode) throw new DroInputError("mode must be \"verified\", \"orchestrate\" or \"decompose\".");
    const oneOf = <T extends readonly string[]>(v: unknown, values: T, label: string): T[number] | null => {
      if (v === undefined || v === null || v === "") return null;
      if (typeof v === "string" && (values as readonly string[]).includes(v)) return v as T[number];
      throw new DroInputError(`${label} must be one of ${values.join(", ")}.`);
    };
    const options = {
      salesTransactionId: id,
      fulfillmentAdapter: oneOf(body.fulfillmentAdapter, FULFILLMENT_ADAPTERS, "fulfillmentAdapter") ?? "StandardOrder",
      intakeRequestType: oneOf(body.intakeRequestType, INTAKE_TYPES, "intakeRequestType"),
      fulfillmentPriority: oneOf(body.fulfillmentPriority, FULFILLMENT_PRIORITIES, "fulfillmentPriority"),
      priorityLimitAction: oneOf(body.priorityLimitAction, PRIORITY_LIMIT_ACTIONS, "priorityLimitAction"),
      allowOverrideOfPointOfNoReturn: typeof body.allowOverrideOfPointOfNoReturn === "boolean" ? body.allowOverrideOfPointOfNoReturn : null,
    };
    // "verified" (orders): readiness check → decomposeSalesTransaction when any line decomposes → orchestrateSalesTransaction → read-back.
    if (mode === "verified") {
      if (!id.startsWith("801")) throw new DroInputError("Verified submit works on orders (801…). Use orchestrate / decompose for quotes and order summaries.");
      return { success: true, ...(await submitVerified(client, options)) };
    }
    return { success: true, ...(await submitToOrchestration(client, { ...options, mode })) };
  }, "Submitting to orchestration failed");
}
