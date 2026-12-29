/**
 * Reusable Bundle Based Pricing: one bundle's component adjustments, read from a prompt, matched to the bundle's REAL
 * components (they're never invented), checked, and priced. An adjustment changes the component's price when it is sold
 * inside that bundle: % off, an amount off, or an override price. Pure (no Salesforce, no AI), so it is unit-tested.
 *
 * Two levels (both verified on p17):
 *  - CHILD level: a BundleBasedAdjustment row = this component, inside this parent (the top bundle, or a sub-bundle of it for
 *    nested bundles), inside this root bundle. Salesforce's Bundle Discount step matches it on child lines only.
 *    It prices components priced SEPARATELY inside the bundle; it never reduces the bundle's own price. A component
 *    "included in the bundle price" is set to 0 by that same step (InclusivePrice) even when its row matches (p18 2026-12-09).
 *  - BUNDLE level: Salesforce passes no Parent / Root for the top bundle line and both fields are required on a row, so no
 *    bundle adjustment row can match the bundle itself (verified p18 2026-12-08/09). A whole-bundle adjustment is therefore a
 *    volume band "quantity 1 and above" on the bundle product in the default procedure's volume schedule, written by the
 *    Reusable Volume card's own code; Salesforce applies it in its Volume Discount Entries step (₹500 → ₹450 verified).
 */

export type AdjKind = "Percentage" | "Amount" | "Override";
export const ADJ_KINDS: { value: AdjKind; label: string; hint: string }[] = [
  { value: "Percentage", label: "Percentage (%)", hint: "Percent off the component's price inside this bundle." },
  { value: "Amount", label: "Fixed Amount", hint: "Fixed amount off the component's price inside this bundle." },
  { value: "Override", label: "Price Override", hint: "The component's exact price inside this bundle." },
];

// Same Discount Type choices and labels as the Reusable Tier / Volume cards. A higher price inside the bundle is a Price
// Override (Salesforce also refuses a negative Percentage: "Enter a value of 100 or less").

export interface BundleComponent {
  productId: string; name: string; code: string | null; quantity: number | null; listPrice: number | null;
  /** ProductRelatedComponent.DoesBundlePriceIncludeChild: the bundle's own price covers this component, so Salesforce prices
   *  its line at 0 and a bundle adjustment has nothing to change. null when the org doesn't say. */
  includedInBundle?: boolean | null;
  /** The bundle this component sits in directly: the top bundle, or a sub-bundle inside it (nested). Absent = the top bundle. */
  parentProductId?: string;
  parentName?: string;
  /** 1 = directly inside the top bundle, 2+ = inside a sub-bundle. */
  level?: number;
  /** This component is itself a bundle; its own components follow it in the list. */
  isBundle?: boolean;
}

/** One adjustment per component per parent: the same product can sit in two sub-bundles. */
export const componentKey = (x: { productId: string; parentProductId?: string | null }) => `${(x.parentProductId ?? "").slice(0, 15)}|${x.productId.slice(0, 15)}`;
const sameComponent = (a: { productId: string; parentProductId?: string | null }, b: { productId: string; parentProductId?: string | null }, topId?: string) =>
  a.productId.slice(0, 15) === b.productId.slice(0, 15) && (a.parentProductId ?? topId ?? "").slice(0, 15) === (b.parentProductId ?? topId ?? "").slice(0, 15);
export { sameComponent };

/** A whole-bundle adjustment: changes the price of the bundle line itself. */
export interface BundleLevelAdjustment { kind: AdjKind; value: number }

export function validateBundleLevel(b: BundleLevelAdjustment | null, bundleName = "The bundle"): string[] {
  if (!b) return [];
  if (!Number.isFinite(b.value) || b.value < 0) return [`${bundleName}: the value must be 0 or more. To charge more for the bundle, use Price Override with the higher price.`];
  if (b.kind === "Percentage" && b.value > 100) return [`${bundleName}: a percent can't be over 100.`];
  return [];
}

/** Adjusted components whose price is included in the bundle price (the adjustment has no effect on them). */
export const includedAdjusted = (components: BundleComponent[], adjs: ComponentAdjustment[]) =>
  components.filter(c => c.includedInBundle === true && adjs.some(a => sameComponent(a, c)));
