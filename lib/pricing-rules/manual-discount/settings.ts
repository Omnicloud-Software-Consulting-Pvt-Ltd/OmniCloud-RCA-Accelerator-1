/**
 * Manual discount settings: what the user's prompt asks the Reusable Manual Discount Pricing Procedure to do. A prompt is
 * read into these settings (by AI, or by the word rules below when the AI isn't available); the user edits and saves them
 * in the app, previews the steps and only then creates the procedure from the app. Pure (no Salesforce, no AI) so it is
 * unit-tested.
 */
import { MANUAL_LABEL } from "./design";

export const MAX_PRODUCTS = 25;
const PRODUCT_ID = /^01t[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;

export interface ManualProduct { id: string; name: string }

export interface ManualDiscountSettings {
  /** Procedure label in Salesforce; the API name comes from it. */
  procedureName: string;
  /** Apply the Discount (%) typed on the line. */
  percent: boolean;
  /** Apply the Discount Amount typed on the line. */
  amount: boolean;
  /** Empty = every product. */
  products: ManualProduct[];
  /** Also discount lines priced from their last transaction (amendments/renewals). Off by default, like Salesforce's default procedure. */
  includeLastTransaction: boolean;
}

/** What was read from the prompt, before product names are matched to Salesforce products. */
export interface ManualExtraction {
  procedureName: string | null;
  percent: boolean;
  amount: boolean;
  productNames: string[];
  includeLastTransaction: boolean;
  notes: string[];
}

export const DEFAULT_SETTINGS: ManualDiscountSettings = { procedureName: MANUAL_LABEL, percent: true, amount: true, products: [], includeLastTransaction: false };

/** Salesforce API name from the label: letters, digits and single underscores, starting with a letter. */
export function apiNameFor(label: string): string {
  const base = label.trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/_+/g, "_");
  const name = (/^[A-Za-z]/.test(base) ? base : `MD_${base}`).slice(0, 70).replace(/_+$/, "");
  return name || "Reusable_Manual_Discount_Pricing_Procedure";
}

/** Settings sent from the browser, cleaned up (anything unknown is dropped). */
export function readSettings(raw: unknown): ManualDiscountSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const products = Array.isArray(o.products)
    ? (o.products as unknown[]).flatMap(p => {
        const x = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
        return typeof x.id === "string" && typeof x.name === "string" ? [{ id: x.id.trim(), name: x.name.trim().slice(0, 255) }] : [];
      })
    : [];
  const seen = new Set<string>();
  return {
    procedureName: typeof o.procedureName === "string" ? o.procedureName.trim().slice(0, 80) : DEFAULT_SETTINGS.procedureName,
    percent: typeof o.percent === "boolean" ? o.percent : DEFAULT_SETTINGS.percent,
    amount: typeof o.amount === "boolean" ? o.amount : DEFAULT_SETTINGS.amount,
    products: products.filter(p => (seen.has(p.id) ? false : (seen.add(p.id), true))),
    includeLastTransaction: o.includeLastTransaction === true,
  };
}

/** Problems with the settings, in plain words (empty when the procedure can be built). */
export function validateSettings(s: ManualDiscountSettings): string[] {
  const errors: string[] = [];
  if (!s.procedureName.trim()) errors.push("Give the procedure a name.");
  else if (!/[A-Za-z]/.test(s.procedureName)) errors.push("The procedure name needs at least one letter.");
  if (!s.percent && !s.amount) errors.push("Choose at least one discount: percent or amount.");
  if (s.products.length > MAX_PRODUCTS) errors.push(`Up to ${MAX_PRODUCTS} products.`);
  if (s.products.some(p => !PRODUCT_ID.test(p.id))) errors.push("A chosen product isn't a valid Salesforce product.");
  return errors;
}

export const sameSettings = (a: ManualDiscountSettings, b: ManualDiscountSettings) =>
  a.procedureName === b.procedureName && a.percent === b.percent && a.amount === b.amount && a.includeLastTransaction === b.includeLastTransaction &&
  a.products.map(p => p.id).join() === b.products.map(p => p.id).join();

/** Plain-words summary of the settings, shown above the form. */
export function describeSettings(s: ManualDiscountSettings): string {
  const what = s.percent && s.amount ? "the Discount (%) and the Discount Amount" : s.percent ? "only the Discount (%)" : s.amount ? "only the Discount Amount" : "no discount";
  const scope = s.products.length ? `on ${s.products.map(p => p.name).join(", ")}` : "on every product";
  const renew = s.includeLastTransaction ? ", including amendment and renewal lines priced from their last transaction" : "";
  return `"${s.procedureName || "(no name)"}" applies ${what} a sales rep types on a quote or order line, ${scope}${renew}.`;
}

