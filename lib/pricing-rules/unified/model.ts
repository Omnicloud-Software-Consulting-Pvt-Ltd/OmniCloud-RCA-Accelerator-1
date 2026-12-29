/**
 * Unified Pricing Procedure Generator — the structured, validated intermediate model between the AI's reading of a
 * business requirement and the Salesforce procedure XML. Pure (no Salesforce calls), so it is unit-tested.
 *
 * ONE procedure per requirement, built from the org's own default pricing procedure:
 *  - "native" techniques (tier, volume, attribute, bundle, manual discount) are the default procedure's OWN steps for
 *    that technique, kept or left out — never re-created or invented;
 *  - "custom" operations (a fixed discount, a surcharge or any formula, scoped to lines by product, product field,
 *    selling model and quantity) become Formula Based Pricing groups, the same element design the Formula card uses.
 * New techniques are added by extending NATIVE_TECHNIQUES or CustomOperation.
 */

/** Native technique → the Salesforce pricing element type(s) that implement it in a pricing procedure. */
export const NATIVE_TECHNIQUES = {
  tier: { label: "Tier-based pricing", elements: ["VolumeTierDiscount"] },
  volume: { label: "Volume-based pricing", elements: ["VolumeDiscount"] },
  attribute: { label: "Attribute-based pricing", elements: ["AttributeDiscount"] },
  bundle: { label: "Bundle-based pricing", elements: ["BundleDiscount"] },
  manualDiscount: { label: "Manual discount (typed by the rep)", elements: ["ManualDiscount"] },
} as const;
export type NativeTechnique = keyof typeof NATIVE_TECHNIQUES;
export const NATIVE_KEYS = Object.keys(NATIVE_TECHNIQUES) as NativeTechnique[];

export const SELLING_MODEL_TYPES = ["OneTime", "TermDefined", "Evergreen"] as const;
export type SellingModelType = (typeof SELLING_MODEL_TYPES)[number];
export const QTY_OPERATORS = [">=", ">", "<=", "<", "=", "between"] as const;
export type QtyOperator = (typeof QTY_OPERATORS)[number];

/** Which quote lines a custom operation applies to. Every part present must hold (AND). Empty = every line. */
export interface Scope {
  /** Product names as the user wrote them (matched to active products in the org). */
  productNames: string[];
  /** Products the operation must NOT apply to ("every Support product except X"). */
  excludeProductNames: string[];
  /** Product field conditions, e.g. { field: "Family", value: "Service" } (field = API name or label, checked in the org). */
  productFields: { field: string; value: string; operator: "equals" | "notEquals" }[];
  sellingModelTypes: SellingModelType[];
  /** "between" = value..to, both inclusive. */
  quantity: { operator: QtyOperator; value: number; to?: number } | null;
}

export type CustomOperation =
  | { kind: "percentDiscount"; percent: number; basis: "ListPrice" | "NetUnitPrice" }
  | { kind: "amountDiscount"; amount: number; basis: "ListPrice" | "NetUnitPrice" }
  | { kind: "formula"; formula: string };

/** A quantity band or adjustment written as a Salesforce schedule row: % off, amount off, or the exact unit price. */
export type RowKind = "Percentage" | "Amount" | "Override";
export const ROW_KINDS: readonly RowKind[] = ["Percentage", "Amount", "Override"];
/** One quantity band (tier/volume): units from..to (to null = and above). */
export interface Band { from: number; to: number | null; kind: RowKind; value: number }
/** One component adjustment inside a bundle (parentName = the sub-bundle it sits in, null = the bundle itself). */
export interface BundleComponentRule { productName: string; parentName: string | null; kind: RowKind; value: number }
export interface BundleRule { bundleName: string; components: BundleComponentRule[]; whole: { kind: RowKind; value: number } | null }

/**
 * A native technique with its OWN numbers: on Create the card writes them as rows in the org's price adjustment schedule
 * (the one the default procedure's step reads). tier/volume: quantity bands for the products in scope (the bands are the
 * quantity condition, so the scope has no quantity); bundle: component / whole-bundle adjustments for one bundle.
 */
