/**
 * Formula pricing from a plain-language prompt: "10% markup on the Tablet, never below 500; 5% off everything from 10 units".
 * With the user's AI key, Claude extracts every formula (name, formula in the card's plain names, products, meaning); without
 * one, a rules-based reader handles common single-sentence cases. Either way the result is only a proposal: the server
 * validates each formula and resolves product names against the org, and the user picks what to add.
 * The extraction/normalisation here is pure (no Salesforce, no network) so it is unit-tested.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "@/lib/config";
import { FUNCTIONS, VARIABLES, formulaFromWords } from "./formula";

export interface ExtractedFormula {
  name: string;
  /** In the card's plain names, e.g. "IF(Quantity >= 10, Net Unit Price * 0.9, Net Unit Price)". */
  formula: string;
  /** Product names as the user wrote them. Empty + appliesToAll = every product. */
  products: string[];
  appliesToAll: boolean;
  meaning: string;
  /** Longer business description (what, when, why) — optional. */
  description: string;
}
export interface ExtractedFormulas { formulas: ExtractedFormula[]; notes: string[]; unsupported: string[]; source: "ai" | "rules" }

export const FORMULA_SYSTEM_PROMPT = `You turn a salesperson's or pricing admin's plain-language pricing description into formula pricing rules for Salesforce Revenue Cloud.

Each rule sets ONE line's new NET UNIT PRICE (the price of one unit). Rules run top to bottom; a later rule that uses "Net Unit Price" builds on earlier results.

Values a formula may use (write them exactly like this):
${VARIABLES.map(v => `- ${v.label}: ${v.description}`).join("\n")}
"Net Unit Price" before the first rule is the price after the org's standard discounts (volume, tier, bundle, attribute, line discounts). Use "List Price" when the user means the catalogue price regardless of discounts, and "Net Unit Price" when they say "on top of", "after discounts", "further", or chain onto an earlier rule.

Functions: ${FUNCTIONS.join(", ")} — IF(condition, value if true, value if false), MIN(a, b, …), MAX(a, b, …), ROUND(value, decimals), ABS(value).
Operators: + - * / and comparisons > < >= <= = != (comparisons only inside IF conditions).
Numbers: plain digits, no currency symbols, no thousands separators (1500 not 1,500). Percentages as multipliers: "10% off" → * 0.9, "18% markup" → * 1.18.
A formula must return a price, never true/false.

Return ONE JSON object and nothing else:
{
  "formulas": [
    { "name": "short descriptive name (max 60 chars)",
      "formula": "formula using only the values and functions above",
      "products": ["product name exactly as the user wrote it"],
      "appliesToAll": false,
      "meaning": "one plain sentence: what the rule does and when",
      "description": "optional: business context in one or two sentences (who asked for it, why), only from the user's words" }
  ],
  "notes": ["anything you assumed or the user should check"],
  "unsupported": ["each requested rule you could NOT express with the values above, and why"]
}

Rules:
- One entry per distinct pricing rule, in the order the user gave them (that is the calculation order). Never repeat the same rule twice.
- A product that gets several adjustments (e.g. "10% markup, then 10% off the marked-up price") is ONE formula: List Price * 1.1 * 0.9 — or a later rule that uses Net Unit Price. A later rule using List Price on the same product REPLACES the earlier result; only do that when the user clearly means it. Combine a rule and its limits (floor/cap/rounding) into ONE formula, e.g. "10% markup but never below 500" → MAX(List Price * 1.1, 500).
- "products": only names the user wrote. Never invent products. Use [] with "appliesToAll": true only when the user says every/all products or names no product for that rule; otherwise appliesToAll is false.
- Quantity thresholds use Quantity (the line's quantity), e.g. "from 10 units" → IF(Quantity >= 10, …, …).
- Subscription Term is in the product's OWN term unit, never converted: for a yearly product "3 years or more" → Subscription Term >= 3; only a monthly product uses months (Subscription Term >= 36). If you can't tell the product's billing frequency, use the unit the user wrote and say so in notes.
- Never invent numbers the user didn't give. If something is ambiguous, pick the most likely reading and say so in notes.
- Things these values can't express (customer, account, region, dates, contract length in years unless via Subscription Term, other lines, quote totals, bundles as a whole, "the cheapest item") go in "unsupported" — do not approximate them.`;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

