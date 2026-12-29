/**
 * Prompt → CRM form values, WITHOUT AI (the built-in rules parser) plus the normalization every prompt result goes through (AI or
 * rules): unknown fields dropped, picklists matched to the org's own values, numbers / dates / emails parsed. Pure + client-safe;
 * Salesforce lookups are resolved separately on the server (lib/crm/server/prompt.ts).
 */
import { CRM_OBJECT_IDS, CRM_OBJECTS, crmFields, type CrmFieldDef, type CrmObjectId } from "./objects";
import { EMAIL_RE, isEmail, matchOption, parseAmount, parseDate } from "./values";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The object the prompt is about: the earliest object keyword wins ("create a contact at account Acme" → contacts); else the hint. */
export function detectObject(prompt: string, hint: CrmObjectId): CrmObjectId {
  const lower = prompt.toLowerCase();
  let best: { id: CrmObjectId; pos: number } | null = null;
  for (const id of CRM_OBJECT_IDS) for (const kw of CRM_OBJECTS[id].keywords) {
    const m = new RegExp(`\\b${esc(kw)}\\b`).exec(lower);
    if (m && (!best || m.index < best.pos)) best = { id, pos: m.index };
  }
  return best?.id ?? hint;
}

/** Aliases that are just prepositions only count when followed by a Capitalized name ("at Globex", not "at the moment"). */
const PREPOSITION_ALIASES = new Set(["at", "from", "for", "called", "named"]);
/** Picklist words too common to infer from a passing mention. */
const IMPLICIT_SKIP = new Set(["new", "open", "other", "none", "closed", "working", "escalated", "pipeline", "commit", "omitted"]);
const CHANNEL_WORDS = new Set(["email", "phone", "web"]);

const STOP_WORDS = ["and", "with", "for", "from", "at", "in", "whose", "who", "which", "that", "located", "based", "closing", "closes", "worth", "owned", "assigned", "reported", "about", "regarding", "valued"];
const STOP_RE = new RegExp(`\\s*(?:[,;\\n]|\\.(?:\\s|$)|\\s(?:${STOP_WORDS.join("|")})\\s)`, "i");
const TEXTAREA_STOP_RE = /\s*(?:[;\n])/;

interface LabelHit { field: CrmFieldDef; start: number; valueStart: number; alias: string }

