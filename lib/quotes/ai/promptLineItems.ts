/**
 * "Add 2 Laptops with 16 GB RAM and 512 GB SSD, and 1 Monitor 4K at 5% discount" → quote line items.
 * Deterministic and grounded in the real catalog: products are found by their catalog names inside the prompt (never
 * invented), and attribute values only by the product's real configured values. Works without an AI key.
 */
import type { CatalogProduct, ProductAttribute } from "@/lib/quotes/types";
import { sizeMatches } from "@/lib/pricing-rules/attribute-combination/validate";

export interface PromptLineItem {
  product: CatalogProduct;
  quantity: number;
  discountPercent: number;
  /** The part of the prompt about this product (used for attribute values). */
  text: string;
}

/** Option values too common to recognize from free text ("no discount" must not pick the value "No"). */
const COMMON_WORDS = new Set(["yes", "no", "none", "true", "false", "standard", "basic", "default", "other", "all", "add", "and", "with"]);
const WORD_NUMBERS:Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20 };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function nameRegex(name: string): RegExp {
  const words = name.trim().split(/\s+/).map(esc).join("[\\s_\\-]+");
  return new RegExp(`(?<![A-Za-z0-9])${words}(?:e?s)?(?![A-Za-z0-9])`, "gi");
}

export function findProductsInPrompt(prompt: string, catalog: CatalogProduct[]): PromptLineItem[] {
  // One entry per product (a price book can list a product once per selling model).
  const products = [...new Map(catalog.map(p => [p.id, p])).values()].filter(p => p.name.trim().length >= 2);
  const hits: { start: number; end: number; product: CatalogProduct }[] = [];
  for (const p of [...products].sort((a, b) => b.name.length - a.name.length)) {
    for (const m of prompt.matchAll(nameRegex(p.name))) {
      const start = m.index!, end = start + m[0].length;
      if (hits.some(h => start < h.end && h.start < end)) continue; // a longer product name already covers this text
      hits.push({ start, end, product: p });
    }
  }
  hits.sort((a, b) => a.start - b.start);

  const byProduct = new Map<string, PromptLineItem>();
  hits.forEach((h, i) => {
    const before = prompt.slice(Math.max(0, (hits[i - 1]?.end ?? 0)), h.start);
    const text = prompt.slice(h.start, hits[i + 1]?.start ?? prompt.length);
    const q = before.match(/(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)\s*(?:x|×|nos?\.?|pcs\.?|units?(?:\s+of)?|qty|of)?\s*$/i)
      ?? text.slice(h.end - h.start).match(/^\s*(?:x|×|qty:?|quantity:?)\s*(\d+)/i);
    const raw = q?.[1]?.toLowerCase();
    const quantity = raw ? (Number.isFinite(Number(raw)) ? Number(raw) : WORD_NUMBERS[raw] ?? 1) : 1;
    const d = text.match(/(\d+(?:\.\d+)?)\s*%\s*(?:discount|off)\b/i) ?? text.match(/\bdiscount\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*%/i);
    const discountPercent = d ? Math.min(100, Number(d[1])) : 0;
    const prev = byProduct.get(h.product.id);
    if (prev) { prev.quantity += quantity; prev.text += ` ${text}`; if (!prev.discountPercent) prev.discountPercent = discountPercent; }
    else byProduct.set(h.product.id, { product: h.product, quantity: Math.max(1, quantity), discountPercent, text });
  });
  return [...byProduct.values()];
}

export interface AttributeHints {
  /** attributeId → the product's real value. */
  values: Record<string, string>;
  notes: string[];
}

/**
 * Attribute values named in the product's part of the prompt. A value is taken only when it is one of the attribute's
 * configured options: named in full ("Intel i7", "4K"), or a size that ends exactly one option ("512 GB" → "SSD Hard
 * Drive 512GB"). Anything ambiguous is left for the seller to pick.
 */
export function attributeHintsFromText(text: string, attrs: ProductAttribute[]): AttributeHints {
  const values: Record<string, string> = {};
  const notes: string[] = [];
  const t = text.toLowerCase();
  const options = (a: ProductAttribute) => (a.options ?? []).map(o => ({ value: o.value, labels: [o.value, o.label].filter(Boolean) }));

  // 1. Full option names in the text (longest first, so "RAM 16GB" wins over "16GB").
  const full: { attr: ProductAttribute; value: string; len: number }[] = [];
  for (const a of attrs) for (const o of options(a)) for (const l of o.labels) {
    if ((l.length >= 3 || /\d/.test(l)) && !COMMON_WORDS.has(l.toLowerCase()) && new RegExp(`(?<![a-z0-9])${l.toLowerCase().split(/\s+/).map(esc).join("[\\s_\\-]*")}(?![a-z0-9])`).test(t)) full.push({ attr: a, value: o.value, len: l.length });
  }
  for (const f of full.sort((a, b) => b.len - a.len)) if (!values[f.attr.attributeId]) values[f.attr.attributeId] = f.value;

  // 2. Sizes ("512 GB", "1 TB", "16gb RAM") matching the end of exactly one option.
  for (const m of text.matchAll(/(?<![\w.])\d+(?:\.\d+)?\s*(?:tb|gb|mb|ghz|mhz|hz|inch(?:es)?|in|"|mp|mah|w|k|p)(?![a-z])/gi)) {
    const fits = attrs.flatMap(a => values[a.attributeId] ? [] : options(a).filter(o => o.labels.some(l => sizeMatches(m[0], l))).map(o => ({ a, v: o.value })));
    const owners = [...new Map(fits.map(f => [f.a.attributeId, f])).values()];
    if (owners.length === 1 && fits.filter(f => f.a.attributeId === owners[0].a.attributeId).length === 1) {
      values[owners[0].a.attributeId] = owners[0].v;
      notes.push(`"${m[0].trim()}" → ${owners[0].a.name} "${owners[0].v}"`);
    } else if (owners.length > 1 || fits.length > 1) notes.push(`"${m[0].trim()}" fits more than one value — pick it below.`);
  }
  return { values, notes };
}
