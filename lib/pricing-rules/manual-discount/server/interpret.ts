/**
 * Prompt → manual discount settings. The AI reads the prompt (same single-turn, JSON-only approach as the other pricing
 * cards); when the app has no AI key or the AI call fails, the word rules in ../settings read it instead. Product names
 * are then matched to active Salesforce products (read only). Nothing is created or changed anywhere.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "@/lib/config";
import { soqlEscape } from "@/lib/salesforce/client";
import type { AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { AbpcInputError } from "@/lib/pricing-rules/attribute-combination/server/context";
import { DEFAULT_SETTINGS, MAX_PRODUCTS, extractWithRules, readExtraction, type ManualDiscountSettings, type ManualExtraction, type ManualProduct } from "../settings";

type Row = Record<string, unknown>;

const SYSTEM_PROMPT = `You set up a Salesforce Revenue Cloud MANUAL DISCOUNT pricing procedure from a user's request.

A manual discount is the discount a sales rep TYPES on a quote or order line: "Discount (%)" (percent) and/or "Discount Amount" (a fixed amount off). The procedure only decides WHICH of those typed discounts it applies and to WHICH products. It never contains discount values itself.

Output ONLY one JSON object, no markdown, no explanation:
{
  "procedureName": "string or null — only if the user names the procedure",
  "percent": true/false — apply the Discount (%) typed on the line,
  "amount": true/false — apply the Discount Amount typed on the line,
  "productNames": ["product names exactly as the user wrote them"] — empty means every product,
  "includeLastTransaction": true/false — true ONLY if the user says amendment or renewal lines (priced from their last transaction) should also get the typed discount,
  "notes": ["short plain-English notes about anything ambiguous or ignored"]
}

Rules:
- If the user doesn't say percent or amount, set both true.
- "percentage only", "no flat discounts" → percent true, amount false. "fixed/flat/amount only" → amount true, percent false.
- Never invent product names. "all products", "every product" or no products mentioned → productNames [].
- If the user gives a fixed discount value for a product (e.g. "Laptop 10% off"), that is NOT a manual discount: keep the product in productNames, set the matching type true, and add a note that the rep types the actual discount on the line.
- Never invent Salesforce Ids.`;

function extractJson(text: string): Record<string, unknown> {
  try { return JSON.parse(text) as Record<string, unknown>; } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]) as Record<string, unknown>; } catch { /* fall through */ } }
    throw new Error("The AI's answer wasn't a structured extraction.");
  }
}

async function extractWithAi(apiKey: string, prompt: string): Promise<ManualExtraction> {
  const res = await new Anthropic({ apiKey }).messages.create({ model: CLAUDE_MODEL, max_tokens: 800, system: SYSTEM_PROMPT, messages: [{ role: "user", content: prompt }] });
  const block = res.content.find(b => b.type === "text");
  return readExtraction(extractJson(block && "text" in block ? block.text : ""));
}

export interface ProductMatch { name: string; matched: ManualProduct | null; candidates: ManualProduct[] }

/** Matches each name to an active product: an exact name wins, otherwise a single partial match; else the user chooses. */
export async function matchProducts(ctx: AbpcContext, names: string[]): Promise<ProductMatch[]> {
  const out: ProductMatch[] = [];
  for (const name of names.slice(0, MAX_PRODUCTS)) {
    const term = name.trim().slice(0, 80);
    const rows = await ctx.client.query<Row>(`SELECT Id, Name FROM Product2 WHERE IsActive = true AND (Name LIKE '%${soqlEscape(term)}%' OR ProductCode = '${soqlEscape(term)}') ORDER BY Name LIMIT 10`).then(r => r.records);
    const candidates = rows.map(r => ({ id: String(r.Id), name: String(r.Name ?? r.Id) }));
    const exact = candidates.filter(c => c.name.toLowerCase() === term.toLowerCase());
    out.push({ name, matched: exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null, candidates });
  }
  return out;
}

export interface Interpretation {
  source: "ai" | "rules";
  /** Why the word rules were used, when they were. */
  sourceNote: string | null;
  settings: ManualDiscountSettings;
  matches: ProductMatch[];
  notes: string[];
}

/** POST { prompt }: reads the prompt into settings the user then edits and saves. Read only. */
export async function interpretPrompt(ctx: AbpcContext, body: Record<string, unknown>): Promise<Interpretation> {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) throw new AbpcInputError("Type what the manual discount procedure should do.");
  if (prompt.length > 4000) throw new AbpcInputError("The prompt is too long (up to 4,000 characters).");

  let extraction: ManualExtraction;
  let source: Interpretation["source"] = "rules";
  let sourceNote: string | null = null;
  if (ctx.aiKey) {
    try { extraction = await extractWithAi(ctx.aiKey, prompt); source = "ai"; } catch (e) {
      extraction = extractWithRules(prompt);
      sourceNote = `The AI couldn't read the prompt (${e instanceof Error ? e.message : "unknown error"}), so the app's word rules read it. Check the settings below.`;
    }
  } else {
    extraction = extractWithRules(prompt);
    sourceNote = "No AI key is set up in the app, so the app's word rules read the prompt. Check the settings below.";
  }

  const matches = await matchProducts(ctx, extraction.productNames);
  const notes = [...extraction.notes];
  for (const m of matches) {
    if (m.matched) continue;
    notes.push(m.candidates.length ? `"${m.name}" matches ${m.candidates.length} products. Pick the right one below.` : `No active product is called "${m.name}". Search for it below, or leave it out.`);
  }
  const settings: ManualDiscountSettings = {
    procedureName: extraction.procedureName ?? DEFAULT_SETTINGS.procedureName,
    percent: extraction.percent,
    amount: extraction.amount,
    products: matches.flatMap(m => (m.matched ? [m.matched] : [])).filter((p, i, a) => a.findIndex(x => x.id === p.id) === i),
    includeLastTransaction: extraction.includeLastTransaction,
  };
  return { source, sourceNote, settings, matches, notes };
}

/** GET ?q=: active products by name or code, for the product picker. */
export async function searchProducts(ctx: AbpcContext, q: string): Promise<{ products: (ManualProduct & { code: string | null })[] }> {
  const term = q.trim().slice(0, 80);
  const where = term ? ` AND (Name LIKE '%${soqlEscape(term)}%' OR ProductCode LIKE '%${soqlEscape(term)}%')` : "";
  const rows = await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE IsActive = true${where} ORDER BY Name LIMIT 25`).then(r => r.records);
  return { products: rows.map(r => ({ id: String(r.Id), name: String(r.Name ?? r.Id), code: typeof r.ProductCode === "string" && r.ProductCode ? r.ProductCode : null })) };
}
