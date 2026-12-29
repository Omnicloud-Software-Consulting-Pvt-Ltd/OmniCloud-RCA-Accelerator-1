/**
 * Natural-language interpretation. Produces RuleIntents, which are never trusted as-is: validate.ts checks every
 * one against the product's real attributes before anything is generated.
 *
 * Two interpreters share one output shape:
 *  - parseIntentsWithRules: deterministic. It is grounded in the product's real attribute names and values, so it
 *    works without an AI key, and its results are reproducible.
 *  - parseIntentsWithAi: Claude, given the same attribute list. The model only interprets the text. It never computes prices.
 */
import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "@/lib/config";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import type { IntentCondition, RuleIntent } from "./validate";
import { findValueByPart } from "./validate";
import type { Adjustment, AttributeOperator, LogicOperator, QuantityOperator, QuantityScope } from "./types";

let idCounter = 0;
export const newIntentId = () => `r_${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Matches a phrase with flexible spacing and no partial-word hits: "256 GB" matches "256GB" and "256 gb". */
function phraseRegex(phrase: string): RegExp {
  const body = phrase.trim().split(/[\s_\-]+/).filter(Boolean).map(esc).join("[\\s_\\-]*");
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, "gi");
}

/* ── Product name ── */

export function extractProductName(prompt: string): string | null {
  const patterns = [
    /\b(?:configuration|pricing|procedure|rules?|prices?)\s+for\s+(?:the\s+|a\s+|an\s+|all\s+)?([A-Za-z0-9][\w\- ]*?)(?=\s*(?:[.,;:]|\bif\b|\bwhen\b|\bwith\b|\bwhere\b|\bthat\b|\bhaving\b|$))/i,
    /\bfor\s+(?:the\s+|a\s+|an\s+|all\s+)?([A-Za-z0-9][\w\-]*(?:\s+[A-Za-z0-9][\w\-]*){0,3}?)\s+(?:with|having|that has|that have)\b/i,
    /\bif\s+(?:the\s+|a\s+|an\s+)?([A-Za-z][\w\-]*)\s+(?:has|have|comes with)\b/i,
    // "Create a laptop based pricing procedure", "build a Laptop-based pricing configuration"
    /\b(?:create|build|make|set\s+up|configure|generate)\s+(?:an?\s+|the\s+)?([A-Za-z0-9][\w]*(?:\s+[A-Za-z0-9][\w]*){0,2}?)(?:\s*-\s*|\s+)based\s+(?:pricing|procedure|configuration|price)/i,
    // A prompt that opens with the product: "For Studio Headphones: if …", "For the Laptop, when …"
    /^\s*for\s+(?:the\s+|a\s+|an\s+|all\s+)?([A-Za-z0-9][\w\-]*(?:\s+[A-Za-z0-9][\w\-]*){0,3}?)\s*(?:[:,;]|\s+(?:if|when)\b)/i,
  ];
  for (const p of patterns) {
    const m = prompt.match(p);
    const name = m?.[1]?.trim();
    if (name && !/^(it|this|that|they|them|customer|customers|user|users|the|attributes?|attribute\s+\w+)$/i.test(name)) return name;
  }
  return null;
}

/** "laptops" → "laptop", used when the plural form doesn't resolve to a product. */
export function singularize(name: string): string {
  if (/ies$/i.test(name)) return name.replace(/ies$/i, "y");
  if (/(ss|us)$/i.test(name)) return name;
  if (/(ches|shes|xes|ses)$/i.test(name)) return name.replace(/es$/i, "");
  return name.replace(/s$/i, "");
}

/* ── Clauses ── */

const ADJ_PERCENT = /(\d+(?:\.\d+)?)\s*(?:%|percent\b|per\s*cent\b)/gi;
const ADJ_CURRENCY = /(?:₹|\$|€|£|\b(?:rs|inr|usd|eur|gbp)\b\.?)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rupees|inr|usd|dollars|eur|euros|gbp|pounds)\b/gi;
const ADJ_BARE = /\b(?:add|adds|plus|extra|minus|less|surcharge(?:\s+of)?|charge(?:\s+of)?|discount(?:\s+of)?|(?:reduce|increase|lower|raise)(?:d|s)?\s+(?:it\s+|the\s+price\s+)?by)\s+([\d,]+(?:\.\d+)?)(?!\s*(?:%|percent|[a-z]))/gi;

function countAdjustments(s: string): number {
  return (s.match(ADJ_PERCENT)?.length ?? 0) + (s.match(ADJ_CURRENCY)?.length ?? 0) + (s.match(ADJ_BARE)?.length ?? 0);
}

export function splitClauses(prompt: string): string[] {
  const cleaned = prompt.replace(/\brs\.\s*/gi, "₹").replace(/\r/g, "");
  const sentences = cleaned.split(/[.;!?](?=\s|$)|\n+/).map(s => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    if (countAdjustments(s) < 2) { out.push(s); continue; }
    const parts = s.split(/,?\s+(?:and\s+)?(?=\b(?:for|if|when)\b)|,\s*and\s+/i).map(p => p.trim()).filter(Boolean);
    out.push(...parts);
  }
  return out;
}

/* ── Adjustment ── */

export function parseAdjustment(clause: string, isUpdate: boolean): RuleIntent["adjustment"] & { problems: string[] } {
  const problems: string[] = [];
  let method: Adjustment["method"] | null = null;
  let value: number | null = null;

  const scope = isUpdate && /\bto\s+/i.test(clause) ? clause.slice(clause.search(/\bto\s+/i)) : clause;
  const pct = [...scope.matchAll(ADJ_PERCENT)];
  const cur = [...scope.matchAll(ADJ_CURRENCY)];
  const bare = [...scope.matchAll(ADJ_BARE)];
  if (pct.length) { method = "percent"; value = parseFloat(pct[0][1]); }
  else if (cur.length) { method = "amount"; value = parseFloat((cur[0][1] ?? cur[0][2]).replace(/,/g, "")); }
  else if (bare.length) { method = "amount"; value = parseFloat(bare[0][1].replace(/,/g, "")); }
  if (pct.length + cur.length > 1 && !isUpdate) problems.push(`More than one amount was found in "${clause}". Put each rule in its own sentence.`);

  // "override the price to ₹900", "set the price to 900", "price it at 900": the price becomes the amount.
  if (/\boverride\b|\bset (the )?(unit )?price to\b|\bprice (it |them )?at\b|\bfixed price of\b/i.test(clause) && method !== "percent") {
    // A bare number ("override the price to 1500") has no currency word, so read the number after to / at / of.
    if (value === null) {
      const m = clause.match(/\b(?:to|at|of)\s+([\d,]+(?:\.\d+)?)(?!\s*(?:%|percent))/i);
      if (m) value = parseFloat(m[1].replace(/,/g, ""));
    }
    if (value === null) problems.push(`Give the price to override to in "${clause}".`);
    return { direction: "charge", method: "override", value, problems };
  }

  const discount = /\b(discount|discounted|off|reduce|reduced|reduction|decrease|lower|cheaper|minus|rebate|deduct|less)\b/i.test(clause);
  const charge = /\b(charge|surcharge|additional|add|adds|extra|increase|premium|mark\s*-?up|plus|raise|uplift|more expensive)\b/i.test(clause);
  const direction: Adjustment["direction"] | null = discount ? "discount" : charge ? "charge" : null;
  if (value !== null && direction === null) problems.push(`Say whether ${method === "percent" ? `${value}%` : value} in "${clause}" is a discount or an additional charge.`);
  return { direction, method, value, problems };
}

/* ── Quantity ── */

const QTY_UNITS = "(?:units?|items?|pieces?|pcs|licen[sc]es?|seats?|qty|quantity|copies|nos)";

export function parseQuantity(clause: string, productWords: string[]): IntentCondition | null {
  const products = productWords.filter(Boolean).map(w => esc(w.toLowerCase())).map(w => `${w}(?:e?s)?`);
  const unit = `(?:${[QTY_UNITS, ...products].join("|")})`;
  const hasQtyContext = /\b(quantity|qty|purchases?|purchasing|buys?|buying|orders?|ordering)\b/i.test(clause);
  const ops: [RegExp, QuantityOperator][] = [
    [/\b(?:more than|over|greater than|above|exceeds?|exceeding)\s+(\d+)(?!\s*%)/i, "gt"],
    [/\b(?:at least|minimum of|a minimum of|no less than)\s+(\d+)(?!\s*%)/i, "gte"],
    [/\b(\d+)\s*(?:\+|or more)(?!\s*%)/i, "gte"],
    [/\b(?:less than|fewer than|under|below)\s+(\d+)(?!\s*%)/i, "lt"],
    [/\b(?:at most|up to|no more than|maximum of|a maximum of)\s+(\d+)(?!\s*%)/i, "lte"],
    [/\b(?:exactly)\s+(\d+)(?!\s*%)/i, "eq"],
  ];
  for (const [re, op] of ops) {
    const m = clause.match(re);
    if (!m) continue;
    const after = clause.slice((m.index ?? 0) + m[0].length);
    const unitFollows = new RegExp(`^\\s*(?:or more\\s+)?${unit}\\b`, "i").test(after);
    if (!unitFollows && !hasQtyContext) continue;
    const scope: QuantityScope = /\b(across the quote|in total|total quantity|on the quote|per quote|quote total|whole quote|entire quote)\b/i.test(clause) ? "quote" : "line";
    return { kind: "quantity", operator: op, value: parseInt(m[1], 10), scope };
  }
  return null;
}

/* ── Attribute conditions (grounded in discovered attributes) ── */

const STOP = new Set(["with", "has", "have", "having", "a", "an", "the", "if", "for", "and", "or", "is", "are", "of", "on", "in", "when", "it", "that", "which", "to", "apply", "give", "set", "change", "configured", "equipped", "comes", "come", "where", "its", "their", "any", "all", "every"]);
const CONNECTOR_AFTER = /^\s*(?:is|=|==|:|equals|equal to|of|as|set to)\s+/i;

interface Span { start: number; end: number }
interface ValueHit extends Span { attr: DiscoveredAttribute; value: string }

function attributeMentions(clause: string, attr: DiscoveredAttribute): Span[] {
  const names = [...new Set([attr.name, attr.label].filter(Boolean).map(n => n.trim()))];
  const out: Span[] = [];
  for (const n of names) {
    const re = new RegExp(`(?<![a-z0-9])${n.split(/[\s_\-]+/).map(esc).join("[\\s_\\-]*")}(?:e?s)?(?![a-z0-9])`, "gi");
    for (const m of clause.matchAll(re)) out.push({ start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

function valueHits(clause: string, attributes: DiscoveredAttribute[]): ValueHit[] {
  const hits: ValueHit[] = [];
  for (const attr of attributes) {
    for (const v of attr.values) {
      for (const text of new Set([v.value, v.label].filter(Boolean))) {
        for (const m of clause.matchAll(phraseRegex(text))) hits.push({ start: m.index!, end: m.index! + m[0].length, attr, value: v.value });
      }
    }
  }
  // Keep the longest hit at overlapping positions ("1 TB" over "1").
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  const kept: ValueHit[] = [];
  for (const h of hits) {
    const overlapsOther = kept.some(k => h.start < k.end && k.start < h.end && !(k.start === h.start && k.end === h.end));
    if (!overlapsOther) kept.push(h);
  }
  return kept.sort((a, b) => a.start - b.start);
}

function enteredValueNear(clause: string, mention: Span): string | null {
  const after = clause.slice(mention.end);
  const conn = after.match(CONNECTOR_AFTER);
  if (conn) {
    const rest = after.slice(conn[0].length).split(/[,;]|\s(?:and|or|then|apply|give|add|with)\s/i)[0];
    const tokens = rest.trim().split(/\s+/).slice(0, 3).filter(t => !STOP.has(t.toLowerCase()));
    if (tokens.length) return tokens.join(" ").replace(/[.,;:]+$/, "");
  }
  const before = clause.slice(0, mention.start).trim().split(/\s+/);
  const picked: string[] = [];
  for (let i = before.length - 1; i >= 0 && picked.length < 3; i--) {
    const tok = before[i].replace(/[,;:]+$/, "");
    if (!tok || STOP.has(tok.toLowerCase()) || /[,;:]$/.test(before[i]) && picked.length) break;
    picked.unshift(tok);
  }
  return picked.length ? picked.join(" ") : null;
}

function parseAttributeConditions(clause: string, attributes: DiscoveredAttribute[], problems: string[]): { conditions: IntentCondition[]; logic: LogicOperator } {
  const hits = valueHits(clause, attributes);
  const used = new Set<ValueHit>();
  const byAttr = new Map<string, { attr: DiscoveredAttribute; values: { value: string; at: number }[] }>();
  const addValue = (attr: DiscoveredAttribute, value: string, at: number) => {
    const e = byAttr.get(attr.name) ?? { attr, values: [] };
    if (!e.values.some(v => v.value.toLowerCase() === value.toLowerCase())) e.values.push({ value, at });
    byAttr.set(attr.name, e);
  };

  for (const attr of attributes) {
    for (const mention of attributeMentions(clause, attr)) {
      const near = hits.find(h => !used.has(h) && h.attr === attr && (
        (h.end <= mention.start && mention.start - h.end <= 4) ||
        (h.start >= mention.end && h.start - mention.end <= 16 && CONNECTOR_AFTER.test(clause.slice(mention.end, h.start + 1)))
      ));
      if (near) { used.add(near); addValue(attr, near.value, near.start); continue; }
      const entered = enteredValueNear(clause, mention);
      if (entered && /[0-9a-z]/i.test(entered)) addValue(attr, entered, mention.start);
    }
  }

  // Values named without their attribute ("Intel i7"), when the value belongs to exactly one attribute.
  const groups = new Map<string, ValueHit[]>();
  for (const h of hits) {
    if (used.has(h)) continue;
    const key = `${h.start}:${h.end}`;
    groups.set(key, [...(groups.get(key) ?? []), h]);
  }
  for (const group of groups.values()) {
    const attrs = [...new Set(group.map(g => g.attr))];
    if (attrs.length === 1) { addValue(group[0].attr, group[0].value, group[0].start); continue; }
    const text = clause.slice(group[0].start, group[0].end);
    if (!attrs.some(a => byAttr.has(a.name))) problems.push(`"${text}" is a value of more than one attribute (${attrs.map(a => a.label || a.name).join(", ")}). Name the attribute, for example "${text} ${attrs[0].label || attrs[0].name}".`);
  }

  // Sizes named without their attribute ("if it's 256 GB"): the attribute whose one configured value ends with that size.
  if (byAttr.size === 0) {
    for (const m of clause.matchAll(/(?<![\w.])\d+(?:\.\d+)?\s*(?:tb|gb|mb|ghz|mhz|hz|inch(?:es)?|in|"|mp|mah|w|k|p)(?![a-z])/gi)) {
      const text = m[0].trim();
      const owners = attributes.filter(a => findValueByPart(text, a));
      if (owners.length === 1) addValue(owners[0], text, m.index!);
      else if (owners.length > 1) problems.push(`"${text}" fits more than one attribute (${owners.map(a => a.label || a.name).join(", ")}). Name the attribute, for example "${owners[0].label || owners[0].name} is ${text}".`);
      else problems.push(`"${text}" isn't a configured value of any attribute on this product.`);
    }
  }

  const orUsed = /\bor\b/i.test(clause);
  const conditions: IntentCondition[] = [];
  const firstAt = (e: { values: { at: number }[] }) => Math.min(...e.values.map(v => v.at));
  for (const { attr, values: found } of [...byAttr.values()].sort((a, b) => firstAt(a) - firstAt(b))) {
    const values = [...found].sort((a, b) => a.at - b.at).map(v => v.value);
    if (values.length > 1 && !orUsed) {
      problems.push(`${attr.label || attr.name} can't be ${values.join(" and ")} at the same time. Use "or" if either value should qualify.`);
      continue;
    }
    const operator: AttributeOperator = values.length > 1 ? "in" : "eq";
    conditions.push({ kind: "attribute", attribute: attr.name, operator, values });
  }
  // OR joins conditions only when it sits between different attributes; "i7 or i9" is an IN list.
  const logic: LogicOperator = orUsed && conditions.length > 1 && !conditions.some(c => c.kind === "attribute" && c.operator === "in") ? "OR" : "AND";
  return { conditions, logic };
}