/** One attribute-value price: when every condition holds (attribute = value), the line gets a charge, discount or exact price. */
export interface AttributeValueRule { conditions: { attribute: string; value: string }[]; direction: "charge" | "discount"; method: "amount" | "percent" | "override"; value: number }
/** Attribute-value prices for one product, written as the product's attribute adjustment records (same as the Attribute Pricing card). */
export interface AttributeRule { productName: string; rules: AttributeValueRule[] }
export const MAX_ATTRIBUTE_RULES = 30;
/** Plain words for one attribute-value price, e.g. "Color = Grey: +30", "Finish = Oak: 10% off". */
export const describeAttributeRule = (r: AttributeValueRule) => `${r.conditions.map(c => `${c.attribute} = ${c.value}`).join(" and ")}: ${r.method === "override" ? `price ${r.value}` : r.method === "percent" ? `${r.value}% ${r.direction === "charge" ? "more" : "off"}` : `${r.direction === "charge" ? "+" : "−"}${r.value}`}`;

export interface NativeRows { scope?: Scope; bands?: Band[]; bundle?: BundleRule; attribute?: AttributeRule }

export type Operation =
  | { id: string; type: "native"; technique: NativeTechnique; description: string; name?: string; rows?: NativeRows }
  | { id: string; type: "custom"; name: string; description: string; op: CustomOperation; scope: Scope };

/** What the AI (or the user, after editing) says the requirement is. */
export interface Requirement {
  procedureName: string;
  summary: string;
  operations: Operation[];
  /** Questions the requirement leaves open; nothing is created while any is unanswered. */
  questions: string[];
  notes: string[];
  /** false only when the user said reps can't type discounts; otherwise the default procedure's manual discount step is kept. */
  repDiscounts?: boolean;
}

/** A scope after it was checked against the org: the products it resolved to and any problem. */
export interface ResolvedScope {
  products: { id: string; name: string }[];
  /** Excluded products: each becomes a "Product not equal" condition in the line filter. */
  excludedProducts: { id: string; name: string }[];
  /** Plain description of where the products came from (shown in the preview). */
  sources: string[];
  sellingModelTypes: SellingModelType[];
  quantity: Scope["quantity"];
  problems: string[];
}