export interface ComponentAdjustment {
  productId: string; productName: string; kind: AdjKind; value: number;
  /** The bundle the component sits in directly (a sub-bundle for nested bundles). Absent = the top bundle. */
  parentProductId?: string; parentName?: string;
}

/** What a prompt says, before names are matched to the bundle's components. */
export interface BundleExtraction {
  bundleName: string | null;
  items: { name: string; kind: AdjKind; value: number }[];
  /** "all components 10% off": applied to every component that has no adjustment of its own. */
  all: { kind: AdjKind; value: number } | null;
  /** "the whole bundle 10% off": an adjustment on the bundle line itself. Absent in older saved data. */
  bundle?: { kind: AdjKind; value: number } | null;
  notes: string[];
}

const num = (s: string) => Number(s.replace(/,/g, ""));
const r2 = (n: number) => Math.round(n * 100) / 100;

export function validateAdjustments(adjs: ComponentAdjustment[], bundleLevel: BundleLevelAdjustment | null = null): string[] {
  const errors: string[] = [];
  if (!adjs.length && !bundleLevel) errors.push("Give the bundle or at least one component an adjustment.");
  const seen = new Set<string>();
  for (const a of adjs) {
    if (seen.has(componentKey(a))) errors.push(`${a.productName}${a.parentName ? ` (in ${a.parentName})` : ""} has more than one adjustment.`);
    seen.add(componentKey(a));
    if (!Number.isFinite(a.value) || a.value < 0) errors.push(`${a.productName}: the value must be 0 or more. To charge more inside the bundle, use Price Override with the higher price.`);
    if (a.kind === "Percentage" && a.value > 100) errors.push(`${a.productName}: a percent can't be over 100.`);
  }
  errors.push(...validateBundleLevel(bundleLevel));
  return errors;
}

export const describeAdjustment = (a: { kind: AdjKind; value: number }, currency = "") => {
  const v = Math.abs(a.value), dir = a.value < 0 ? "increase" : "off";
  return a.kind === "Percentage" ? `${v}% ${dir}` : a.kind === "Amount" ? `${currency}${v.toLocaleString("en-IN")} ${dir}` : `${currency}${a.value.toLocaleString("en-IN")} each`;
};

/** The component's unit price inside the bundle. */
export function componentPrice(listPrice: number, a: { kind: AdjKind; value: number } | null): number {
  if (!a) return r2(listPrice);
  return r2(a.kind === "Percentage" ? listPrice * (1 - a.value / 100) : a.kind === "Amount" ? Math.max(0, listPrice - a.value) : a.value);
}

/* ── Prompt → adjustments (word rules, used when the AI isn't available) ── */

function readValue(seg: string): { kind: AdjKind; value: number; at: number; len: number } | null {
  const money = String.raw`(?:₹|rs\.?\s?|inr\s?|\$|usd\s?)?(\d[\d,]*(?:\.\d+)?)\s*(?:rupees|inr|rs|dollars|usd)?`;
  const pick = (m: RegExpMatchArray | null, kind: AdjKind, sign = 1) => (m ? { kind, value: sign * num(m[1]), at: m.index ?? 0, len: m[0].length } : null);
  const UP = String.raw`(?:increase|increased|more|markup|mark-up|uplift|extra|higher|up)`;
  const RAISE = String.raw`(?:increase|raise|mark\s*up|uplift)(?:d)?\s+(?:it\s+|the\s+price\s+)?by\s+`;
  return pick(seg.match(new RegExp(String.raw`(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)\s*` + UP + String.raw`\b`, "i")), "Percentage", -1)
    ?? pick(seg.match(new RegExp(RAISE + String.raw`(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b)`, "i")), "Percentage", -1)
    ?? pick(seg.match(new RegExp(money + String.raw`\s*` + UP + String.raw`\b`, "i")), "Amount", -1)
    ?? pick(seg.match(new RegExp(RAISE + money, "i")), "Amount", -1)
    ?? pick(seg.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)\s*(?:off|discount|less)?/i), "Percentage")
    ?? pick(seg.match(new RegExp(String.raw`(?:override(?:\s+price)?(?:\s+(?:of|to|at))?|price(?:d)?\s+(?:at|of|to)|set\s+(?:the\s+)?price\s+to|at|for|costs?|=)\s*` + money + String.raw`\s*(?:each|per unit)?`, "i")), "Override")
    ?? pick(seg.match(new RegExp(money + String.raw`\s*(?:off|discount|less|reduction)`, "i")), "Amount")
    ?? pick(seg.match(new RegExp(String.raw`(?:discount|off|reduce(?:d)?\s+by|less)\s+(?:of\s+)?` + money, "i")), "Amount");
}