/* ── Rules interpreter ── */

export function parseIntentsWithRules(prompt: string, attributes: DiscoveredAttribute[], productName: string | null): RuleIntent[] {
  const intents: RuleIntent[] = [];
  const productWords = productName ? [productName, ...productName.split(/\s+/)] : [];
  // The product's own name is never an attribute condition: "For Cloud Storage: if Storage is 1 TB" must not read
  // "Storage" twice. Only the FULL name is removed, and only for finding conditions (the clause text is kept as written).
  const nameRe = productName?.trim() ? new RegExp(`(?<![\\w-])${productName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\w-])`, "gi") : null;
  const withoutProduct = (c: string) => (nameRe ? c.replace(nameRe, " ").replace(/\s+/g, " ").trim() : c);
  for (const clause of splitClauses(prompt)) {
    const isUpdate = /\b(change|update|modify|revise|adjust|set|make)\b[\s\S]*\bto\b/i.test(clause);
    const adj = parseAdjustment(clause, isUpdate);
    const problems = [...adj.problems];
    const { conditions, logic } = parseAttributeConditions(withoutProduct(clause), attributes, problems);
    const qty = parseQuantity(clause, productWords);
    if (qty) conditions.push(qty);
    // A sentence that names no condition and no amount ("Create a configuration for Laptop") isn't a rule.
    if (adj.value === null && conditions.length === 0 && problems.length === 0) continue;
    intents.push({
      id: newIntentId(), logic, conditions,
      adjustment: { direction: adj.direction, method: adj.method, value: adj.value },
      action: isUpdate ? "update" : "set", sourceText: clause, problems,
    });
  }
  return intents;
}

