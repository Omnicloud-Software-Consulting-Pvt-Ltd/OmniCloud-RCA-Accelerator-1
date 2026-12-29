import type { NextRequest } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { resolveAnthropicKey } from "@/lib/config";
import { crmObjectParam, crmRoute, todayUtc } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { interpretCrmPlan } from "@/lib/crm/server/plan";

// POST /api/crm/plan { prompt, object } — "Create with AI": one prompt → every Account / Contact / Lead / Opportunity / Case it
// describes, linked to each other, each validated against the org. Uses the user's own Setup AI key when configured, else the
// built-in parser. Salesforce is only READ — the records are created afterwards, one by one, after the user reviews the plan.
export async function POST(req: NextRequest) {
  const apiKey = resolveAnthropicKey(req);
  return crmRoute(req, async (api, body) => {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) throw new CrmInputError("Describe the records to create.");
    if (prompt.length > 6000) throw new CrmInputError("The prompt is too long (6,000 characters max).");
    const hint = crmObjectParam(typeof body.object === "string" ? body.object : "accounts");
    return { aiConfigured: !!apiKey, ...(await interpretCrmPlan(api, prompt, hint, todayUtc(), apiKey ? new Anthropic({ apiKey }) : null)) };
  }, "The prompt couldn't be interpreted");
}