function extractJson(text: string): Record<string, unknown> {
  try { return JSON.parse(text) as Record<string, unknown>; } catch { /* look for the object inside */ }
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]) as Record<string, unknown>; } catch { /* fall through */ } }
  throw new Error("The AI's answer didn't contain the expected formula list.");
}

/** Pure: cleans the model's JSON into the shape the app uses (drops empty/duplicate entries, caps lengths). */
export function normalizeExtraction(raw: unknown, source: "ai" | "rules" = "ai"): ExtractedFormulas {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const seen = new Set<string>();
  const formulas = (Array.isArray(o.formulas) ? o.formulas : [])
    .filter((f): f is Record<string, unknown> => !!f && typeof f === "object")
    .map(f => {
      const products = [...new Set(strs(f.products))].slice(0, 25);
      return {
        name: str(f.name).slice(0, 80) || "Formula",
        formula: str(f.formula).replace(/[₹$€£](?=\s*\d)/g, "").slice(0, 500),
        products,
        // Every product only when nothing is named AND the AI didn't say otherwise (an unnamed product must not become "all").
        appliesToAll: products.length === 0 && f.appliesToAll !== false,
        meaning: str(f.meaning).slice(0, 300),
        description: str(f.description).slice(0, 300),
      };
    })
    .filter(f => f.formula && !seen.has(`${f.formula}|${f.products.join(",")}`) && seen.add(`${f.formula}|${f.products.join(",")}`))
    .slice(0, 20);
  return { formulas, notes: strs(o.notes).slice(0, 10), unsupported: strs(o.unsupported).slice(0, 10), source };
}

export async function extractFormulasWithAi(apiKey: string, prompt: string): Promise<ExtractedFormulas> {
  const anthropic = new Anthropic({ apiKey });
  const res = await anthropic.messages.create({ model: CLAUDE_MODEL, max_tokens: 2048, system: FORMULA_SYSTEM_PROMPT, messages: [{ role: "user", content: prompt.slice(0, 4000) }] });
  const block = res.content.find(b => b.type === "text");
  return normalizeExtraction(extractJson(block && "text" in block ? block.text : ""), "ai");
}

/**
 * Pure: a Subscription Term threshold that looks like months on a product whose term is counted in years (Salesforce stores
 * SubscriptionTerm in the selling model's unit: "Annual" → years). Returns a plain warning, or null.
 */
export function termUnitWarning(formula: string, product: string, termUnit: string | null): string | null {
  if (!termUnit || !/annual|year/i.test(termUnit)) return null;
  for (const m of formula.matchAll(/Subscription Term\s*(>=|<=|!=|>|<|=)\s*(\d+(?:\.\d+)?)/g)) {
    const n = Number(m[2]);
    if (n >= 12 && n % 12 === 0) return `${product} is billed yearly, so its Subscription Term is counted in years: "Subscription Term ${m[1]} ${n}" means ${n} years. For ${n / 12} year${n === 12 ? "" : "s"} use "Subscription Term ${m[1]} ${n / 12}".`;
  }
  return null;
}

/** A quantity band read from words: lower/upper bound (null = open), or the "otherwise" case. */
export interface QuantityBand { lo: number | null; loInc: boolean; hi: number | null; hiInc: boolean; otherwise: boolean; matched: string }

const QTY_WORD = /\b(?:quantity|quantities|qty|units?|items?|seats?|licen[cs]es?|pieces|pcs)\b/;
const NUM = "(\\d+(?:\\.\\d+)?)(?!\\s*%|\\d)";
/** Lower-cases, drops currency words/symbols and thousands separators so "Rs 1,000" reads as 1000. */
const clean = (t: string) => t.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/[₹$€£]/g, "").replace(/\b(?:rs\.?|inr|usd|eur|gbp)\s*(?=\d)/g, "").replace(/\s+/g, " ").trim();