// Only stand-alone words: "A" in a name like "RCA BP-A Laptop" is part of the name, not the word "a".
const FILLER = /(?<![\w-])(give|gives|get|gets|apply|applies|with|the|a|an|on|of|for|to|component|components|product|discount|discounted|off|price|priced|override|at|is|be|should|must|will|inside|in|and|then|each|increase|increased|raise|raised|markup|uplift|more|by|extra|higher)(?![\w-])/gi;

export function extractWithRules(prompt: string): BundleExtraction {
  const text = prompt.replace(/\s+/g, " ").trim();
  const notes: string[] = [];
  let bundleName: string | null = null;
  let rest = text;
  const head = text.match(/^(.*?\b(?:for|in|inside)\s+(?:the\s+)?(?:existing\s+)?(?:bundle\s+)?["“]?([^"”:;,.]+?(?:\bbundle\b)?)["”]?\s*(?::|,|-|—|\bgive\b|\bwhere\b|\bapply\b|\bset\b|$))/i);
  if (head) { bundleName = head[2].replace(/^(bundle based pricing|bundle pricing)\s+(for\s+)?/i, "").trim() || null; rest = text.slice(head[1].length); }
  if (bundleName && /^(the\s+)?bundle$/i.test(bundleName)) bundleName = null;

  let all: BundleExtraction["all"] = null;
  let bundle: BundleExtraction["all"] = null;
  const items: BundleExtraction["items"] = [];
  // Split into clauses on ; , . and "and" — but not inside numbers like ₹10,000 or 12.5.
  for (const clause of rest.split(/\s*(?:;|\.(?!\d)|,(?!\d{3}\b)|\band\b(?!\s+above))\s*/i).map(c => c.trim()).filter(Boolean)) {
    const v = readValue(clause);
    if (!v) continue;
    const before = clause.slice(0, v.at), after = clause.slice(v.at + v.len);
    const named = (before.replace(FILLER, " ").trim() || after.replace(FILLER, " ").trim()).replace(/["“”]/g, "").replace(/\s+/g, " ").trim();
    // "the whole/entire bundle 10% off", "bundle price 5% off": the bundle line itself, not a component.
    if (/\b(whole|entire|complete|full|overall)\s+bundle\b|\bbundle\s+(?:price|itself|level|total)\b/i.test(clause)) { bundle = { kind: v.kind, value: v.value }; continue; }
    if (/\b(all|every|each|other|remaining)\b/i.test(clause) && /\bcomponents?\b|\bitems?\b|\bproducts?\b|\beverything\b/i.test(clause)) { all = { kind: v.kind, value: v.value }; continue; }
    if (named.length >= 2) items.push({ name: named, kind: v.kind, value: v.value });
  }
  if (!bundleName) notes.push("No bundle was found in the prompt. Choose it below.");
  if (!items.length && !all && !bundle) notes.push("No component adjustments were found in the prompt. Set them below.");
  return { bundleName, items, all, bundle, notes };
}

/** An AI answer, cleaned up to the same shape. */
export function readExtraction(raw: Record<string, unknown>): BundleExtraction {
  const kindOf = (k: unknown): AdjKind => (["Percentage", "Amount", "Override"] as const).find(x => x === k) ?? "Percentage";
  const items = Array.isArray(raw.items) ? raw.items.flatMap(i => {
    const o = (i && typeof i === "object" ? i : {}) as Record<string, unknown>;
    const value = Number(o.value);
    return typeof o.name === "string" && o.name.trim() ? [{ name: o.name.trim().slice(0, 120), kind: kindOf(o.kind), value: Number.isFinite(value) ? value : 0 }] : [];
  }) : [];
  const a = (raw.all && typeof raw.all === "object" ? raw.all : null) as Record<string, unknown> | null;
  const allValue = a ? Number(a.value) : NaN;
  const w = (raw.bundle && typeof raw.bundle === "object" ? raw.bundle : null) as Record<string, unknown> | null;
  const wValue = w ? Number(w.value) : NaN;
  return {
    bundleName: typeof raw.bundleName === "string" && raw.bundleName.trim() ? raw.bundleName.trim().slice(0, 120) : null,
    items, all: a && Number.isFinite(allValue) ? { kind: kindOf(a.kind), value: allValue } : null,
    bundle: w && Number.isFinite(wValue) ? { kind: kindOf(w.kind), value: wValue } : null,
    notes: Array.isArray(raw.notes) ? raw.notes.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 10) : [],
  };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Matches the prompt's component names to the bundle's real components. Unmatched names are reported, never invented. */
const toAdjustment = (c: BundleComponent, kind: AdjKind, value: number): ComponentAdjustment => ({
  productId: c.productId, productName: c.name, kind, value,
  ...(c.parentProductId && (c.level ?? 1) > 1 ? { parentProductId: c.parentProductId, parentName: c.parentName } : {}),
});

export function matchComponents(x: BundleExtraction, components: BundleComponent[]): { adjustments: ComponentAdjustment[]; notes: string[] } {
  const notes: string[] = [];
  const out = new Map<string, ComponentAdjustment>();
  for (const item of x.items) {
    const n = norm(item.name);
    const exact = components.filter(c => norm(c.name) === n);
    const contained = exact.length ? exact : components.filter(c => norm(c.name).includes(n) || n.includes(norm(c.name)));
    // Last resort: a component holding every word of the name (a filler word in a product name may have been dropped).
    const words = n.split(" ").filter(Boolean);
    const partial = contained.length ? contained : components.filter(c => { const cw = new Set(norm(c.name).split(" ")); return words.length > 1 && words.every(w => cw.has(w)); });
    const one = partial.length === 1 ? partial[0] : null;
    if (one) out.set(componentKey(one), toAdjustment(one, item.kind, item.value));
    else if (partial.length > 1) notes.push(`"${item.name}" matches ${partial.map(c => c.parentName && (c.level ?? 1) > 1 ? `${c.name} (in ${c.parentName})` : c.name).join(", ")} in this bundle. Set the right one below.`);
    else notes.push(`"${item.name}" isn't a component of this bundle (components: ${components.map(c => c.name).join(", ") || "none"}). It was left out.`);
  }
  // "All components": every component of the top bundle (sub-bundles' own components only when named).
  if (x.all) for (const c of components.filter(c => (c.level ?? 1) === 1)) if (!out.has(componentKey(c))) out.set(componentKey(c), toAdjustment(c, x.all.kind, x.all.value));
  return { adjustments: [...out.values()], notes };
}

/** Components' prices inside the bundle × quantity. A component included in the bundle price is 0 (Salesforce prices it so). */
export function bundleBreakdown(components: BundleComponent[], adjs: ComponentAdjustment[]): { rows: { key: string; name: string; parentName: string | null; level: number; quantity: number; listPrice: number | null; unitPrice: number | null; total: number | null; adjustment: ComponentAdjustment | null; included: boolean }[]; total: number; listTotal: number } {
  const rows = components.map(c => {
    const a = adjs.find(x => sameComponent(x, c)) ?? null;
    const q = c.quantity ?? 1;
    const included = c.includedInBundle === true;
    const unit = included ? 0 : c.listPrice === null ? (a?.kind === "Override" ? a.value : null) : componentPrice(c.listPrice, a);
    return { key: componentKey(c), name: c.name, parentName: c.parentName ?? null, level: c.level ?? 1, quantity: q, listPrice: c.listPrice, unitPrice: unit, total: unit === null ? null : r2(unit * q), adjustment: included ? null : a, included };
  });
  return { rows, total: r2(rows.reduce((s, r) => s + (r.total ?? 0), 0)), listTotal: r2(rows.reduce((s, r) => s + (r.listPrice ?? 0) * r.quantity, 0)) };
}
