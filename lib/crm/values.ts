/** Pure value parsing for CRM form fields — shared by the payload builder and the prompt interpreter. Client-safe. */

/** "$1,200.50", "50k", "1.2 million", "₹ 3,00,000" → number; null when it isn't a number. */
export function parseAmount(raw: string): number | null {
  const t = raw.trim().toLowerCase().replace(/^(usd|inr|eur|gbp|cad|aud)\s*/, "").replace(/\s*(usd|inr|eur|gbp|cad|aud|dollars?|rupees?|euros?)$/, "");
  const m = t.match(/^[^\d\-.]*(-?[\d,]*\.?\d+)\s*(k|m|bn|b|thousand|million|billion|lakh|lakhs|crore|crores)?$/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  const mult: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, lakh: 1e5, lakhs: 1e5, crore: 1e7, crores: 1e7 };
  return Math.round(n * (m[2] ? mult[m[2]] : 1) * 100) / 100;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y: number, mo: number, d: number) => {
  const dt = new Date(Date.UTC(y, mo, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
};

/**
 * A date the user typed → YYYY-MM-DD, or null. Accepts ISO, "Dec 31 2026", "31 December 2026", "12/31/2026" (US order),
 * "today", "tomorrow", "in 30 days|weeks|months", "end of month|quarter|year". `today` is YYYY-MM-DD.
 */
export function parseDate(raw: string, today: string): string | null {
  const t = raw.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/,/g, " ").replace(/\s+/g, " ");
  const [ty, tm, td] = today.split("-").map(Number);
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return iso(+m[1], +m[2] - 1, +m[3]);
  if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return iso(+m[3], +m[1] - 1, +m[2]);
  // Excel cells read as text come out as m/d/yy.
  if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/))) return iso(2000 + +m[3], +m[1] - 1, +m[2]);
  if ((m = t.match(/^([a-z]{3})[a-z]*\.? (\d{1,2}) (\d{4})$/)) && MONTHS.includes(m[1])) return iso(+m[3], MONTHS.indexOf(m[1]), +m[2]);
  if ((m = t.match(/^(\d{1,2}) ([a-z]{3})[a-z]*\.? (\d{4})$/)) && MONTHS.includes(m[2])) return iso(+m[3], MONTHS.indexOf(m[2]), +m[1]);
  if (t === "today") return today;
  if (t === "tomorrow") return utc(ty, tm - 1, td + 1);
  if ((m = t.match(/^in (\d+) (day|week|month|year)s?$/))) {
    const n = +m[1];
    return m[2] === "day" ? utc(ty, tm - 1, td + n) : m[2] === "week" ? utc(ty, tm - 1, td + 7 * n) : m[2] === "month" ? clampDay(ty, tm - 1 + n, td) : clampDay(ty + n, tm - 1, td);
  }
  if ((m = t.match(/^(?:the )?end of (?:the |this )?(month|quarter|year)$/))) {
    const endMonth = m[1] === "month" ? tm - 1 : m[1] === "quarter" ? Math.floor((tm - 1) / 3) * 3 + 2 : 11;
    return utc(ty, endMonth + 1, 0);
  }
  return null;
}
/** Calendar arithmetic (overflowing days/months roll over). */
const utc = (y: number, mo: number, d: number) => new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10);
/** Same day N months/years later, clamped to the target month's last day (Jan 31 + 1 month → Feb 28). */
function clampDay(y: number, mo: number, d: number): string {
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return utc(y, mo, Math.min(d, last));
}

export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
export const isEmail = (v: string) => new RegExp(`^${EMAIL_RE.source}$`).test(v.trim());

/** Case-insensitive match against picklist values (also ignoring punctuation: "id decision makers" → "Id. Decision Makers"). */
export function matchOption(raw: string, options: string[]): string | null {
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const n = norm(raw);
  return options.find(o => o.toLowerCase() === raw.trim().toLowerCase()) ?? options.find(o => norm(o) === n) ?? null;
}