/** Pure: the quantity condition in one clause ("10 or more", "5 to 9", "below 5", "otherwise"), or null. */
export function quantityBand(clause: string): QuantityBand | null {
  const s = clean(clause);
  const band = (b: Partial<QuantityBand>, matched: string): QuantityBand => ({ lo: null, loInc: true, hi: null, hiInc: true, otherwise: false, ...b, matched });
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`\\bbetween\\s+${NUM}\\s*(?:and|to|-|–)\\s*${NUM}`).exec(s)) || (m = new RegExp(`\\b${NUM}\\s*(?:to|-|–|through)\\s*${NUM}`).exec(s)))
    return band({ lo: Number(m[1]), hi: Number(m[2]) }, m[0]);
  if ((m = new RegExp(`\\b${NUM}\\s*(?:(?:units?|items?|seats?|licen[cs]es?|pieces|pcs|qty)\\s+)?(?:or more|or above|or over|or higher|and above|and up|and over|\\+)`).exec(s))) return band({ lo: Number(m[1]) }, m[0]);
  if ((m = new RegExp(`(?:at least|minimum(?: of)?|no less than|>=|from)\\s*${NUM}`).exec(s))) return band({ lo: Number(m[1]) }, m[0]);
  if ((m = new RegExp(`(?:over|above|more than|greater than|>)\\s*${NUM}`).exec(s))) return band({ lo: Number(m[1]), loInc: false }, m[0]);
  if ((m = new RegExp(`(?:up to|at most|no more than|<=)\\s*${NUM}`).exec(s))) return band({ hi: Number(m[1]) }, m[0]);
  if ((m = new RegExp(`(?:below|under|less than|fewer than|<)\\s*${NUM}`).exec(s))) return band({ hi: Number(m[1]), hiInc: false }, m[0]);
  if ((m = /\b(?:otherwise|else|all other quantities|any other quantity|everything else)\b/.exec(s))) return band({ otherwise: true }, m[0]);
  return null;
}