/** "HD and Black keep the list price", "no extra charge for Black": a sentence that only says the price doesn't change. */
export function isNoChangeText(text: string): boolean {
  return /\b(keeps?|stays?|remains?|retains?)\b[^.;]*\b(list|base|standard|same|normal|regular)\s+price\b|\b(at|for)\s+(the\s+)?(list|base)\s+price\b|\bunchanged\b|\bno\s+(change|adjustment|extra|additional)\b/i.test(text);
}

/** Drops rules that only say a value keeps the list price (no adjustment): they need nothing in Salesforce. */
export function withoutNoChangeIntents(intents: RuleIntent[]): { intents: RuleIntent[]; dropped: string[] } {
  const dropped = intents.filter(i => i.adjustment.value === null && isNoChangeText(i.sourceText)).map(i => i.sourceText);
  return { intents: intents.filter(i => !(i.adjustment.value === null && isNoChangeText(i.sourceText))), dropped: [...new Set(dropped)] };
}

/* ── AI interpreter ── */

const AI_SYSTEM = `You convert a natural-language attribute pricing request into structured rules. Output ONLY one JSON object, no markdown.
{
  "product": "the product name as written, or null",
  "rules": [{
    "logic": "AND" | "OR",
    "conditions": [
      { "type": "attribute", "attribute": "attribute name", "operator": "eq" | "neq" | "in", "values": ["value as written"] },
      { "type": "quantity", "operator": "gt" | "gte" | "lt" | "lte" | "eq", "value": 10, "scope": "line" | "quote" }
    ],
    "adjustment": { "direction": "charge" | "discount" | null, "method": "percent" | "amount" | "override" | null, "value": number | null },
    "action": "set" | "update",
    "sourceText": "the exact phrase this rule came from"
  }]
}
Rules:
- One rule per pricing requirement. Several attributes that must all hold for one adjustment form ONE rule with AND logic.
- Use the product's attribute names from the list you are given when the user clearly means one of them. Write values the way the
  list spells them only when the user clearly means that value; otherwise copy the user's value exactly. Never invent a value.
- "additional", "extra", "surcharge", "add", "increase" → charge. "discount", "off", "reduce" → discount. Unclear → null.
- "%" → percent. A currency amount (₹, Rs, $, INR) → amount. Magnitude only, no sign.
- "more than 10 laptops/units" → quantity gt 10, scope "line" unless the user says across the quote/in total.
- "change/update ... to X" → action "update" with the new value.
- Values that keep the list price ("HD and Black keep the list price", "no extra charge for Black") are NOT rules: leave them out.
- Never compute a price.`;

