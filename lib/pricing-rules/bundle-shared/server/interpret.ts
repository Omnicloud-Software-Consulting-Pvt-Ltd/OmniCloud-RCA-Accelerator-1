/**
 * Prompt → one bundle's component adjustments. The AI reads the prompt (same single-turn, JSON-only approach as the other
 * pricing cards); without an AI key, or if the AI fails, the word rules in ../bundle read it. The bundle is matched to a
 * real bundle in Salesforce (a product with ProductRelatedComponent children), and component names are matched to its
 * real components — never invented. Read only: nothing is created or changed anywhere.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "@/lib/config";
import { soqlEscape } from "@/lib/salesforce/client";
import { AbpcInputError, requireSfId, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { resolveQuoteCurrency } from "@/lib/quotes/server/currency";
import { extractWithRules, matchComponents, readExtraction, type BundleComponent, type BundleExtraction, type ComponentAdjustment } from "../bundle";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const SYSTEM_PROMPT = `You read a Salesforce Revenue Cloud BUNDLE pricing request for ONE bundle.

A bundle adjustment changes a component's price when that component is sold INSIDE the bundle: a percent off, a fixed amount off, or an override (exact) price.

Output ONLY one JSON object, no markdown, no explanation:
{
  "bundleName": "the bundle name exactly as written, or null",
  "items": [ { "name": "component name exactly as written", "kind": "Percentage" | "Amount" | "Override", "value": number } ],
  "all": { "kind": "Percentage" | "Amount" | "Override", "value": number } or null — only when the request says all/every/other components,
  "bundle": { "kind": "Percentage" | "Amount" | "Override", "value": number } or null — only when the request prices the WHOLE bundle itself (e.g. "10% off the whole bundle", "bundle price ₹45,000"), never spread over components,
  "notes": ["short plain-English notes about anything ambiguous"]
}

Rules:
- Percentage = percent off (10% off → 10). Amount = fixed amount off per unit. Override = the exact price per unit.
- An increase ("₹50 more", "10% increase") is not a discount: give it as a NEGATIVE value (Amount -50, Percentage -10) and add a note that a higher price must be set as Price Override.
- Never invent components, values or Salesforce Ids.`;

function extractJson(text: string): Record<string, unknown> {
  try { return JSON.parse(text) as Record<string, unknown>; } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]) as Record<string, unknown>; } catch { /* fall through */ } }
    throw new Error("The AI's answer wasn't a structured extraction.");
  }
}

async function extractWithAi(apiKey: string, prompt: string): Promise<BundleExtraction> {
  const res = await new Anthropic({ apiKey }).messages.create({ model: CLAUDE_MODEL, max_tokens: 1200, system: SYSTEM_PROMPT, messages: [{ role: "user", content: prompt }] });
  const block = res.content.find(b => b.type === "text");
  return readExtraction(extractJson(block && "text" in block ? block.text : ""));
}

export interface BundleHit { id: string; name: string; code: string | null }

/** Active bundles (products with components) by name or code. */
export async function searchBundles(ctx: AbpcContext, q: string): Promise<{ bundles: BundleHit[] }> {
  const term = q.trim().slice(0, 80);
  const where = term ? ` AND (ParentProduct.Name LIKE '%${soqlEscape(term)}%' OR ParentProduct.ProductCode LIKE '%${soqlEscape(term)}%')` : "";
  const rows = await ctx.client.query<Row>(`SELECT ParentProductId, ParentProduct.Name, ParentProduct.ProductCode FROM ProductRelatedComponent WHERE ChildProductId != null AND ParentProduct.IsActive = true${where} ORDER BY ParentProduct.Name LIMIT 200`).then(r => r.records);
  const seen = new Map<string, BundleHit>();
  for (const r of rows) {
    const id = s(r.ParentProductId), p = r.ParentProduct as Row | undefined;
    if (id && !seen.has(id)) seen.set(id, { id, name: s(p?.Name) ?? id, code: s(p?.ProductCode) });
  }
  return { bundles: [...seen.values()].slice(0, 25) };
}

/** Adjustment rows the org's bundle schedule already has under this bundle as the root (any level), still in effect. */
export interface ExistingBundleRow { id: string; productId: string; productName: string | null; parentProductId: string | null; parentName: string | null; adjustmentType: string | null; value: number | null; effectiveFrom: string | null; effectiveTo: string | null }

export interface BundleDetails {
  bundle: { id: string; name: string; code: string | null; listPrice: number | null };
  components: BundleComponent[];
  existingRows: ExistingBundleRow[];
  currency: string | null;
}

/** How deep sub-bundles are followed (Salesforce bundles are rarely deeper than 3). */
const MAX_LEVEL = 4;