/** Pure: what one clause does to the price, from the list price ("15% off", "1000 off each unit", "keep the list price"). */
function priceAction(text: string): { expr: string; meaning: string } | null {
  const s = clean(text);
  const r = formulaFromWords(s);
  if (r && !/^IF\(/.test(r.formula)) return { expr: r.formula, meaning: r.meaning.replace(/\.$/, "").replace(/^./, c => c.toLowerCase()) };
  if (/\b(?:keep|keeps|stay|stays|remain|remains|retain|use|charge|at)\b[^.]*\blist price\b/.test(s) || /^\W*(?:the )?list price\W*$/.test(s) || /\b(?:full|normal|standard) price\b|\bno discount\b/.test(s))
    return { expr: "List Price", meaning: "the list price" };
  const fixed = new RegExp(`(?:price(?: is)?|charge|sell(?: it)?|set(?: the)? price)\\s*(?:at|to|of|=)?\\s*${NUM}`).exec(s);
  if (fixed) return { expr: String(Number(fixed[1])), meaning: `a fixed price of ${fixed[1]}` };
  return null;
}

const NOT_A_PRODUCT = /^(?:each|every|per|any|all|the)?\s*(?:units?|items?|lines?|quantity|qty|list price|net unit price|unit cost|price|orders?|quotes?|products?|everything|top|assembly|installation|delivery|shipping|support)$/i;
/** A product named after "for"/"on" in one clause, if any ("on top of" is never a product). */
function inlineProduct(clause: string): string {
  const m = /\b(?:for|on)\s+(?!top\b)(?:the\s+)?([A-Za-z0-9][\w\s\-./&]*?)(?=\s+(?:when|if|with|at|from|above|over|of|below|under|between|but)\b|[,.;:]|$)/i.exec(clause);
  const name = m?.[1]?.trim() ?? "";
  return name && !NOT_A_PRODUCT.test(name) && !UNSUPPORTED_CONTEXT.test(name) ? name : "";
}

/** Conditions a quote-line formula can't see (who the customer is, where, when). Such clauses are reported, never approximated. */
const UNSUPPORTED_CONTEXT = /\b(?:customers?|clients?|accounts?|regions?|city|cities|states?|countr(?:y|ies)|partners?|resellers?|distributors?|segments?|channels?|loyal|first[- ]time|new buyers?|weekends?|weekdays?|months?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december|seasons?|festive|holidays?|diwali|christmas|black friday|quote total|order total|cheapest|most expensive)\b/i;

const QTY_AFTER = "(?!\\s*(?:units?|items?|seats?|pieces|pcs|licen[cs]es?|qty|quantity)\\b)";
/** Price limits and rounding stated in words, read off before the rest of the clause is interpreted. */
export interface PriceModifiers { cap: number | null; floor: number | null; round: { decimals: number } | { step: number } | null; unsupported: string | null; chained: boolean; rest: string }
export function priceModifiers(clauseClean: string): PriceModifiers {
  let s = ` ${clauseClean} `;
  const take = (re: RegExp) => { const m = re.exec(s); if (m) s = s.replace(m[0], " "); return m; };
  const cap = take(new RegExp(`(?:never (?:more|higher|greater) than|never (?:above|over|exceed(?:s|ing)?)|not (?:more|higher) than|no (?:more|higher) than|capped at|cap(?:ped)? of|a cap of|up to a maximum of|maximum (?:price )?of|max(?:imum)? price)\\s*${NUM}${QTY_AFTER}`));
  const floor = take(new RegExp(`(?:never (?:less|lower) than|never below|never under|not (?:less|lower) than|no (?:less|lower) than|floored at|floor(?:ed)? of|a floor of|minimum (?:price )?of|min(?:imum)? price)\\s*${NUM}${QTY_AFTER}`));
  let round: PriceModifiers["round"] = null; let unsupported: string | null = null;
  const r = take(/\bround(?:ed|ing)?\s*(up|down)?\s*(?:off\s*)?(?:to\s*)?(?:the\s*)?(?:nearest\s*(\d+)(?!\s*decimal)|(\d+)\s*decimal(?:s| places?)?|(?:whole|nearest)\s*(?:rupees?|rupee|numbers?|amount|units?|integer|dollars?)?)?/);
  if (r) {
    if (r[1]) unsupported = `rounding ${r[1]} (only normal rounding is available: ROUND)`;
    else if (r[2]) round = { step: Number(r[2]) };
    else if (r[3]) round = { decimals: Number(r[3]) };
    else round = { decimals: 0 };
  }
  const chained = /\b(?:further|on top(?: of)?|additional|extra|after (?:the )?(?:earlier|previous|other|existing|standard)|already discounted|net (?:unit )?price|current price|earlier price)\b/.test(s);
  return { cap: cap ? Number(cap[1]) : null, floor: floor ? Number(floor[1]) : null, round, unsupported, chained, rest: s.replace(/\b(?:but|and|then)\s*$/, "").replace(/\s+/g, " ").trim() };
}
/** Applies chaining (Net Unit Price basis), cap, floor and rounding to a list-price expression, in that order. */
function applyModifiers(expr: string, meaning: string, m: PriceModifiers): { expr: string; meaning: string } {
  let e = m.chained ? expr.replace(/List Price/g, "Net Unit Price") : expr;
  let words = m.chained ? meaning.replace(/the list price/g, "the earlier price").replace(/list price/g, "earlier price") : meaning;
  if (m.cap !== null) { e = `MIN(${e}, ${fmt(m.cap)})`; words += `, at most ${fmt(m.cap)}`; }
  if (m.floor !== null) { e = `MAX(${e}, ${fmt(m.floor)})`; words += `, at least ${fmt(m.floor)}`; }
  if (m.round && "decimals" in m.round) { e = `ROUND(${e}, ${m.round.decimals})`; words += m.round.decimals ? `, rounded to ${m.round.decimals} decimals` : ", rounded to a whole amount"; }
  if (m.round && "step" in m.round) { e = `ROUND(${e} / ${fmt(m.round.step)}, 0) * ${fmt(m.round.step)}`; words += `, rounded to the nearest ${fmt(m.round.step)}`; }
  return { expr: e, meaning: words };
}
/** Rule name: the product first (when named and not already in the clause), then the clause. */
const nameFor = (product: string, clause: string) => product && !clause.toLowerCase().includes(product.toLowerCase()) ? `${product}: ${clause}` : clause;
const SAYS_ALL = /\b(?:all|every|any)\s+(?:products?|items?|lines?)\b|\beverything\b/i;

const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6);
const bandWords = (b: QuantityBand) => b.otherwise ? "any other quantity"
  : b.lo !== null && b.hi !== null ? `${fmt(b.lo)} to ${fmt(b.hi)}`
  : b.lo !== null ? (b.loInc ? `${fmt(b.lo)} or more` : `over ${fmt(b.lo)}`)
  : b.hi !== null ? (b.hiInc ? `up to ${fmt(b.hi)}` : `below ${fmt(b.hi)}`) : "always";

