/**
 * Prompt → one product's volume bands. The AI reads the prompt (same single-turn, JSON-only approach as the other pricing
 * cards); without an AI key, or if the AI fails, the word rules shared with the tier card read it. The product is matched
 * to an active Salesforce product. Read only: nothing is created or changed anywhere.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "@/lib/config";
import { AbpcInputError, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { matchProduct, type ProductHit, type TierInterpretation } from "@/lib/pricing-rules/tier-shared/server/interpret";
import { correctOverrides, extractWithRules, readExtraction, type TierExtraction } from "@/lib/pricing-rules/tier-shared/tiers";

export type VolumeInterpretation = TierInterpretation;

const SYSTEM_PROMPT = `You read a Salesforce Revenue Cloud VOLUME (range) pricing request for ONE product.

Volume pricing: EVERY unit on the line gets the rate of the band the line's total quantity falls in. With bands 1-10 (10% off) and 11-20 (20% off), a quantity of 15 prices all 15 units at 20% off.

Output ONLY one JSON object, no markdown, no explanation:
{
  "productName": "the product name exactly as written, without any bracketed note or selling model (\"Router (One Time)\" → \"Router\"), or null",
  "tiers": [ { "from": integer >= 1, "to": integer or null (null = and above), "kind": "Percentage" | "Amount" | "Override", "value": number } ],
  "notes": ["short plain-English notes about anything ambiguous"]
}

Rules:
- Percentage = percent off the list price per unit (10% → 10). Amount = fixed amount off per unit. Override = the exact price per unit.
- "₹20 discount per unit", "₹20 off each", "reduce by ₹20" are Amount (20 off), NOT Override. Use Override only when the request states the exact price ("priced at ₹500", "override ₹500", "costs ₹500 each").
- Bounds are inclusive and bands must not overlap: "1 to 10, 11 to 20, more than 20" → 1-10, 11-20, 21-null.
- "20 more", "above 20", "over 20", "more than 20" after a band ending at 20 → from 21, to null. "20+" or "20 and above" → from 20, to null.
- If two bands share a boundary (1-10 and 10-20), the shared quantity belongs to the first band: the second starts at 11. Add a note.
- Never invent bands or values that aren't in the request; if a value is missing, use 0 and add a note.
- Never invent product names or Salesforce Ids.`;

function extractJson(text: string): Record<string, unknown> {
  try { return JSON.parse(text) as Record<string, unknown>; } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]) as Record<string, unknown>; } catch { /* fall through */ } }
    throw new Error("The AI's answer wasn't a structured extraction.");
  }
}

async function extractWithAi(apiKey: string, prompt: string): Promise<TierExtraction> {
  const res = await new Anthropic({ apiKey }).messages.create({ model: CLAUDE_MODEL, max_tokens: 1200, system: SYSTEM_PROMPT, messages: [{ role: "user", content: prompt }] });
  const block = res.content.find(b => b.type === "text");
  return readExtraction(extractJson(block && "text" in block ? block.text : ""));
}

/** POST { prompt }: reads the prompt into a product and its volume bands the user then edits and saves. Read only. */
export async function interpretVolumePrompt(ctx: AbpcContext, body: Record<string, unknown>): Promise<VolumeInterpretation> {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) throw new AbpcInputError("Type the product and its volume bands.");
  if (prompt.length > 4000) throw new AbpcInputError("The prompt is too long (up to 4,000 characters).");
  let x: TierExtraction;
  let source: VolumeInterpretation["source"] = "rules";
  let sourceNote: string | null = null;
  if (ctx.aiKey) {
    try { x = correctOverrides(await extractWithAi(ctx.aiKey, prompt), prompt); source = "ai"; } catch (e) {
      x = extractWithRules(prompt);
      sourceNote = `The AI couldn't read the prompt (${e instanceof Error ? e.message : "unknown error"}), so the app's word rules read it. Check the bands below.`;
    }
  } else {
    x = extractWithRules(prompt);
    sourceNote = "No AI key is set up in the app, so the app's word rules read the prompt. Check the bands below.";
  }
  const notes = x.notes.map(n => n.replace(/\btiers?\b/g, m => (m === "tier" ? "band" : "bands")));
  let product: ProductHit | null = null;
  let candidates: ProductHit[] = [];
  if (x.productName) {
    const m = await matchProduct(ctx, x.productName);
    x = { ...x, productName: m.productName }; product = m.product; candidates = m.candidates;
    if (m.note) notes.push(m.note);
  }
  return { source, sourceNote, productName: x.productName, product, candidates, tiers: x.tiers, notes };
}
