/**
 * Reusable Tier Based Pricing: one product's quantity tiers, read from a prompt, checked, and priced the slab way
 * (each unit is priced at the rate of the tier it falls in: units 1–10 at tier 1, 11–20 at tier 2, ...).
 * Pure (no Salesforce, no AI), so it is unit-tested.
 */

export type TierKind = "Percentage" | "Amount" | "Override";
export const TIER_KINDS: { value: TierKind; label: string; hint: string }[] = [
  { value: "Percentage", label: "% off", hint: "Percent off the list price for each unit in this tier." },
  { value: "Amount", label: "Amount off", hint: "Fixed amount off the list price for each unit in this tier." },
  { value: "Override", label: "Override price", hint: "Each unit in this tier costs exactly this price." },
];
export const MAX_TIERS = 20;
/** Salesforce's tier lookup needs an upper bound on every tier; "and above" is stored as this. */
export const OPEN_UPPER = 999999999;

export interface TierRow {
  /** First unit of the tier (inclusive). */
  from: number;
  /** Last unit of the tier (inclusive); null = and above. */
  to: number | null;
  kind: TierKind;
  value: number;
}

export interface TierExtraction { productName: string | null; tiers: TierRow[]; notes: string[] }

const num = (s: string) => Number(s.replace(/,/g, ""));
const fmtTo = (t: TierRow) => (t.to === null ? `${t.from}+` : `${t.from}–${t.to}`);

/** Plain-words problems with the tiers (empty when they can be created). */
export function validateTiers(tiers: TierRow[]): string[] {
  const errors: string[] = [];
  if (!tiers.length) errors.push("Add at least one tier.");
  if (tiers.length > MAX_TIERS) errors.push(`Up to ${MAX_TIERS} tiers.`);
  const sorted = [...tiers].sort((a, b) => a.from - b.from);
  sorted.forEach((t, i) => {
    const label = `Tier ${fmtTo(t)}`;
    if (!Number.isInteger(t.from) || t.from < 1) errors.push(`${label}: "from" must be a whole number of at least 1.`);
    if (t.to !== null && (!Number.isInteger(t.to) || t.to < t.from)) errors.push(`${label}: "to" must be a whole number not below "from".`);
    if (t.to !== null && t.to >= OPEN_UPPER) errors.push(`${label}: leave "to" empty for "and above".`);
    if (!Number.isFinite(t.value) || t.value < 0) errors.push(`${label}: the value must be 0 or more.`);
    if (t.kind === "Percentage" && t.value > 100) errors.push(`${label}: a percent can't be over 100.`);
    if (t.to === null && i < sorted.length - 1) errors.push(`${label}: only the last tier can be "and above".`);
    const next = sorted[i + 1];
    if (next && t.to !== null && next.from <= t.to) errors.push(`Tiers ${fmtTo(t)} and ${fmtTo(next)} overlap.`);
  });
  return errors;
}

/** Notes that don't block creating (gaps, first tier not from 1, no open-ended last tier). */
export function tierNotes(tiers: TierRow[]): string[] {
  const notes: string[] = [];
  const sorted = [...tiers].sort((a, b) => a.from - b.from);
  if (!sorted.length) return notes;
  if (sorted[0].from > 1) notes.push(`Units 1–${sorted[0].from - 1} aren't in any tier, so they stay at list price.`);
  sorted.forEach((t, i) => {
    const next = sorted[i + 1];
    if (next && t.to !== null && next.from > t.to + 1) notes.push(`Units ${t.to + 1}–${next.from - 1} aren't in any tier, so they stay at list price.`);
  });
  const last = sorted[sorted.length - 1];
  if (last.to !== null) notes.push(`Units above ${last.to} aren't in any tier, so they stay at list price.`);
  return notes;
}

export const describeTier = (t: TierRow, currency = "") =>
  `${t.to === null ? `${t.from} and above` : `${t.from} to ${t.to}`}: ${t.kind === "Percentage" ? `${t.value}% off` : t.kind === "Amount" ? `${currency}${t.value.toLocaleString("en-IN")} off each unit` : `${currency}${t.value.toLocaleString("en-IN")} per unit`}`;