/**
 * Pure: quantity bands for one product → ONE nested-IF formula (highest band first), so the bands never fight each other
 * as separate rules would. Gaps/overlaps between bands are reported in notes, never silently filled.
 */
export function bandsToFormula(bands: { band: QuantityBand; expr: string; meaning: string }[], keepEarlier = false): { formula: string; meaning: string; notes: string[] } {
  const notes: string[] = [];
  const lower = bands.filter(b => !b.band.otherwise && b.band.lo !== null).sort((a, b) => a.band.lo! - b.band.lo!);
  const rest = bands.filter(b => b.band.otherwise || b.band.lo === null);
  if (rest.length > 1) notes.push(`More than one "otherwise"/"below" price was given (${rest.map(r => bandWords(r.band)).join(", ")}); the first one is used for every quantity no other band covers.`);
  // A rule that builds on earlier pricing ("a further 5% off") leaves other quantities at the earlier price, not the list price.
  const fallback = rest[0] ?? (keepEarlier ? { band: { lo: null, loInc: true, hi: null, hiInc: true, otherwise: true, matched: "" }, expr: "Net Unit Price", meaning: "the earlier price (unchanged)" } : null);
  const defaultExpr = fallback?.expr ?? "List Price";
  if (!fallback && lower.length > 1) notes.push("No price was given for the remaining quantities, so they keep the list price.");
  if (fallback && !fallback.band.otherwise && fallback.band.hi !== null && lower.length) {
    const first = lower[0].band;
    const meets = fallback.band.hiInc ? fallback.band.hi + 1 >= first.lo! : fallback.band.hi >= first.lo!;
    if (!meets) notes.push(`"${bandWords(fallback.band)}" and "${bandWords(first)}" leave a gap; quantities in between get ${fallback.meaning}.`);
  }
  for (let i = 0; i < lower.length - 1; i++) {
    const a = lower[i].band, b = lower[i + 1].band;
    if (a.hi !== null && (a.hiInc ? a.hi + 1 < b.lo! : a.hi < b.lo!)) notes.push(`Quantities between ${bandWords(a)} and ${bandWords(b)} aren't covered; they get ${lower[i].meaning}.`);
  }
  let formula = defaultExpr;
  for (const b of lower) formula = `IF(Quantity ${b.band.loInc ? ">=" : ">"} ${fmt(b.band.lo!)}, ${b.expr}, ${formula})`;
  const top = lower[lower.length - 1]?.band;
  if (top && top.hi !== null) formula = `IF(Quantity ${top.hiInc ? ">" : ">="} ${fmt(top.hi)}, ${defaultExpr}, ${formula})`;
  const parts = [...lower].reverse().map(b => `${bandWords(b.band)}: ${b.meaning}`);
  if (top && top.hi !== null) parts.unshift(`above ${fmt(top.hi)}: ${fallback?.meaning ?? "the list price"}`);
  parts.push(`${fallback ? bandWords(fallback.band) : "other quantities"}: ${fallback?.meaning ?? "the list price"}`);
  return { formula, meaning: `By quantity: ${parts.join("; ")}.`, notes };
}