/**
 * Reads a prompt with word rules, for when the AI isn't available (no key) or fails. Conservative: it only turns
 * something off or narrows the products when the prompt says so plainly.
 */
export function extractWithRules(prompt: string): ManualExtraction {
  const text = prompt.replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  const notes: string[] = [];

  const saysPercent = /%|\bpercent(age)?s?\b|\bpct\b/.test(lower);
  const saysAmount = /\bamounts?\b|\bflat\b|\bfixed\b|\babsolute\b|₹|\brs\.?\s|\brupees?\b|\$|\bdollars?\b|\binr\b|\busd\b/.test(lower);
  const onlyPercent = /\b(only|just)\s+(a\s+)?(%|percent(age)?)\b|\bpercent(age)?\s+(discounts?\s+)?only\b|\bno\s+(discount\s+)?amounts?\b|\bwithout\s+(the\s+)?(discount\s+)?amounts?\b/.test(lower);
  const onlyAmount = /\b(only|just)\s+(an?\s+)?(flat|fixed|amount)\b|\b(amount|flat|fixed)\s+(discounts?\s+)?only\b|\bno\s+(%|percent(age)?)\b|\bwithout\s+(the\s+)?(%|percent(age)?)\b/.test(lower);
  let percent = true, amount = true;
  if (onlyPercent && !onlyAmount) amount = false;
  else if (onlyAmount && !onlyPercent) percent = false;
  else if (saysPercent && !saysAmount) amount = false;
  else if (saysAmount && !saysPercent) percent = false;

  const includeLastTransaction = /\b(include|including|also|even)\b[^.]*\b(renewals?|amendments?|amended|renewed|last transaction|previous)\b/.test(lower)
    && !/\b(not|no|exclude|excluding|except|skip)\b[^.]*\b(renewals?|amendments?|last transaction)\b/.test(lower);

  const nameMatch = text.match(/\b(?:called|named|name it|with the name|titled)\s+["“']?([^"”'.,;\n]{3,80})/i);
  const procedureName = nameMatch ? nameMatch[1].trim().replace(/\s+(for|on|that|which|to|with)\b.*$/i, "").trim() || null : null;

  let productNames: string[] = [];
  const everyProduct = /\b(all|every|each|any)\s+(the\s+)?products?\b|\bevery\s*thing\b|\ball items\b/.test(lower);
  if (!everyProduct) {
    const m = text.match(/\b(?:only\s+)?(?:for|on|to)\s+(?:the\s+)?(?:following\s+)?(?:products?\s*:?\s*)?(.+?)(?:\s+only)?(?:[.;!?]|$)/i);
    const list = m?.[1] ?? "";
    // Words that describe the discount, not a product.
    if (list && !/\b(discount|quote|order|line|lines|rep|reps|sales|percent|amount|renewals?|amendments?)\b/i.test(list.split(/,| and /i)[0] ?? "")) {
      productNames = list.split(/\s*(?:,|\band\b|&|\bplus\b)\s*/i).map(x => x.replace(/^(the|a|an)\s+/i, "").replace(/\s+(products?)$/i, "").trim()).filter(x => x.length >= 2 && x.length <= 120).slice(0, MAX_PRODUCTS);
    }
  }
  if (!saysPercent && !saysAmount) notes.push("The prompt doesn't say percent or amount, so both are on.");
  return { procedureName, percent, amount, productNames, includeLastTransaction, notes };
}

/** An AI answer, cleaned up to the same shape (anything missing falls back to the defaults). */
export function readExtraction(raw: Record<string, unknown>): ManualExtraction {
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const names = Array.isArray(raw.productNames) ? raw.productNames.filter((x): x is string => typeof x === "string" && !!x.trim()).map(x => x.trim().slice(0, 120)) : [];
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 10) : [];
  let percent = bool(raw.percent, true), amount = bool(raw.amount, true);
  if (!percent && !amount) { percent = true; amount = true; notes.push("The prompt turned both discounts off, so both are back on. Untick the one you don't want."); }
  return {
    procedureName: typeof raw.procedureName === "string" && raw.procedureName.trim() ? raw.procedureName.trim().slice(0, 80) : null,
    percent, amount,
    productNames: [...new Set(names)].slice(0, MAX_PRODUCTS),
    includeLastTransaction: bool(raw.includeLastTransaction, false),
    notes,
  };
}
