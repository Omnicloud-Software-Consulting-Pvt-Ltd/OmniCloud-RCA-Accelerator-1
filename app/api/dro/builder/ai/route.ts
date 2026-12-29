import { NextResponse, type NextRequest } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { resolveAnthropicKey } from "@/lib/config";
import { DroInputError, droRoute } from "@/lib/dro/server/route";
import { aiBlueprint } from "@/lib/dro/server/builder";
import { BILLING_AI_KEY_MESSAGE, describeBillingAiError } from "@/lib/billing/server/ai";

// POST /api/dro/builder/ai — { prompt }. Natural language → an EDITABLE orchestration blueprint, validated against the org (names are
// resolved by querying Salesforce; AI-supplied names are never trusted). The user's own Setup key is used server-side. Nothing is written.
export async function POST(req: NextRequest) {
  const apiKey = resolveAnthropicKey(req);
  if (!apiKey) return NextResponse.json({ success: false, error: BILLING_AI_KEY_MESSAGE, code: "AI_NOT_CONFIGURED", possibleCause: "Add an Anthropic API key in Setup, or start from a template / the manual builder." }, { status: 503 });
  return droRoute(req, async (client, body) => {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) throw new DroInputError("Describe the fulfillment flow.");
    if (prompt.length > 6000) throw new DroInputError("The prompt is too long (6,000 characters max).");
    try { return { success: true, ...(await aiBlueprint(client, new Anthropic({ apiKey }), prompt)) }; }
    catch (e) {
      if (e instanceof Anthropic.APIError) throw new DroInputError(describeBillingAiError(e).message);
      throw e;
    }
  }, "The prompt couldn't be interpreted");
}