export const MAX_OPERATIONS = 20;
export const MAX_SCOPE_PRODUCTS = 50;
const ID = /^[a-z0-9-]{1,40}$/i;

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown) => (Array.isArray(v) ? v : []);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** Max products one native band operation writes rows for (each product's rows are written and refreshed one by one). */
export const MAX_NATIVE_PRODUCTS = 10;
export const MAX_BANDS = 20;

/** Reads a scope (custom operation, or the products of a native band operation). */
function readScope(raw: unknown, n: number, problems: string[]): Scope {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const q = (s.quantity && typeof s.quantity === "object" ? s.quantity : null) as Record<string, unknown> | null;
  const qOp = q ? str(q.operator) as QtyOperator : null;
  const qVal = q ? num(q.value) : null;
  const qTo = q && qOp === "between" ? num(q.to) : null;
  const qOk = !!q && !!qOp && QTY_OPERATORS.includes(qOp) && qVal != null && qVal >= 0 && (qOp !== "between" || (qTo != null && qTo >= qVal));
  if (q && !qOk) problems.push(`Operation ${n}: the quantity condition isn't complete.`);
  const SCOPE_KEYS = ["productNames", "productFields", "excludeProductNames", "sellingModelTypes", "quantity"];
  const unknownKeys = Object.keys(s).filter(k => !SCOPE_KEYS.includes(k) && s[k] != null && !(Array.isArray(s[k]) && !(s[k] as unknown[]).length));
  if (unknownKeys.length) problems.push(`Operation ${n}: the condition "${unknownKeys.join(", ")}" can't be used to pick lines; put it inside the formula as IF(condition, new price, Net Unit Price).`);
  const badModels = list(s.sellingModelTypes).map(x => str(x)).filter(x => x && !(SELLING_MODEL_TYPES as readonly string[]).includes(x));
  if (badModels.length) problems.push(`Operation ${n}: unknown selling model "${badModels.join(", ")}".`);
  return {
    productNames: [...new Set(list(s.productNames).map(x => str(x, 120)).filter(Boolean))].slice(0, MAX_SCOPE_PRODUCTS),
    productFields: list(s.productFields).map(x => (x && typeof x === "object" ? x : {}) as Record<string, unknown>).map(x => ({ field: str(x.field, 80), value: str(x.value, 255), operator: (x.operator === "notEquals" ? "notEquals" : "equals") as "equals" | "notEquals" })).filter(x => x.field && x.value).slice(0, 10),
    excludeProductNames: [...new Set(list(s.excludeProductNames).map(x => str(x, 120)).filter(Boolean))].slice(0, MAX_SCOPE_PRODUCTS),
    sellingModelTypes: [...new Set(list(s.sellingModelTypes).map(x => str(x)).filter((x): x is SellingModelType => (SELLING_MODEL_TYPES as readonly string[]).includes(x)))],
    quantity: qOk && qOp && qVal != null ? (qOp === "between" && qTo != null ? { operator: qOp, value: qVal, to: qTo } : { operator: qOp, value: qVal }) : null,
  };
}

const rowKind = (v: unknown): RowKind | null => (ROW_KINDS as readonly unknown[]).includes(v) ? v as RowKind : null;
const fmtBand = (b: Band) => (b.to === null ? `${b.from}+` : `${b.from}–${b.to}`);

/** Problems with quantity bands (Salesforce schedule rules: whole numbers from 1, no overlap, values 0 or more, % up to 100). */
export function bandProblems(bands: Band[]): string[] {
  const out: string[] = [];
  if (!bands.length) out.push("no quantity bands were given");
  if (bands.length > MAX_BANDS) out.push(`up to ${MAX_BANDS} bands`);
  const sorted = [...bands].sort((a, b) => a.from - b.from);
  sorted.forEach((b, i) => {
    if (!Number.isInteger(b.from) || b.from < 1) out.push(`band ${fmtBand(b)}: "from" must be a whole number of at least 1`);
    if (b.to !== null && (!Number.isInteger(b.to) || b.to < b.from)) out.push(`band ${fmtBand(b)}: "to" must be a whole number not below "from"`);
    if (!Number.isFinite(b.value) || b.value < 0) out.push(`band ${fmtBand(b)}: the value must be 0 or more (a price increase is an exact price, kind Override)`);
    if (b.kind === "Percentage" && b.value > 100) out.push(`band ${fmtBand(b)}: a percent can't be over 100`);
    if (b.to === null && i < sorted.length - 1) out.push(`band ${fmtBand(b)}: only the last band can be "and above"`);
    const next = sorted[i + 1];
    if (next && b.to !== null && next.from <= b.to) out.push(`bands ${fmtBand(b)} and ${fmtBand(next)} overlap`);
  });
  return out;
}

/** Plain words for one band or adjustment, e.g. "20% off", "₹50 off", "price 900". */
export const describeRow = (r: { kind: RowKind; value: number }) => (r.kind === "Percentage" ? `${r.value}% off` : r.kind === "Amount" ? `${r.value} off` : `price ${r.value}`);
export const describeBands = (bands: Band[]) => [...bands].sort((a, b) => a.from - b.from).map(b => `qty ${fmtBand(b)}: ${describeRow(b)}`).join("; ");

/**
 * A native operation's own rows (null = none, it only switches the technique on; false = invalid, already reported;
 * { emptyBundle } = a bundle named with no adjustment at all, i.e. it sells at list price and needs no operation).
 */
function readNativeRows(technique: NativeTechnique, raw: Record<string, unknown>, n: number, problems: string[]): NativeRows | null | false | { emptyBundle: string } {
  // The AI writes scope/bands/bundle on the operation; a reviewed requirement sent back for Create keeps them under "rows".
  const nested = (raw.rows && typeof raw.rows === "object" ? raw.rows : null) as Record<string, unknown> | null;
  const op = nested ? { ...raw, ...nested } : raw;
  if ((technique === "tier" || technique === "volume") && Array.isArray(op.bands)) {
    const bands: Band[] = [];
    for (const raw of op.bands as unknown[]) {
      const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const from = num(b.from), to = b.to == null || b.to === "" ? null : num(b.to), value = num(b.value), kind = rowKind(b.kind);
      if (from == null || value == null || !kind || (b.to != null && b.to !== "" && to == null)) { problems.push(`Operation ${n}: a quantity band is incomplete.`); return false; }
      bands.push({ from, to, kind, value });
    }
    const bad = bandProblems(bands);
    if (bad.length) { problems.push(`Operation ${n}: ${bad.join("; ")}.`); return false; }
    const scope = readScope(op.scope, n, problems);
    if (scope.quantity) { problems.push(`Operation ${n}: the quantity bands are the quantity condition; remove the extra quantity condition.`); return false; }
    if (!scope.productNames.length && !scope.productFields.length) { problems.push(`Operation ${n}: name the products (or a product field) the ${technique} bands are for.`); return false; }
    return { scope, bands: bands.sort((a, b) => a.from - b.from) };
  }
  if (technique === "attribute" && op.attribute && typeof op.attribute === "object") {
    const a = op.attribute as Record<string, unknown>;
    const productName = str(a.productName, 120);
    if (!productName) { problems.push(`Operation ${n}: name the product the attribute prices are for.`); return false; }
    const rules: AttributeValueRule[] = [];
    for (const raw of list(a.rules).slice(0, MAX_ATTRIBUTE_RULES + 1)) {
      const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      // One condition can be written flat ({attribute, value}); combinations use "conditions".
      // Inside "conditions" the attribute value may also come as "value"; in the flat form "value" is the number, so the attribute value is "option".
      const conds = (Array.isArray(r.conditions) ? r.conditions.map(c => (c && typeof c === "object" ? c : {}) as Record<string, unknown>).map(c => ({ attribute: str(c.attribute, 120), value: str(c.option ?? c.value, 255) }))
        : [{ attribute: str(r.attribute, 120), value: str(r.option, 255) }]);
      const direction = r.direction === "discount" ? "discount" : r.direction === "charge" ? "charge" : null;
      const method = r.method === "percent" || r.method === "amount" || r.method === "override" ? r.method : null;
      const value = num(r.value);
      if (!conds.length || conds.some(c => !c.attribute || !c.value) || !method || value == null || (method !== "override" && !direction)) { problems.push(`Operation ${n}: an attribute price for ${productName} is incomplete (attribute, value, charge or discount, amount/percent/price and the number).`); return false; }
      if (value < 0 || (method === "percent" && value > 100)) { problems.push(`Operation ${n}: ${productName}: the value must be 0 or more and a percent at most 100.`); return false; }
      rules.push({ conditions: conds, direction: direction ?? "charge", method, value });
    }
    if (!rules.length) return null;
    if (rules.length > MAX_ATTRIBUTE_RULES) { problems.push(`Operation ${n}: up to ${MAX_ATTRIBUTE_RULES} attribute prices per product.`); return false; }
    return { attribute: { productName, rules } };
  }
  if (technique === "bundle" && op.bundle && typeof op.bundle === "object") {
    const b = op.bundle as Record<string, unknown>;
    const bundleName = str(b.bundleName, 120);
    if (!bundleName) { problems.push(`Operation ${n}: name the bundle.`); return false; }
    const components: BundleComponentRule[] = [];
    for (const raw of list(b.components)) {
      const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const kind = rowKind(c.kind), value = num(c.value), productName = str(c.productName, 120);
      if (!productName || !kind || value == null) { problems.push(`Operation ${n}: a bundle component adjustment is incomplete.`); return false; }
      components.push({ productName, parentName: str(c.parentName, 120) || null, kind, value });
    }
    const w = (b.whole && typeof b.whole === "object" ? b.whole : null) as Record<string, unknown> | null;
    const whole = w && rowKind(w.kind) && num(w.value) != null ? { kind: rowKind(w.kind)!, value: num(w.value)! } : null;
    if (!components.length && !whole) return { emptyBundle: bundleName };
    const bad = [...components, ...(whole ? [{ productName: bundleName, kind: whole.kind, value: whole.value }] : [])]
      .filter(c => !Number.isFinite(c.value) || c.value < 0 || (c.kind === "Percentage" && c.value > 100)).map(c => c.productName);
    if (bad.length) { problems.push(`Operation ${n}: ${bad.join(", ")}: the value must be 0 or more and a percent at most 100 (a higher price is an exact price, kind Override).`); return false; }
    return { bundle: { bundleName, components, whole } };
  }
  return null;
}

/**
 * One native bundle operation covers ONE bundle. The AI sometimes packs several bundles into one operation (an array of
 * further {bundleName, components} objects under the bundle, or a "bundles" array); only the first would be written and
 * the rest silently lost. Splits such an operation into one operation per bundle.
 */
export function splitMultiBundleOperation(o: unknown): unknown[] {
  if (!o || typeof o !== "object") return [o];
  const op = o as Record<string, unknown>;
  if (op.type !== "native" || op.technique !== "bundle") return [op];
  const isBundleSpec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as Record<string, unknown>).bundleName === "string";
  const bundleArrays = (holder: Record<string, unknown>) => Object.entries(holder).filter(([k, v]) => k !== "components" && Array.isArray(v) && v.length > 0 && v.every(isBundleSpec));
  const specs: Record<string, unknown>[] = [];
  const holderOf = (x: unknown) => (x && typeof x === "object" ? x : null) as Record<string, unknown> | null;
  const nested = holderOf(op.rows);
  const main = holderOf(nested?.bundle) ?? holderOf(op.bundle);
  if (isBundleSpec(main)) {
    const own = Object.fromEntries(Object.entries(main).filter(([k]) => !bundleArrays(main).some(([a]) => a === k)));
    specs.push(own);
    for (const [, v] of bundleArrays(main)) specs.push(...(v as Record<string, unknown>[]));
  }
  for (const [, v] of bundleArrays(op)) specs.push(...(v as Record<string, unknown>[]));
  if (specs.length <= 1) return [op];
  const baseId = ID.test(str(op.id, 40)) ? str(op.id, 40) : "op-bundle";
  return specs.map((b, j) => {
    const { rows: _rows, bundles: _bundles, ...rest } = op;
    void _rows; void _bundles;
    return { ...rest, id: j === 0 ? baseId : `${baseId}-${j + 1}`.slice(0, 40), name: `${str(b.bundleName, 60)} Bundle Pricing`, bundle: b };
  });
}