/**
 * Pure fallback without an AI key. A line starting "For <product>:" applies that product to every clause on the line.
 * Quantity bands for the same product ("10 or more …; 5 to 9 …; below 5 …") become ONE nested-IF rule; other sentences
 * become one rule each. A rule with no product named is NOT treated as every product unless the prompt says so — the
 * user must pick products. Anything it can't read is reported, never guessed.
 */
export function extractFormulasWithoutAi(prompt: string): ExtractedFormulas {
  const formulas: ExtractedFormula[] = [];
  const unsupported: string[] = [];
  const notes: string[] = [];
  const cantRead = (t: string) => unsupported.push(`"${t}" — couldn't be read without the AI. Write the formula by hand or add your AI key in Settings.`);
  const push = (product: string, all: boolean, f: Omit<ExtractedFormula, "products" | "appliesToAll" | "description">) =>
    formulas.push({ ...f, products: product ? [product] : [], appliesToAll: !product && all, description: "" });

  for (const line of prompt.split(/\n+/).map(l => l.trim()).filter(Boolean)) {
    const lead = /^(?:for|on)\s+(?:the\s+)?(.+?)\s*(?::|\s[–—-]\s)\s*(.*)$/i.exec(line);
    const context = lead && !NOT_A_PRODUCT.test(lead[1].trim()) ? lead[1].trim() : "";
    const body = context ? lead![2] : line;
    const lineSaysAll = SAYS_ALL.test(line);
    const clauses = body.split(/;|(?<=[.!?])\s+|,\s*(?=otherwise\b|else\b)/i).map(s => s.trim().replace(/[.;]+$/, "")).filter(Boolean);

    // Read every clause first, then group consecutive quantity clauses for the same product.
    const read = clauses.map(c => {
      const product = context || inlineProduct(c);
      const outside = UNSUPPORTED_CONTEXT.exec(c);
      if (outside) return { c, product, band: null, action: null, chained: false, why: `depends on "${outside[0]}", which a quote-line formula can't see (it only sees the line's prices, quantity and term)` };
      const mods = priceModifiers(clean(c));
      if (mods.unsupported) return { c, product, band: null, action: null, chained: false, why: mods.unsupported };
      const band = quantityBand(mods.rest);
      const base = priceAction(band ? mods.rest.replace(band.matched, " ") : mods.rest);
      return { c, product, band, chained: mods.chained, action: base ? applyModifiers(base.expr, base.meaning, mods) : null, why: null as string | null };
    });
    const lineMentionsQty = QTY_WORD.test(clean(body));
    let i = 0;
    while (i < read.length) {
      const r = read[i];
      if (r.band && r.action && lineMentionsQty) {
        const group = [r];
        while (i + 1 < read.length && read[i + 1].band && read[i + 1].action && read[i + 1].product.toLowerCase() === r.product.toLowerCase()) group.push(read[++i]);
        i++;
        const built = bandsToFormula(group.map(g => ({ band: g.band!, expr: g.action!.expr, meaning: g.action!.meaning })), group.some(g => g.chained));
        notes.push(...built.notes);
        const label = group.length > 1 ? `${r.product || "Quantity"} pricing by quantity` : nameFor(r.product, r.c);
        push(r.product, lineSaysAll, { name: label.slice(0, 80), formula: built.formula, meaning: built.meaning });
        continue;
      }
      i++;
      if (r.why) { unsupported.push(`"${r.c}" — ${r.why}.`); continue; }
      if (r.band || !r.action) { cantRead(r.c); continue; }
      push(r.product, lineSaysAll, { name: nameFor(r.product, r.c).slice(0, 80), formula: r.action.expr, meaning: r.action.meaning.replace(/^./, ch => ch.toUpperCase()) + "." });
    }
  }
  if (formulas.length) notes.unshift("Read without the AI (no AI key configured): check each formula before adding it.");
  if (formulas.some(f => !f.appliesToAll && !f.products.length)) notes.push("Some rules name no product. Pick the products for them (or say \"all products\") before adding.");
  return { formulas, notes, unsupported, source: "rules" };
}