export async function parseIntentsWithAi(apiKey: string, prompt: string, attributes: DiscoveredAttribute[], productName: string | null): Promise<{ productName: string | null; intents: RuleIntent[] }> {
  const anthropic = new Anthropic({ apiKey });
  const attrList = attributes.map(a => `- ${a.name}${a.label && a.label !== a.name ? ` (${a.label})` : ""}: ${a.values.length ? a.values.map(v => v.label || v.value).join(", ") : "(free value)"}`).join("\n");
  const msg = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 2048,
    system: AI_SYSTEM,
    messages: [{ role: "user", content: `${productName ? `Product: ${productName}\n` : ""}${attributes.length ? `The product's attributes and values:\n${attrList}\n\n` : ""}Request:\n${prompt}` }],
  });
  const text = msg.content[0]?.type === "text" ? msg.content[0].text.trim() : "";
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("The AI response didn't contain structured rules.");
  return sanitizeAiOutput(JSON.parse(json));
}

const QTY_OPS = new Set(["gt", "gte", "lt", "lte", "eq"]);
const ATTR_OPS = new Set(["eq", "neq", "in"]);

/** Keeps only well-formed fields from the model's output. Exported for tests. */
export function sanitizeAiOutput(raw: unknown): { productName: string | null; intents: RuleIntent[] } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const rules = Array.isArray(r.rules) ? (r.rules as Record<string, unknown>[]) : [];
  const intents: RuleIntent[] = rules.map(rule => {
    const conds = Array.isArray(rule.conditions) ? (rule.conditions as Record<string, unknown>[]) : [];
    const conditions: IntentCondition[] = [];
    for (const c of conds) {
      if (c.type === "quantity" && QTY_OPS.has(String(c.operator)) && Number.isFinite(Number(c.value))) {
        conditions.push({ kind: "quantity", operator: c.operator as QuantityOperator, value: Number(c.value), scope: c.scope === "quote" ? "quote" : "line" });
      } else if (c.type === "attribute" && typeof c.attribute === "string" && c.attribute.trim()) {
        const values = (Array.isArray(c.values) ? c.values : []).filter((v): v is string => typeof v === "string" && !!v.trim()).map(v => v.trim());
        conditions.push({ kind: "attribute", attribute: c.attribute.trim(), operator: ATTR_OPS.has(String(c.operator)) ? (c.operator as AttributeOperator) : "eq", values });
      }
    }
    const a = (rule.adjustment ?? {}) as Record<string, unknown>;
    const value = typeof a.value === "number" && Number.isFinite(a.value) ? Math.abs(a.value) : null;
    return {
      id: newIntentId(),
      logic: rule.logic === "OR" ? "OR" : "AND",
      conditions,
      adjustment: {
        direction: a.direction === "charge" || a.direction === "discount" ? a.direction : null,
        method: a.method === "percent" || a.method === "amount" || a.method === "override" ? a.method : null,
        value,
      },
      action: rule.action === "update" ? "update" : "set",
      sourceText: typeof rule.sourceText === "string" ? rule.sourceText : "",
      problems: [],
    } satisfies RuleIntent;
  });
  return { productName: typeof r.product === "string" && r.product.trim() ? r.product.trim() : null, intents };
}