export interface SlabBand { from: number; to: number; units: number; unitPrice: number; subtotal: number; tier: TierRow | null }
export interface SlabResult { quantity: number; listPrice: number; bands: SlabBand[]; total: number; averageUnitPrice: number }

const r2 = (n: number) => Math.round(n * 100) / 100;
export function tierUnitPrice(listPrice: number, t: TierRow): number {
  return r2(t.kind === "Percentage" ? listPrice * (1 - t.value / 100) : t.kind === "Amount" ? Math.max(0, listPrice - t.value) : t.value);
}

/** Slab pricing: every unit is priced by the tier it falls in; units outside every tier stay at list price. */
export function slabPrice(listPrice: number, quantity: number, tiers: TierRow[]): SlabResult {
  const qty = Math.max(0, Math.floor(quantity));
  const sorted = [...tiers].sort((a, b) => a.from - b.from);
  const bands: SlabBand[] = [];
  let unit = 1;
  const push = (from: number, to: number, tier: TierRow | null) => {
    if (to < from) return;
    const unitPrice = tier ? tierUnitPrice(listPrice, tier) : r2(listPrice);
    bands.push({ from, to, units: to - from + 1, unitPrice, subtotal: r2(unitPrice * (to - from + 1)), tier });
  };
  for (const t of sorted) {
    if (unit > qty) break;
    if (t.from > unit) { push(unit, Math.min(qty, t.from - 1), null); unit = t.from; }
    if (unit > qty) break;
    const end = Math.min(qty, t.to ?? qty);
    if (end >= unit) { push(unit, end, t); unit = end + 1; }
  }
  if (unit <= qty) push(unit, qty, null);
  const total = r2(bands.reduce((s, b) => s + b.subtotal, 0));
  return { quantity: qty, listPrice, bands, total, averageUnitPrice: qty ? r2(total / qty) : 0 };
}

/* ── Reading a prompt with word rules (when the AI isn't available) ── */

type RangeHit = { start: number; end: number; from: number; to: number | null; relFrom?: number };

/** Finds the quantity ranges in the text, in order. */
function findRanges(text: string): RangeHit[] {
  const hits: RangeHit[] = [];
  const add = (m: RegExpMatchArray, from: number, to: number | null, relFrom?: number) => {
    const start = m.index ?? 0, end = start + m[0].length;
    if (hits.some(h => start < h.end && end > h.start)) return;
    hits.push({ start, end, from, to, relFrom });
  };
  for (const m of text.matchAll(/\b(?:between\s+|from\s+)?(\d[\d,]*)\s*(?:-|–|—|to|through|till|until|and)\s*(\d[\d,]*)(?!\s*%)\b/gi)) add(m, num(m[1]), num(m[2]));
  for (const m of text.matchAll(/\b(?:above|over|more than|greater than|beyond|exceeding|after)\s+(\d[\d,]*)\b(?!\s*(?:%|percent\b|per cent\b|pct\b))/gi)) add(m, num(m[1]) + 1, null);
  for (const m of text.matchAll(/\b(\d[\d,]*)\s*(?:\+|or more|and more|and above|or above|onwards|and beyond|plus)(?=\W|$)/gi)) add(m, num(m[1]), null);
  // "20 more" / "if it's 20 more": above 20 when the previous tier ends at 20 (resolved below).
  for (const m of text.matchAll(/\b(\d[\d,]*)\s+more\b/gi)) add(m, num(m[1]), null, num(m[1]));
  for (const m of text.matchAll(/\bfirst\s+(\d[\d,]*)\b/gi)) add(m, 1, num(m[1]));
  return hits.sort((a, b) => a.start - b.start);
}

/** Reads the tier's discount from the words that follow its range. */
function readValue(seg: string): { kind: TierKind; value: number } | null {
  const pct = seg.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b|per cent\b|pct\b)/i);
  if (pct) return { kind: "Percentage", value: num(pct[1]) };
  const money = String.raw`(?:₹|rs\.?|inr|\$|usd)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:rupees|inr|rs|dollars|usd)?`;
  const override = seg.match(new RegExp(String.raw`\b(?:override(?:\s+price)?|price(?:d)?(?:\s+(?:at|of|is|=))?|at|costs?|charge|set(?:\s+the)?\s+price\s+to)\s*` + money + String.raw`\s*(?:each|per unit|a unit|/unit)?`, "i"));
  const off = seg.match(new RegExp(money + String.raw`\s*(?:off|discount|less|reduction)`, "i")) ?? seg.match(new RegExp(String.raw`(?:discount|off|reduce(?:d)?\s+by|less)\s+(?:of\s+)?` + money, "i"));
  if (off && !/override|priced?\s+at\b/i.test(seg)) return { kind: "Amount", value: num(off[1]) };
  if (override) return { kind: "Override", value: num(override[1]) };
  if (off) return { kind: "Amount", value: num(off[1]) };
  return null;
}