function labelHits(prompt: string, fields: CrmFieldDef[]): LabelHit[] {
  const terms = fields.flatMap(f => [f.label, ...(f.aliases ?? [])].map(a => ({ f, a: a.toLowerCase() })))
    .sort((x, y) => y.a.length - x.a.length);
  const taken: [number, number][] = [];
  const hits: LabelHit[] = [];
  for (const { f, a } of terms) {
    const re = new RegExp(`\\b${esc(a)}\\b\\s*(?:is|are|=|:|of|as|to|-)?\\s*`, "gi");
    for (let m: RegExpExecArray | null; (m = re.exec(prompt));) {
      const s = m.index, e = s + m[0].length;
      if (taken.some(([ts, te]) => s < te && e > ts)) continue;
      if (PREPOSITION_ALIASES.has(a) && !/^["'A-Z0-9]/.test(prompt.slice(e))) continue;
      if (hits.some(h => h.field.id === f.id)) continue;
      taken.push([s, e]);
      hits.push({ field: f, start: s, valueStart: e, alias: a });
      break;
    }
  }
  return hits.sort((x, y) => x.start - y.start);
}

const clean = (v: string) => v.trim().replace(/^["'“”]+|["'“”.]+$/g, "").trim();

/** Built-in parser: label/alias phrases, emails/phones/urls/amounts/dates, implicit picklist mentions and object-specific name patterns. */
export function parsePromptRules(prompt: string, hint: CrmObjectId, options: Record<string, string[]>, today: string, opts: { force?: boolean } = {}): { object: CrmObjectId; values: Record<string, string>; notes: string[] } {
  const object = opts.force ? hint : detectObject(prompt, hint);
  const fields = crmFields(object);
  const values: Record<string, string> = {};
  const notes: string[] = [];
  const set = (id: string, v: string | null | undefined) => { if (v && !values[id]) values[id] = v; };
  const first = (pred: (f: CrmFieldDef) => boolean) => fields.find(f => pred(f) && !values[f.id]);

  // 0. A date range ("effective from 2027-01-01 to 2027-12-31") fills a start/end date pair (Catalog effective dates).
  const start = fields.find(f => f.type === "date" && /start/i.test(f.label)), end = fields.find(f => f.type === "date" && /end/i.test(f.label));
  const DATE = String.raw`\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}|\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*,? \d{4}`;
  const range = start && end ? new RegExp(String.raw`(${DATE})\s+(?:to|until|till|through|-|–)\s+(${DATE})`, "i").exec(prompt) : null;
  if (range && start && end) { set(start.id, parseDate(range[1], today)); set(end.id, parseDate(range[2], today)); }

  // 1. "Label value" phrases — a value runs to the next label, a stop word or punctuation.
  const hits = labelHits(prompt, fields);
  hits.forEach((h, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].start : prompt.length;
    let chunk = prompt.slice(h.valueStart, end);
    const stop = (h.field.type === "textarea" ? TEXTAREA_STOP_RE : STOP_RE).exec(chunk);
    if (stop) chunk = chunk.slice(0, stop.index);
    const v = clean(chunk);
    // A picklist label only counts when an allowed value follows ("stage Prospecting"); "high priority case" is handled below.
    if (h.field.type === "select") { const hit = matchOption(v, options[h.field.id] ?? h.field.options ?? []); if (hit) set(h.field.id, hit); return; }
    set(h.field.id, v);
  });

  // 2. Pattern values.
  const email = prompt.match(EMAIL_RE)?.[0];
  if (email) set(first(f => f.type === "email")?.id ?? "", email);
  const url = prompt.replace(new RegExp(EMAIL_RE.source, "g"), " ").match(/\b(?:https?:\/\/|www\.)[^\s,;]+|\b[a-z0-9-]+\.(?:com|io|org|net|co|ai|in|uk|de)\b(?:\/[^\s,;]*)?/i)?.[0];
  if (url) set(first(f => f.type === "url")?.id ?? "", url);
  for (const m of prompt.matchAll(/(mobile|cell)?[^\d+]{0,12}(\+?\(?\d[\d\s().-]{6,}\d)/gi)) {
    const digits = m[2].replace(/\D/g, "");
    if (digits.length < 7 || /^\d{4}-\d{2}-\d{2}$/.test(m[2].trim()) || /^\d{4}$/.test(m[2].trim())) continue;
    const mobile = m[1] ? first(f => f.type === "phone" && /mobile/i.test(f.label)) : null;
    set((mobile ?? first(f => f.type === "phone"))?.id ?? "", m[2].trim());
  }
  const emp = prompt.match(/([\d,]+)\s+(?:employees|staff|people|headcount)\b/i);
  if (emp) set(fields.find(f => f.id === "employees")?.id ?? "", emp[1].replace(/,/g, ""));
  const pct = prompt.match(/\b(\d{1,3})\s*%/);
  if (pct) set(fields.find(f => f.sf === "Probability")?.id ?? "", pct[1]);
  const amount = prompt.match(/[$€£₹]\s?[\d,]+(?:\.\d+)?\s*(?:k|m|bn|million|thousand|lakhs?|crores?)?\b|\b[\d,]+(?:\.\d+)?\s*(?:k|m|million|thousand|lakhs?|crores?)\b|\b[\d,]+(?:\.\d+)?\s*(?:usd|inr|eur|gbp|dollars|rupees)\b/i)?.[0];
  if (amount && !(emp && emp[0].includes(amount.trim()))) set(first(f => f.type === "currency")?.id ?? "", amount.trim());
  const dateField = first(f => f.type === "date");
  if (dateField) {
    const dm = prompt.match(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}\b|\b\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*,? \d{4}\b|\bend of (?:the |this )?(?:month|quarter|year)\b|\bin \d+ (?:days?|weeks?|months?|years?)\b|\btomorrow\b/i)?.[0];
    if (dm) set(dateField.id, parseDate(dm, today));
  }

  // 3. Object-specific names.
  if (object === "contacts" || object === "leads") {
    const nm = prompt.match(/\b(?:contact|lead)\s+(?:named\s+|called\s+|for\s+)?(?:(Mr|Ms|Mrs|Dr|Prof)\.?\s+)?([A-Z][\w'’-]+)(?:\s+([A-Z][\w'’-]+))?/);
    if (nm) {
      if (nm[1] && object === "leads") set("salutation", `${nm[1]}.`);
      if (nm[3]) { set("firstName", nm[2]); set("lastName", nm[3]); } else set("lastName", nm[2]);
    }
  }
  if (object === "accounts" || object === "opportunities" || object === "catalogs" || object === "categories") {
    const nameId = { accounts: "accountName", opportunities: "opportunityName", catalogs: "catalogName", categories: "categoryName" }[object];
    const quoted = prompt.match(/["“]([^"”]+)["”]/)?.[1];
    const kw = { accounts: "account", opportunities: "(?:opportunity|opp|deal)", catalogs: "catalog", categories: "(?:sub-?category|category)" }[object];
    const capRun = prompt.match(new RegExp(`\\b${kw}\\s+(?:named\\s+|called\\s+)?([A-Z0-9][\\w&.'’-]*(?:\\s+(?:[A-Z0-9&][\\w&.'’-]*))*)`))?.[1];
    set(nameId, quoted ?? capRun?.replace(/[.]$/, ""));
  }

  // 4. Picklist values mentioned in passing ("hot lead", "high priority", "in Healthcare").
  const textValues = Object.entries(values).filter(([id]) => fields.find(f => f.id === id)?.type !== "select").map(([, v]) => v.toLowerCase());
  const phraseFields = new Map<string, { f: CrmFieldDef; option: string }[]>();
  for (const f of fields) {
    if (f.type !== "select" || values[f.id]) continue;
    for (const o of options[f.id] ?? f.options ?? []) {
      const key = o.toLowerCase();
      if (key.length < 3 || IMPLICIT_SKIP.has(key)) continue;
      const re = new RegExp(`(\\w+\\s+)?\\b${esc(key)}\\b`, "i");
      const m = re.exec(prompt);
      if (!m) continue;
      if (CHANNEL_WORDS.has(key) && !/^(via|by|through|over|from)\s+$/i.test(m[1] ?? "")) continue;
      if (textValues.some(t => t.includes(key))) continue;
      phraseFields.set(key, [...(phraseFields.get(key) ?? []), { f, option: o }]);
    }
  }
  for (const [phrase, list] of [...phraseFields].sort((a, b) => b[0].length - a[0].length)) {
    if (list.length === 1) set(list[0].f.id, list[0].option);
    else notes.push(`"${phrase}" could be ${list.map(l => l.f.label).join(" or ")} — set it in the form.`);
  }

  return { object, values, notes };
}

/** Every prompt result (AI or rules) goes through this: unknown ids dropped, values parsed/validated against the org's picklists. */
export function normalizeValues(object: CrmObjectId, raw: Record<string, unknown>, options: Record<string, string[]>, today: string): { values: Record<string, string>; notes: string[] } {
  const values: Record<string, string> = {};
  const notes: string[] = [];
  for (const f of crmFields(object)) {
    const r = raw[f.id];
    const v = typeof r === "number" ? String(r) : typeof r === "string" ? r.trim() : "";
    if (!v) continue;
    switch (f.type) {
      case "select": {
        const opts = options[f.id] ?? f.options ?? [];
        const hit = matchOption(v, opts);
        if (hit) values[f.id] = hit; else notes.push(`${f.label}: "${v}" isn't one of this org's values — choose it in the form.`);
        break;
      }
      case "currency":
      case "number": {
        const n = parseAmount(v);
        if (n === null) notes.push(`${f.label}: "${v}" isn't a number.`); else values[f.id] = String(n);
        break;
      }
      case "date": {
        const d = parseDate(v, today);
        if (d) values[f.id] = d; else notes.push(`${f.label}: "${v}" isn't a date I can read — pick it in the form.`);
        break;
      }
      case "email":
        if (isEmail(v)) values[f.id] = v; else notes.push(`${f.label}: "${v}" isn't a valid email.`);
        break;
      default:
        values[f.id] = v;
    }
  }
  return { values, notes };
}

export const missingRequired = (object: CrmObjectId, values: Record<string, string>) =>
  crmFields(object).filter(f => f.required && !values[f.id]?.trim()).map(f => f.label);
