/**
 * Prompt → one product's quantity tiers. The AI reads the prompt (same single-turn, JSON-only approach as the other
 * pricing cards); without an AI key, or if the AI fails, the word rules in ../tiers read it. The product name is then
 * matched to an active Salesforce product, and that product's selling models, list prices and the tiers it already has
 * in the org's tier schedule are read. Read only: nothing is created or changed anywhere.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "@/lib/config";
import { soqlEscape } from "@/lib/salesforce/client";
import { AbpcInputError, requireSfId, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { correctOverrides, extractWithRules, readExtraction, type TierExtraction, type TierKind, type TierRow } from "../tiers";
import type { TierSellingModel } from "./store";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const SYSTEM_PROMPT = `You read a Salesforce Revenue Cloud TIER (slab) pricing request for ONE product.

Tier pricing: each unit is priced by the quantity tier it falls in. With tiers 1-10, 11-20 and 21+, a quantity of 25 prices units 1-10 at tier 1, 11-20 at tier 2 and 21-25 at tier 3.

Output ONLY one JSON object, no markdown, no explanation:
{
  "productName": "the product name exactly as written, without any bracketed note or selling model (\"Router (One Time)\" → \"Router\"), or null",
  "tiers": [ { "from": integer >= 1, "to": integer or null (null = and above), "kind": "Percentage" | "Amount" | "Override", "value": number } ],
  "notes": ["short plain-English notes about anything ambiguous"]
}

Rules:
- Percentage = percent off the list price per unit (10% → 10). Amount = fixed amount off per unit. Override = the exact price per unit.
- "₹20 discount per unit", "₹20 off each", "reduce by ₹20" are Amount (20 off), NOT Override. Use Override only when the request states the exact price ("priced at ₹500", "override ₹500", "costs ₹500 each").
- Bounds are inclusive and tiers must not overlap: "1 to 10, 11 to 20, more than 20" → 1-10, 11-20, 21-null.
- "20 more", "above 20", "over 20", "more than 20" after a tier ending at 20 → from 21, to null. "20+" or "20 and above" → from 20, to null.
- If two tiers share a boundary (1-10 and 10-20), the shared unit belongs to the first tier: the second starts at 11. Add a note.
- Never invent tiers or values that aren't in the request; if a value is missing, use 0 and add a note.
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

export interface ProductHit { id: string; name: string; code: string | null }

export async function searchProducts(ctx: AbpcContext, q: string): Promise<{ products: ProductHit[] }> {
  const term = q.trim().slice(0, 80);
  const where = term ? ` AND (Name LIKE '%${soqlEscape(term)}%' OR ProductCode LIKE '%${soqlEscape(term)}%')` : "";
  const rows = await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE IsActive = true${where} ORDER BY Name LIMIT 25`).then(r => r.records);
  return { products: rows.map(r => ({ id: String(r.Id), name: String(r.Name ?? r.Id), code: s(r.ProductCode) })) };
}

/** Tier rows the org's tier schedule already has for a product, still in effect (Salesforce values, read only). */
export interface ExistingTier { id: string; sellingModelId: string | null; sellingModelName: string | null; from: number | null; to: number | null; tierType: string | null; value: number | null; effectiveFrom: string | null; effectiveTo: string | null }

export interface ProductDetails {
  product: { id: string; name: string; code: string | null };
  sellingModels: (TierSellingModel & { listPrice: number | null; currency: string | null })[];
  existingTiers: ExistingTier[];
}

const TIER_KIND_OF: Record<string, TierKind> = { AdjustmentPercentage: "Percentage", Percent: "Percentage", AdjustmentAmount: "Amount", Discount: "Amount", OverrideAmount: "Override", OverridePrice: "Override" };
export const kindOfTierType = (t: string | null): TierKind | null => (t ? TIER_KIND_OF[t] ?? null : null);

