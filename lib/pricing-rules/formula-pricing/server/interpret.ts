/**
 * AI prompt → proposed formulas for the Formula card. Reads the prompt (Claude with the user's key, else the rules-based
 * reader), checks every formula with the card's own parser, and resolves each named product against the org's ACTIVE
 * products (exact name first, then partial). Nothing is saved: the user reviews, fixes product choices and adds them.
 */
import { soqlEscape } from "@/lib/salesforce/client";
import { AbpcInputError, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { describeProductAiError } from "@/lib/products/ai/anthropicError";
import { extractFormulasWithAi, extractFormulasWithoutAi, termUnitWarning, type ExtractedFormulas } from "../ai";
import { evaluate, parseFormula } from "../formula";
import { describeFormula, type FormulaDescription } from "../analysis";

type Row = Record<string, unknown>;
export interface ProductMatch { asked: string; status: "matched" | "choose" | "missing"; product: { id: string; name: string; code: string | null } | null; candidates: { id: string; name: string; code: string | null }[]; note: string | null }
export interface FormulaProposal {
  name: string; formula: string; meaning: string; description: string;
  /** Read from the formula itself: inputs, output, pricing basis, conditions, kind, amounts, quantity dependency. */
  analysis: FormulaDescription;
  /** 1-based calculation order (the order the rules were described in). */
  order: number;
  appliesToAll: boolean;
  /** No products named and not "every product": the user must pick products before adding. */
  needsProducts: boolean;
  products: ProductMatch[];
  valid: boolean; error: string | null; salesforce: string | null;
  /** The formula on sample values (List Price 1000, Quantity 2, Unit Cost 600) — to sanity-check the reading. */
  example: number | null;
}
export interface InterpretResult { source: "ai" | "rules"; aiAvailable: boolean; proposals: FormulaProposal[]; notes: string[]; unsupported: string[] }

async function resolveProduct(ctx: AbpcContext, asked: string): Promise<ProductMatch> {
  const shape = (r: Row) => ({ id: String(r.Id), name: String(r.Name), code: typeof r.ProductCode === "string" ? r.ProductCode : null });
  const exact = (await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE IsActive = true AND (Name = '${soqlEscape(asked)}' OR ProductCode = '${soqlEscape(asked)}') LIMIT 5`)).records.map(shape);
  if (exact.length === 1) return { asked, status: "matched", product: exact[0], candidates: [], note: null };
  if (exact.length > 1) return { asked, status: "choose", product: null, candidates: exact, note: `Several active products are named "${asked}".` };
  const like = (await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE IsActive = true AND Name LIKE '%${soqlEscape(asked)}%' ORDER BY Name LIMIT 8`)).records.map(shape);
  if (like.length === 1) return { asked, status: "matched", product: like[0], candidates: [], note: `Matched "${asked}" to ${like[0].name}.` };
  if (like.length > 1) return { asked, status: "choose", product: null, candidates: like, note: `"${asked}" matches several products — pick one.` };
  return { asked, status: "missing", product: null, candidates: [], note: `No active product matches "${asked}".` };
}

export async function interpretFormulaPrompt(ctx: AbpcContext, body: Record<string, unknown>): Promise<InterpretResult> {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) throw new AbpcInputError("Describe the pricing you want first.");
  if (prompt.length > 4000) throw new AbpcInputError("The description is too long (4000 characters at most).");
  let extracted: ExtractedFormulas;
  if (ctx.aiKey) {
    try { extracted = await extractFormulasWithAi(ctx.aiKey, prompt); }
    catch (e) { const d = describeProductAiError(e); throw new AbpcInputError(d.message, d.status); }
  } else extracted = extractFormulasWithoutAi(prompt);

  const cache = new Map<string, Promise<ProductMatch>>();
  const proposals = await Promise.all(extracted.formulas.map(async (f, i): Promise<FormulaProposal> => {
    const parsed = parseFormula(f.formula);
    const products = await Promise.all(f.products.map(p => { const k = p.toLowerCase(); if (!cache.has(k)) cache.set(k, resolveProduct(ctx, p)); return cache.get(k)!; }));
    const example = parsed.ok ? Math.round(evaluate(parsed) * 100) / 100 : null;
    return {
      name: f.name, formula: f.formula, meaning: f.meaning, description: f.description, appliesToAll: f.appliesToAll,
      analysis: describeFormula(f.formula), order: i + 1,
      needsProducts: !f.appliesToAll && f.products.length === 0,
      products, valid: parsed.ok, error: parsed.ok ? null : parsed.error, salesforce: parsed.ok ? parsed.tags : null,
      example: example !== null && Number.isFinite(example) ? example : null,
    };
  }));
  // Subscription Term is stored in each product's own term unit (years for yearly selling models): flag month-style thresholds.
  const notes = [...extracted.notes];
  const termProducts = proposals.filter(p => /Subscription Term/.test(p.formula)).flatMap(p => p.products.filter(m => m.product).map(m => ({ p, m: m.product! })));
  if (termProducts.length) {
    const ids = [...new Set(termProducts.map(t => t.m.id))].map(id => `'${soqlEscape(id)}'`).join(",");
    const units = new Map<string, string>();
    try {
      for (const r of (await ctx.client.query<Row>(`SELECT Product2Id, ProductSellingModel.PricingTermUnit FROM ProductSellingModelOption WHERE Product2Id IN (${ids})`)).records) {
        const u = (r.ProductSellingModel as Row | null)?.PricingTermUnit; if (typeof u === "string") units.set(String(r.Product2Id), u);
      }
    } catch { /* selling models unreadable: no check */ }
    for (const t of termProducts) { const w = termUnitWarning(t.p.formula, t.m.name, units.get(t.m.id) ?? null); if (w && !notes.includes(w)) notes.push(w); }
  }
  return { source: extracted.source, aiAvailable: !!ctx.aiKey, proposals, notes, unsupported: extracted.unsupported };
}
