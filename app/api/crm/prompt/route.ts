import type { NextRequest } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { resolveAnthropicKey } from "@/lib/config";
import { crmObjectParam, crmRoute, todayUtc } from "@/lib/crm/server/route";
import { CrmInputError } from "@/lib/crm/server/api";
import { interpretCrmPrompt } from "@/lib/crm/server/prompt";

// POST /api/crm/prompt { prompt, object } — natural language → a PREFILLED, editable create form (the user reviews it, then saves).
// Uses the user's own Setup AI key server-side when configured, otherwise the built-in parser. Salesforce is only read.
export async function POST(req: NextRequest) {
  const apiKey = resolveAnthropicKey(req);
  return crmRoute(req, async (api, body) => {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) throw new CrmInputError("Describe the record to create.");
    if (prompt.length > 4000) throw new CrmInputError("The prompt is too long (4,000 characters max).");
    const hint = crmObjectParam(typeof body.object === "string" ? body.object : "accounts");
    return { aiConfigured: !!apiKey, ...(await interpretCrmPrompt(api, prompt, hint, todayUtc(), apiKey ? new Anthropic({ apiKey }) : null)) };
  }, "The prompt couldn't be interpreted");
}