/** Selling models, list prices and existing tiers for one product (read only). */
export async function productDetails(ctx: AbpcContext, productId: string, scheduleId: string | null): Promise<ProductDetails> {
  const id = requireSfId(productId, "Product");
  const [p] = (await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE Id = '${soqlEscape(id)}' LIMIT 1`)).records;
  if (!p) throw new AbpcInputError("That product wasn't found in Salesforce.", 404);
  const psm = await ctx.client.query<Row>(`SELECT ProductSellingModelId, ProductSellingModel.Name, ProductSellingModel.SellingModelType FROM ProductSellingModelOption WHERE Product2Id = '${soqlEscape(id)}' ORDER BY ProductSellingModel.Name`).then(r => r.records).catch(() => [] as Row[]);
  let pbes: Row[] = [];
  for (const fields of ["UnitPrice, CurrencyIsoCode, ProductSellingModelId", "UnitPrice, ProductSellingModelId", "UnitPrice"]) {
    try { pbes = (await ctx.client.query<Row>(`SELECT ${fields} FROM PricebookEntry WHERE Product2Id = '${soqlEscape(id)}' AND Pricebook2.IsStandard = true AND IsActive = true`)).records; break; } catch { /* fewer fields */ }
  }
  const priceFor = (psmId: string) => pbes.find(e => e.ProductSellingModelId === psmId) ?? (pbes.length === 1 && !("ProductSellingModelId" in pbes[0]) ? pbes[0] : null);
  const seen = new Set<string>();
  const sellingModels = psm.flatMap(r => {
    const mid = s(r.ProductSellingModelId);
    if (!mid || seen.has(mid)) return [];
    seen.add(mid);
    const model = r.ProductSellingModel as Row | undefined;
    const e = priceFor(mid);
    return [{ id: mid, name: s(model?.Name) ?? mid, type: s(model?.SellingModelType), listPrice: n(e?.UnitPrice), currency: s(e?.CurrencyIsoCode) }];
  });
  let existingTiers: ExistingTier[] = [];
  if (scheduleId) {
    const today = new Date().toISOString().slice(0, 10);
    const rows = await ctx.client.query<Row>(`SELECT Id, ProductSellingModelId, ProductSellingModel.Name, LowerBound, UpperBound, TierType, TierValue, EffectiveFrom, EffectiveTo FROM PriceAdjustmentTier WHERE PriceAdjustmentScheduleId = '${soqlEscape(scheduleId)}' AND Product2Id = '${soqlEscape(id)}' AND (EffectiveTo = null OR EffectiveTo > ${today}T00:00:00Z) ORDER BY ProductSellingModelId, LowerBound`).then(r => r.records).catch(() => [] as Row[]);
    existingTiers = rows.map(r => ({
      id: String(r.Id), sellingModelId: s(r.ProductSellingModelId), sellingModelName: s((r.ProductSellingModel as Row | undefined)?.Name),
      from: n(r.LowerBound), to: n(r.UpperBound), tierType: s(r.TierType), value: n(r.TierValue), effectiveFrom: s(r.EffectiveFrom), effectiveTo: s(r.EffectiveTo),
    }));
  }
  return { product: { id: String(p.Id), name: String(p.Name ?? p.Id), code: s(p.ProductCode) }, sellingModels, existingTiers };
}

/** Finds the product a prompt names: exact name first, else the only partial match. A bracketed note ("Router (One Time)") isn't part of the name. */
export async function matchProduct(ctx: AbpcContext, name: string): Promise<{ productName: string; product: ProductHit | null; candidates: ProductHit[]; note: string | null }> {
  let productName = name;
  let candidates = (await searchProducts(ctx, productName)).products;
  const bare = name.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
  if (!candidates.length && bare && bare !== name) { const retry = (await searchProducts(ctx, bare)).products; if (retry.length) { candidates = retry; productName = bare; } }
  const exact = candidates.filter(c => c.name.toLowerCase() === productName.toLowerCase());
  const product = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null;
  const note = product ? null : candidates.length ? `"${productName}" matches ${candidates.length} products. Pick the right one below.` : `No active product is called "${productName}". Search for it below.`;
  return { productName, product, candidates, note };
}

export interface TierInterpretation {
  source: "ai" | "rules";
  sourceNote: string | null;
  productName: string | null;
  /** The matched product (exact name, or the only partial match); null when the user must choose. */
  product: ProductHit | null;
  candidates: ProductHit[];
  tiers: TierRow[];
  notes: string[];
}

/** POST { prompt }: reads the prompt into a product and tiers the user then edits and saves. Read only. */
export async function interpretTierPrompt(ctx: AbpcContext, body: Record<string, unknown>): Promise<TierInterpretation> {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) throw new AbpcInputError("Type the product and its quantity tiers.");
  if (prompt.length > 4000) throw new AbpcInputError("The prompt is too long (up to 4,000 characters).");
  let x: TierExtraction;
  let source: TierInterpretation["source"] = "rules";
  let sourceNote: string | null = null;
  if (ctx.aiKey) {
    try { x = correctOverrides(await extractWithAi(ctx.aiKey, prompt), prompt); source = "ai"; } catch (e) {
      x = extractWithRules(prompt);
      sourceNote = `The AI couldn't read the prompt (${e instanceof Error ? e.message : "unknown error"}), so the app's word rules read it. Check the tiers below.`;
    }
  } else {
    x = extractWithRules(prompt);
    sourceNote = "No AI key is set up in the app, so the app's word rules read the prompt. Check the tiers below.";
  }
  const notes = [...x.notes];
  let product: ProductHit | null = null;
  let candidates: ProductHit[] = [];
  if (x.productName) {
    const m = await matchProduct(ctx, x.productName);
    x = { ...x, productName: m.productName }; product = m.product; candidates = m.candidates;
    if (m.note) notes.push(m.note);
  }
  return { source, sourceNote, productName: x.productName, product, candidates, tiers: x.tiers, notes };
}