export function extractWithRules(prompt: string): TierExtraction {
  const text = prompt.replace(/\s+/g, " ").trim();
  const notes: string[] = [];
  const ranges = findRanges(text);
  const tiers: TierRow[] = [];
  ranges.forEach((r, i) => {
    const seg = text.slice(r.end, ranges[i + 1]?.start ?? text.length);
    const v = readValue(seg) ?? readValue(text.slice(Math.max(0, r.start - 40), r.start));
    if (!v) { notes.push(`No discount was found for quantity ${r.to === null ? `${r.from}+` : `${r.from}–${r.to}`}. Fill it in below.`); }
    let from = r.from;
    const prev = tiers[tiers.length - 1];
    if (r.relFrom !== undefined && prev?.to === r.relFrom) from = r.relFrom + 1;
    tiers.push({ from, to: r.to, kind: v?.kind ?? "Percentage", value: v?.value ?? 0 });
  });
  // "1–10, 10–20": a shared boundary unit goes to the earlier tier.
  tiers.sort((a, b) => a.from - b.from);
  for (let i = 1; i < tiers.length; i++) {
    const p = tiers[i - 1];
    if (p.to !== null && tiers[i].from === p.to) { tiers[i] = { ...tiers[i], from: p.to + 1 }; notes.push(`Unit ${p.to} is in two tiers, so it stays in the first one; the next tier starts at ${p.to + 1}.`); }
  }
  if (!tiers.length) notes.push("No quantity tiers were found in the prompt. Add them below.");

  const productMatch = text.match(/\b(?:for|on)\s+(?:the\s+)?(?:product\s+)?["“]?([A-Za-z0-9][^"”:;,.]*?)["”]?\s*(?::|,|;|\bwhere\b|\bif\b|\bwhen\b|\bwith\b|\bat\b|\bso\b|\bsuch\b|\bthat\b|\bfrom\b|\bbetween\b|\bquantity\b|\bqty\b|\bunits?\b|\d|$)/i);
  let productName = productMatch?.[1]?.trim() ?? text.match(/^["“]?([A-Za-z][^:"”]{1,119}?)["”]?\s*:/)?.[1]?.trim() ?? null;
  if (productName && /^(tier|tiered|slab|pricing|quantity|the|a|an|each|every|all)\b/i.test(productName)) productName = productName.replace(/^(tier(ed)?|slab)\s+(based\s+)?(pricing\s+)?(procedure\s+)?(for\s+)?/i, "").trim() || null;
  if (productName && productName.length > 120) productName = null;
  if (!productName) notes.push("No product was found in the prompt. Choose it below.");
  return { productName, tiers, notes };
}

/** An AI answer, cleaned up to the same shape. */
export function readExtraction(raw: Record<string, unknown>): TierExtraction {
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 10) : [];
  const tiers: TierRow[] = Array.isArray(raw.tiers)
    ? raw.tiers.flatMap(t => {
        const o = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
        const from = Number(o.from), to = o.to === null || o.to === undefined || o.to === "" ? null : Number(o.to), value = Number(o.value);
        const kind = (["Percentage", "Amount", "Override"] as const).find(k => k === o.kind) ?? "Percentage";
        return Number.isFinite(from) ? [{ from: Math.floor(from), to: to !== null && Number.isFinite(to) ? Math.floor(to) : null, kind, value: Number.isFinite(value) ? value : 0 }] : [];
      }).slice(0, MAX_TIERS)
    : [];
  return { productName: typeof raw.productName === "string" && raw.productName.trim() ? raw.productName.trim().slice(0, 120) : null, tiers: tiers.sort((a, b) => a.from - b.from), notes };
}

/** Tiers sent from the browser, cleaned up. */
export function readTiers(raw: unknown): TierRow[] {
  return readExtraction({ tiers: raw }).tiers;
}

/** Words that mean "this is the exact price", not "this much off". */
const OVERRIDE_WORDS = /\boverride\b|\bpriced?\s+(?:at|of|to|is)\b|\bcosts?\b|\bset\s+(?:the\s+)?price\b|\bexact\s+price\b|\bunit\s+price\s+(?:of|is|=)|\bprice\s+per\s+unit\s+(?:of|is|=)|\bcharge\b/i;

/**
 * Safety check on an AI reading: "₹20 discount per unit" is an amount OFF, not an override price of ₹20. When the prompt
 * never uses override wording, any Override the AI chose becomes Amount, with a note.
 */
export function correctOverrides(x: TierExtraction, prompt: string): TierExtraction {
  if (OVERRIDE_WORDS.test(prompt) || !x.tiers.some(t => t.kind === "Override")) return x;
  return {
    ...x,
    tiers: x.tiers.map(t => (t.kind === "Override" ? { ...t, kind: "Amount" as const } : t)),
    notes: [...x.notes, "The prompt asks for an amount off (a discount), not an exact price, so those tiers use Amount off."],
  };
}

/**
 * Rows that don't fit the product's list price (Salesforce applies them as-is, with no floor):
 *  - an amount off bigger than the list price makes the unit price negative;
 *  - an override above the list price RAISES the price (usually another product's prompt, e.g. ₹70,000 on a ₹1,049 item).
 * Used by the Tier and Volume cards to block Create until the rows are fixed.
 */
export function priceFitErrors(tiers: TierRow[], models: { name: string; listPrice: number | null }[], currency = ""): string[] {
  const out: string[] = [];
  const money = (v: number) => `${currency}${v.toLocaleString("en-IN")}`;
  for (const m of models) {
    if (m.listPrice === null || m.listPrice <= 0) continue;
    for (const t of tiers) {
      const range = t.to === null ? `${t.from}+` : `${t.from}–${t.to}`;
      if (t.kind === "Amount" && t.value > m.listPrice) out.push(`${range}: ${money(t.value)} off is more than ${m.name}'s list price (${money(m.listPrice)}), so the price would go below 0. Use a smaller amount or a percentage.`);
      if (t.kind === "Override" && t.value > m.listPrice) out.push(`${range}: a fixed price of ${money(t.value)} is above ${m.name}'s list price (${money(m.listPrice)}), so it would raise the price. Check this is the right product, or use a lower price.`);
    }
  }
  return out;
}

/**
 * Before saving: every band must be traceable to the prompt, so a misread is never saved silently. Returns plain-words
 * problems (empty = every band's numbers are in the prompt). A band's start may be written as N ("N and above"), as N-1
 * ("above N-1", "more than N-1"), or be 1 for "first N" / "up to N". Pure, unit-tested.
 */
export function promptBandChecks(prompt: string, tiers: TierRow[]): string[] {
  const text = prompt.replace(/\s+/g, " ");
  if (!text.trim()) return [];
  const numbers = new Set([...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(m => num(m[0])));
  const percents = new Set([...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b|per cent\b|pct\b)/gi)].map(m => num(m[1])));
  const startsAtOne = /\b(?:first|up\s*to|upto|till|until|below|under|less than)\s+\d/i.test(text);
  const problems: string[] = [];
  for (const t of tiers) {
    const label = `Band "${describeTier(t)}"`;
    const fromOk = numbers.has(t.from) || numbers.has(t.from - 1) || (t.from === 1 && startsAtOne);
    if (!fromOk) problems.push(`${label}: the start quantity ${t.from} isn't in your prompt.`);
    if (t.to !== null && !numbers.has(t.to)) problems.push(`${label}: the end quantity ${t.to} isn't in your prompt.`);
    if (t.value === 0) problems.push(`${label}: no discount was read for this band (0).`);
    else if (t.kind === "Percentage" ? !percents.has(t.value) : !numbers.has(t.value)) problems.push(`${label}: the value ${t.kind === "Percentage" ? `${t.value}%` : t.value} isn't in your prompt.`);
  }
  return problems;
}