/** Standard-price-book list price per product: the highest real price, so a ₹0 placeholder entry doesn't hide it. */
async function listPrices(ctx: AbpcContext, ids: string[]): Promise<{ priceOf: (id: string) => number | null; currency: string | null }> {
  let pbes: Row[] = [];
  if (ids.length) {
    const list = ids.map(x => `'${soqlEscape(x)}'`).join(",");
    for (const fields of ["Product2Id, UnitPrice, CurrencyIsoCode", "Product2Id, UnitPrice"]) {
      try { pbes = (await ctx.client.query<Row>(`SELECT ${fields} FROM PricebookEntry WHERE Product2Id IN (${list}) AND Pricebook2.IsStandard = true AND IsActive = true`)).records; break; } catch { /* fewer fields */ }
    }
  }
  return {
    priceOf: (pid: string) => pbes.filter(e => e.Product2Id === pid).map(e => n(e.UnitPrice)).filter((x): x is number => x !== null).sort((a, b) => b - a)[0] ?? null,
    currency: s(pbes.find(e => s(e.CurrencyIsoCode))?.CurrencyIsoCode),
  };
}

/** One bundle's direct component rows (DoesBundlePriceIncludeChild isn't on every org: read it when it exists). */
async function componentRows(ctx: AbpcContext, parentIds: string[]): Promise<Row[]> {
  if (!parentIds.length) return [];
  const list = parentIds.map(x => `'${soqlEscape(x)}'`).join(",");
  for (const extra of [", DoesBundlePriceIncludeChild", ""]) {
    try { return (await ctx.client.query<Row>(`SELECT ParentProductId, ParentProduct.Name, ChildProductId, ChildProduct.Name, ChildProduct.ProductCode, Quantity, Sequence${extra} FROM ProductRelatedComponent WHERE ParentProductId IN (${list}) AND ChildProductId != null ORDER BY Sequence, ChildProduct.Name`)).records; }
    catch (e) { if (!extra) throw e; }
  }
  return [];
}

/**
 * A bundle's real components, with quantity and list price, INCLUDING the components of any sub-bundle inside it (nested
 * bundles), each tagged with the bundle it sits in directly; and the adjustment rows already in effect under this root (read only).
 */