/** Reads untrusted input (the AI's JSON or the edited requirement from the browser) into a Requirement + problems. */
export function readRequirement(raw: unknown): { requirement: Requirement; problems: string[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const operations: Operation[] = [];
  const extraNotes: string[] = [];
  list(r.operations).flatMap(splitMultiBundleOperation).slice(0, MAX_OPERATIONS + 1).forEach((o, i) => {
    const op = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
    const id = ID.test(str(op.id, 40)) ? str(op.id, 40) : `op-${i + 1}`;
    const description = str(op.description, 300);
    if (op.type === "native") {
      const technique = str(op.technique) as NativeTechnique;
      if (!NATIVE_KEYS.includes(technique)) { problems.push(`Operation ${i + 1}: "${str(op.technique)}" isn't a supported pricing technique.`); return; }
      const rows = readNativeRows(technique, op, i + 1, problems);
      if (rows === false) return;
      if (rows && "emptyBundle" in rows) { extraNotes.push(`${rows.emptyBundle}: no bundle adjustment was given, so no bundle operation was added; it sells at its list price.`); return; }
      if (!rows && operations.some(x => x.type === "native" && x.technique === technique && !x.rows)) return;
      operations.push({ id, type: "native", technique, description, ...(str(op.name, 80) ? { name: str(op.name, 80) } : {}), ...(rows ? { rows } : {}) });
      return;
    }
    if (op.type !== "custom") { problems.push(`Operation ${i + 1}: unknown operation type.`); return; }
    const c = (op.op && typeof op.op === "object" ? op.op : {}) as Record<string, unknown>;
    const basis = c.basis === "ListPrice" ? "ListPrice" : "NetUnitPrice";
    let custom: CustomOperation | null = null;
    if (c.kind === "percentDiscount") {
      const p = num(c.percent);
      if (p == null || p === 0 || p >= 100 || p <= -1000) problems.push(`Operation ${i + 1}: the percentage must be below 100 (a negative value is an uplift) and not 0.`);
      else custom = { kind: "percentDiscount", percent: p, basis };
    } else if (c.kind === "amountDiscount") {
      const a = num(c.amount);
      if (a == null || a === 0) problems.push(`Operation ${i + 1}: the discount amount is missing.`);
      else custom = { kind: "amountDiscount", amount: a, basis };
    } else if (c.kind === "formula") {
      const f = str(c.formula, 500);
      if (!f) problems.push(`Operation ${i + 1}: the formula is missing.`);
      else custom = { kind: "formula", formula: f };
    } else problems.push(`Operation ${i + 1}: unsupported calculation "${str(c.kind)}".`);
    if (!custom) return;
    const scope = readScope(op.scope, i + 1, problems);
    operations.push({ id, type: "custom", name: str(op.name, 80) || `Operation ${i + 1}`, description, op: custom, scope });
  });
  // A whole-bundle price is stored as a volume band on the bundle product (Reusable Bundle card), so the volume step must run too.
  if (operations.some(o => o.type === "native" && o.rows?.bundle?.whole) && !operations.some(o => o.type === "native" && o.technique === "volume"))
    operations.splice(operations.findIndex(o => o.type === "native" && !!o.rows?.bundle?.whole) + 1, 0, { id: "op-bundle-volume", type: "native", technique: "volume", description: "Needed for the whole-bundle price, which Salesforce stores as a volume band on the bundle product." });
  if (operations.length > MAX_OPERATIONS) { problems.push(`Up to ${MAX_OPERATIONS} operations in one procedure.`); operations.length = MAX_OPERATIONS; }
  if (!operations.length) problems.push("No pricing operation was found in the requirement.");
  const requirement: Requirement = {
    procedureName: str(r.procedureName, 80),
    summary: str(r.summary, 1000),
    operations,
    questions: list(r.questions).map(x => str(x, 300)).filter(Boolean).slice(0, 10),
    notes: [...list(r.notes).map(x => str(x, 300)).filter(Boolean).slice(0, 10), ...extraNotes.filter(n => !list(r.notes).includes(n))],
    ...(r.repDiscounts === false ? { repDiscounts: false } : {}),
  };
  if (!requirement.procedureName) problems.push("The procedure needs a name.");
  for (const o of operations) {
    if (o.type !== "custom" || o.op.kind !== "formula") continue;
    const used = ["Unit Cost", "Subscription Term", "Pricing Term Count"].filter(f => o.op.kind === "formula" && o.op.formula.includes(f));
    const note = used.length ? `"${o.name}" uses ${used.join(", ")}: lines where ${used.length > 1 ? "any of these is" : "it is"} blank get NO price (the formula engine can't test for a blank value). Make sure ${used.length > 1 ? "they are" : "it is"} filled on every line this rule touches.` : "";
    if (note && !requirement.notes.includes(note)) requirement.notes.push(note);
    // The round-down idiom "ROUND(..) * N - N" only runs when the rounded value is above x, so it never goes below 0.
    const withoutRoundDown = o.op.formula.replace(/(\*\s*([0-9.]+))\s*-\s*\2\b/g, "$1");
    if (/[\w)]\s*-\s*[0-9(]/.test(withoutRoundDown) && !/MAX\(/i.test(o.op.formula)) {
      const neg = `"${o.name}" subtracts an amount with no floor: lines cheaper than that amount get a NEGATIVE price. Wrap it as MAX(…, 0) unless that is intended.`;
      if (!requirement.notes.includes(neg)) requirement.notes.push(neg);
    }
  }
  return { requirement, problems };
}

export const REP_DISCOUNT_NOTE = "Discounts reps type on quote lines are kept (the default procedure's own manual discount step). Say \"reps can't discount\" to leave them out.";

/**
 * The AI can leave the rep's manual discount out of a plan; the procedure then silently ignores every discount a rep
 * types. Keeps the default procedure's own manual discount step unless the user said reps can't discount, and only
 * when the default procedure has that step (never invented). Pure: returns a new requirement.
 */
export function withRepDiscounts(requirement: Requirement, defaultHasManualStep: boolean): Requirement {
  if (requirement.repDiscounts === false || !defaultHasManualStep) return requirement;
  if (requirement.operations.some(o => o.type === "native" && o.technique === "manualDiscount")) return requirement;
  if (requirement.operations.length >= MAX_OPERATIONS) return requirement;
  const ids = new Set(requirement.operations.map(o => o.id));
  let id = "op-rep-discount", i = 2;
  while (ids.has(id)) id = `op-rep-discount-${i++}`;
  return {
    ...requirement,
    operations: [{ id, type: "native", technique: "manualDiscount", description: "Applies the discount the rep types on each quote line." }, ...requirement.operations],
    notes: requirement.notes.includes(REP_DISCOUNT_NOTE) ? requirement.notes : [...requirement.notes, REP_DISCOUNT_NOTE],
  };
}

/** Plain-words formula (the Formula card's syntax) that a custom operation sets Net Unit Price to. */
/** Plain words for a quantity condition, e.g. "Quantity 2–5" or "Quantity >= 10". */
export function quantityText(q: Scope["quantity"]): string {
  if (!q) return "";
  return q.operator === "between" ? `Quantity ${q.value}–${q.to ?? q.value}` : `Quantity ${q.operator} ${q.value}`;
}

export function operationFormula(op: CustomOperation, quantity: Scope["quantity"]): string {
  const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6);
  const base = (b: "ListPrice" | "NetUnitPrice") => (b === "ListPrice" ? "List Price" : "Net Unit Price");
  const core = op.kind === "percentDiscount" ? `${base(op.basis)} * ${fmt(1 - op.percent / 100)}`
    : op.kind === "amountDiscount" ? op.amount < 0 ? `${base(op.basis)} + ${fmt(-op.amount)}` : `MAX(${base(op.basis)} - ${fmt(op.amount)}, 0)`
    : op.formula;
  if (!quantity) return core;
  if (quantity.operator === "between") return `IF(Quantity >= ${fmt(quantity.value)}, IF(Quantity <= ${fmt(quantity.to ?? quantity.value)}, ${core}, Net Unit Price), Net Unit Price)`;
  const cmp = quantity.operator === "=" ? "=" : quantity.operator;
  return `IF(Quantity ${cmp} ${fmt(quantity.value)}, ${core}, Net Unit Price)`;
}

/** Quantity condition as a closed interval (strict bounds nudged inward). */
function qtyRange(q: Scope["quantity"]): [number, number] {
  const e = 1e-9;
  if (!q) return [0, Infinity];
  switch (q.operator) {
    case ">=": return [q.value, Infinity];
    case ">": return [q.value + e, Infinity];
    case "<=": return [0, q.value];
    case "<": return [0, q.value - e];
    case "=": return [q.value, q.value];
    default: return [q.value, q.to ?? q.value];
  }
}

/**
 * A later operation that recalculates from List Price (it never reads the current Net Unit Price) replaces whatever an
 * earlier operation set on the same lines. That is sometimes intended ("the fixed price wins") but often a mistake, so
 * the preview says which lines lose the earlier result. Overlap = same products, a shared selling model and quantities.
 */
export function overwriteWarnings(operations: Operation[], scopes: Record<string, ResolvedScope>): string[] {
  const resets = (c: CustomOperation) => (c.kind === "formula" ? !/Net Unit Price/i.test(c.formula) : c.basis === "ListPrice");
  // Earlier price setters: custom operations and native tier/volume bands (native steps run before every custom operation).
  const setters = operations.filter(o => o.type === "custom" || !!o.rows?.bands);
  const nameOf = (o: Operation) => (o.type === "custom" ? o.name : o.name || NATIVE_TECHNIQUES[o.technique].label);
  const rangeOf = (o: Operation, s: ResolvedScope): [number, number] => {
    if (o.type === "custom" || !o.rows?.bands?.length) return qtyRange(s.quantity);
    const bands = o.rows.bands;
    return [Math.min(...bands.map(x => x.from)), bands.some(x => x.to === null) ? Infinity : Math.max(...bands.map(x => x.to ?? 0))];
  };
  const out: string[] = [];
  operations.forEach((later, j) => {
    if (later.type !== "custom" || !resets(later.op)) return;
    const b = scopes[later.id];
    if (!b || b.problems.length) return;
    for (const earlierOp of setters.filter(o => operations.indexOf(o) < j || o.type === "native")) {
      if (earlierOp === later) continue;
      const earlier = { id: earlierOp.id, name: nameOf(earlierOp) };
      const a = scopes[earlier.id];
      if (!a || a.problems.length) continue;
      if (a.sellingModelTypes.length && b.sellingModelTypes.length && !a.sellingModelTypes.some(m => b.sellingModelTypes.includes(m))) continue;
      const [alo, ahi] = rangeOf(earlierOp, a), [blo, bhi] = qtyRange(b.quantity);
      const lo = Math.max(alo, blo), hi = Math.min(ahi, bhi);
      if (lo > hi) continue;
      const excluded = new Set([...a.excludedProducts, ...b.excludedProducts].map(p => p.id));
      let names: string[];
      if (a.products.length && b.products.length) { const ids = new Set(b.products.map(p => p.id)); names = a.products.filter(p => ids.has(p.id) && !excluded.has(p.id)).map(p => p.name); }
      else if (a.products.length || b.products.length) names = (a.products.length ? a.products : b.products).filter(p => !excluded.has(p.id)).map(p => p.name);
      else names = ["every line"];
      if (!names.length) continue;
      const qty = lo === 0 && hi === Infinity ? "" : lo === hi ? ` at quantity ${lo}` : hi === Infinity ? ` at quantity ${Math.ceil(lo)} or more` : ` at quantity ${Math.ceil(lo)}–${Math.floor(hi)}`;
      const shown = names.length > 6 ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more` : names.join(", ");
      const models = a.sellingModelTypes.length && b.sellingModelTypes.length ? a.sellingModelTypes.filter(m => b.sellingModelTypes.includes(m)) : [...a.sellingModelTypes, ...b.sellingModelTypes];
      const label: Record<string, string> = { OneTime: "one-time", TermDefined: "term", Evergreen: "evergreen" };
      const only = models.length ? ` (${models.map(m => label[m] ?? m).join("/")} lines only)` : "";
      out.push(`"${later.name}" recalculates from List Price, so it REPLACES the price "${earlier.name}" set on ${shown}${qty}${only}. If both should apply, make the later one work from Net Unit Price or exclude those lines.`);
    }
  });
  return out;
}

/** Salesforce-safe API name from a procedure label. */
export const unifiedApiName = (label: string) => {
  const s = label.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/__+/g, "_");
  return (/^[A-Za-z]/.test(s) ? s : `P_${s}`).slice(0, 70).replace(/_+$/, "");
};