export async function bundleDetails(ctx: AbpcContext, bundleId: string, scheduleId: string | null): Promise<BundleDetails> {
  const id = requireSfId(bundleId, "Bundle");
  const [p] = (await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE Id = '${soqlEscape(id)}' LIMIT 1`)).records;
  if (!p) throw new AbpcInputError("That bundle wasn't found in Salesforce.", 404);
  // Walk the bundle level by level; a product already on the path is never followed again (no loops).
  const byParent = new Map<string, Row[]>();
  let frontier = [id];
  const seenParents = new Set<string>([id.slice(0, 15)]);
  for (let level = 1; level <= MAX_LEVEL && frontier.length; level++) {
    const rows = await componentRows(ctx, frontier);
    for (const r of rows) { const k = String(r.ParentProductId).slice(0, 15); byParent.set(k, [...(byParent.get(k) ?? []), r]); }
    // Every child is asked for its own components on the next level; plain products simply have none.
    frontier = [...new Set(rows.map(r => s(r.ChildProductId)).filter((x): x is string => !!x))].filter(x => !seenParents.has(x.slice(0, 15)));
    frontier.forEach(x => seenParents.add(x.slice(0, 15)));
  }
  const allIds = [id, ...[...byParent.values()].flat().map(r => String(r.ChildProductId))];
  const prices = await listPrices(ctx, [...new Set(allIds)]);
  const components: BundleComponent[] = [];
  const walk = (parentId: string, parentName: string, level: number, path: Set<string>) => {
    const seen = new Set<string>();
    for (const r of byParent.get(parentId.slice(0, 15)) ?? []) {
      const cid = s(r.ChildProductId);
      if (!cid || seen.has(cid) || path.has(cid.slice(0, 15))) continue;
      seen.add(cid);
      const child = r.ChildProduct as Row | undefined;
      const isBundle = byParent.has(cid.slice(0, 15));
      components.push({
        productId: cid, name: s(child?.Name) ?? cid, code: s(child?.ProductCode), quantity: n(r.Quantity), listPrice: prices.priceOf(cid),
        includedInBundle: typeof r.DoesBundlePriceIncludeChild === "boolean" ? r.DoesBundlePriceIncludeChild : null,
        // Level-1 components leave parentProductId out (= the top bundle), the same convention as their adjustments.
        ...(level > 1 ? { parentProductId: parentId } : {}), parentName, level, isBundle,
      });
      if (isBundle) walk(cid, s(child?.Name) ?? cid, level + 1, new Set([...path, cid.slice(0, 15)]));
    }
  };
  walk(id, String(p.Name ?? id), 1, new Set([id.slice(0, 15)]));
  let existingRows: ExistingBundleRow[] = [];
  if (scheduleId) {
    const today = new Date().toISOString().slice(0, 10);
    const rows = await ctx.client.query<Row>(`SELECT Id, ProductId, Product.Name, ParentProductId, ParentProduct.Name, AdjustmentType, AdjustmentValue, EffectiveFrom, EffectiveTo FROM BundleBasedAdjustment WHERE PriceAdjustmentScheduleId = '${soqlEscape(scheduleId)}' AND RootBundleId = '${soqlEscape(id)}' AND (EffectiveTo = null OR EffectiveTo > ${today}T00:00:00Z)`).then(r => r.records).catch(() => [] as Row[]);
    existingRows = rows.map(r => ({ id: String(r.Id), productId: String(r.ProductId), productName: s((r.Product as Row | undefined)?.Name), parentProductId: s(r.ParentProductId), parentName: s((r.ParentProduct as Row | undefined)?.Name), adjustmentType: s(r.AdjustmentType), value: n(r.AdjustmentValue), effectiveFrom: s(r.EffectiveFrom), effectiveTo: s(r.EffectiveTo) }));
  }
  const currency = prices.currency ?? await resolveQuoteCurrency(ctx.client, null).catch(() => null);
  return { bundle: { id: String(p.Id), name: String(p.Name ?? p.Id), code: s(p.ProductCode), listPrice: prices.priceOf(String(p.Id)) }, components, existingRows, currency };
}

export interface BundleInterpretation {
  source: "ai" | "rules";
  sourceNote: string | null;
  bundleName: string | null;
  /** The matched bundle (exact name, or the only partial match); null when the user must choose. */
  bundle: BundleHit | null;
  candidates: BundleHit[];
  /** Matched to the bundle's real components (empty until a bundle is known). */
  adjustments: ComponentAdjustment[];
  /** What the prompt said, so the adjustments can be matched again when the user picks the bundle. */
  extraction: BundleExtraction;
  notes: string[];
}

/** POST { prompt }: reads the prompt into a bundle and its component adjustments the user then edits and saves. Read only. */
export async function interpretBundlePrompt(ctx: AbpcContext, body: Record<string, unknown>): Promise<BundleInterpretation> {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) throw new AbpcInputError("Type the bundle and how its components should be priced.");
  if (prompt.length > 4000) throw new AbpcInputError("The prompt is too long (up to 4,000 characters).");
  let x: BundleExtraction;
  let source: BundleInterpretation["source"] = "rules";
  let sourceNote: string | null = null;
  if (ctx.aiKey) {
    try { x = await extractWithAi(ctx.aiKey, prompt); source = "ai"; } catch (e) {
      x = extractWithRules(prompt);
      sourceNote = `The AI couldn't read the prompt (${e instanceof Error ? e.message : "unknown error"}), so the app's word rules read it. Check the adjustments below.`;
    }
  } else {
    x = extractWithRules(prompt);
    sourceNote = "No AI key is set up in the app, so the app's word rules read the prompt. Check the adjustments below.";
  }
  const notes = [...x.notes];
  let bundle: BundleHit | null = null;
  let candidates: BundleHit[] = [];
  if (x.bundleName) {
    candidates = (await searchBundles(ctx, x.bundleName)).bundles;
    // "the Office Kit bundle": the word "bundle" may be the user's, not part of the name — retry without it.
    const bare = x.bundleName.replace(/\s+bundle$/i, "").trim();
    if (!candidates.length && bare && bare !== x.bundleName) {
      candidates = (await searchBundles(ctx, bare)).bundles;
      if (candidates.length) x.bundleName = bare;
    }
    const exact = candidates.filter(c => c.name.toLowerCase() === x.bundleName!.toLowerCase());
    bundle = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null;
    if (!bundle) notes.push(candidates.length ? `"${x.bundleName}" matches ${candidates.length} bundles. Pick the right one below.` : `No active bundle is called "${x.bundleName}". Search for it below.`);
  }
  let adjustments: ComponentAdjustment[] = [];
  if (bundle) {
    const d = await bundleDetails(ctx, bundle.id, null);
    const m = matchComponents(x, d.components);
    adjustments = m.adjustments;
    notes.push(...m.notes);
  }
  return { source, sourceNote, bundleName: x.bundleName, bundle, candidates, adjustments, extraction: x, notes };
}
