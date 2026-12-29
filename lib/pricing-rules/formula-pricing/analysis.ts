/**
 * Formula rule analysis, shared by the screen, the AI extraction and the server. Pure (no Salesforce), unit-tested.
 *  - describeFormula: what a formula reads (inputs), what it starts from (pricing basis), its conditions, kind and the
 *    fixed amounts in it — derived from the parsed formula itself, so it can't disagree with what Salesforce runs.
 *  - analyzeRules: the calculation order per product, exact duplicates, and rules whose result a LATER rule throws away
 *    (a later rule on the same product that starts again from List Price / Unit Cost instead of Net Unit Price).
 *  - previewLine: app-side preview of one line through the rules in order (never a Salesforce result).
 */
import { duplicateRules, enabledRules, type FormulaRule } from "./design";
import { VARIABLES, displayFormula, evaluate, parseFormula, type FormulaNode } from "./formula";

export type PricingBasis = "Net Unit Price" | "List Price" | "Unit Cost" | "Fixed amount" | "Mixed";
export type FormulaKind = "Markup" | "Discount" | "Fixed amount added" | "Fixed amount off" | "Conditional" | "Cap" | "Floor" | "Rounding" | "Set price" | "Quantity-based" | "Custom";

export interface FormulaDescription {
  ok: boolean;
  error: string | null;
  /** Salesforce context-tag form. */
  salesforce: string | null;
  /** Plain names of the values it reads, e.g. ["List Price", "Quantity"]. */
  inputs: string[];
  output: "Net Unit Price";
  basis: PricingBasis | null;
  /** True when it builds on the price so far (earlier steps and earlier formulas are kept). */
  buildsOnEarlier: boolean;
  kind: FormulaKind | null;
  /** IF conditions in plain names, e.g. ["Quantity >= 10"]. */
  conditions: string[];
  quantityDependent: boolean;
  /** Currency amounts used as prices/limits (not multipliers or quantity thresholds), e.g. [25, 1600]. */
  amounts: number[];
  /** Percent change when the formula is a plain multiplier of its basis, e.g. -10 for "* 0.9". */
  percent: number | null;
  /** Every percentage change in it (price × factor anywhere, e.g. inside IF branches), e.g. [-15, 12]. */
  percents: number[];
}

const PRICE_TAGS = ["ListPrice", "NetUnitPrice", "ItemUnitCost__std"];
const label = (tag: string) => VARIABLES.find(v => v.tag === tag)?.label ?? tag;
const show = (n: FormulaNode): string => displayFormula(renderNode(n));
function renderNode(n: FormulaNode): string {
  switch (n.k) {
    case "num": return String(n.v);
    case "var": return n.tag;
    case "neg": return `-${renderNode(n.a)}`;
    case "fn": return `${n.name}(${n.args.map(renderNode).join(", ")})`;
    case "bin": return `${renderNode(n.a)} ${n.op === "==" ? "=" : n.op} ${renderNode(n.b)}`;
  }
}
const vars = (n: FormulaNode): string[] => n.k === "var" ? [n.tag] : n.k === "neg" ? vars(n.a) : n.k === "bin" ? [...vars(n.a), ...vars(n.b)] : n.k === "fn" ? n.args.flatMap(vars) : [];
/** Percent changes of a price value anywhere in the formula: "List Price * 0.85" → -15. */
const factors = (n: FormulaNode): number[] => {
  if (n.k === "bin" && n.op === "*") {
    const [v, k] = n.a.k === "num" ? [n.b, n.a] : [n.a, n.b];
    if (k.k === "num" && v.k === "var" && PRICE_TAGS.includes(v.tag)) return [Math.round((k.v - 1) * 10000) / 100];
  }
  return n.k === "neg" ? factors(n.a) : n.k === "bin" ? [...factors(n.a), ...factors(n.b)] : n.k === "fn" ? n.args.flatMap(factors) : [];
};
const isCmp = (n: FormulaNode) => n.k === "bin" && ["<", ">", "<=", ">=", "==", "!="].includes(n.op);

/** Collects IF conditions and the numbers used as amounts (not multipliers, not in comparisons with Quantity). */
function walk(n: FormulaNode, out: { conditions: string[]; amounts: number[]; fns: Set<string> }, ctx: "value" | "factor" | "cond" = "value") {
  switch (n.k) {
    case "num": if (ctx === "value" && n.v !== 0) out.amounts.push(n.v); return;
    case "var": return;
    case "neg": walk(n.a, out, ctx); return;
    case "bin":
      if (isCmp(n)) {
        out.conditions.push(show(n));
        const qty = vars(n).includes("LineItemQuantity") || vars(n).includes("ItemSubscriptionTerm") || vars(n).includes("PricingTermCount");
        walk(n.a, out, qty ? "cond" : "value"); walk(n.b, out, qty ? "cond" : "value");
        return;
      }
      if (n.op === "*" || n.op === "/") { walk(n.a, out, n.a.k === "num" ? "factor" : ctx); walk(n.b, out, n.b.k === "num" ? "factor" : ctx); return; }
      walk(n.a, out, ctx); walk(n.b, out, ctx); return;
    case "fn":
      out.fns.add(n.name);
      if (n.name === "ROUND") { walk(n.args[0], out, ctx); return; }
      n.args.forEach(a => walk(a, out, ctx));
  }
}

/** The price tag a formula's result is computed from (the "spine" of the expression), ignoring conditions. */
function basisTags(n: FormulaNode): Set<string> {
  switch (n.k) {
    case "num": return new Set();
    case "var": return new Set(PRICE_TAGS.includes(n.tag) ? [n.tag] : []);
    case "neg": return basisTags(n.a);
    case "bin": return isCmp(n) ? new Set() : new Set([...basisTags(n.a), ...basisTags(n.b)]);
    case "fn": return new Set((n.name === "IF" ? n.args.slice(1) : n.name === "ROUND" ? n.args.slice(0, 1) : n.args).flatMap(a => [...basisTags(a)]));
  }
}

export function describeFormula(formula: string): FormulaDescription {
  const f = parseFormula(formula);
  if (!f.ok) return { ok: false, error: f.error, salesforce: null, inputs: [], output: "Net Unit Price", basis: null, buildsOnEarlier: false, kind: null, conditions: [], quantityDependent: false, amounts: [], percent: null, percents: [] };
  const out = { conditions: [] as string[], amounts: [] as number[], fns: new Set<string>() };
  walk(f.ast, out);
  const b = basisTags(f.ast);
  const basis: PricingBasis = b.size === 0 ? "Fixed amount" : b.size > 1 ? "Mixed" : b.has("NetUnitPrice") ? "Net Unit Price" : b.has("ListPrice") ? "List Price" : "Unit Cost";
  // Plain multiplier of the basis: "List Price * 0.9" → -10 %.
  let percent: number | null = null;
  const a = f.ast;
  if (a.k === "bin" && a.op === "*" && ((a.a.k === "var" && a.b.k === "num") || (a.b.k === "var" && a.a.k === "num"))) {
    const m = a.a.k === "num" ? a.a.v : (a.b as { v: number }).v;
    percent = Math.round((m - 1) * 10000) / 100;
  }
  // The kind comes from the OUTERMOST operation (what finally decides the price), not from any function used inside.
  const top = a.k === "fn" && a.name === "ROUND" ? a.args[0] : a;
  let kind: FormulaKind;
  if (top.k === "fn" && top.name === "IF") kind = "Conditional";
  else if (top.k === "fn" && top.name === "MIN") kind = "Cap";
  else if (top.k === "fn" && top.name === "MAX") kind = top.args.some(x => x.k === "num" && x.v === 0) ? "Fixed amount off" : "Floor";
  else if (percent !== null) kind = percent > 0 ? "Markup" : percent < 0 ? "Discount" : "Set price";
  else if (top.k === "bin" && (top.op === "+" || top.op === "-") && (top.a.k === "num" || top.b.k === "num")) kind = top.op === "+" ? "Fixed amount added" : "Fixed amount off";
  else if (a.k === "fn" && a.name === "ROUND") kind = "Rounding";
  else if (b.size === 0) kind = "Set price";
  else if (f.variables.includes("LineItemQuantity")) kind = "Quantity-based";
  else kind = "Custom";
  return {
    ok: true, error: null, salesforce: f.tags,
    inputs: f.variables.map(label), output: "Net Unit Price", basis,
    buildsOnEarlier: f.variables.includes("NetUnitPrice"),
    kind, conditions: [...new Set(out.conditions)],
    quantityDependent: f.variables.includes("LineItemQuantity"),
    amounts: [...new Set(out.amounts)], percent, percents: [...new Set(factors(f.ast))],
  };
}

export interface RuleOverride {
  /** The rule whose result is thrown away… */
  ruleId: string; ruleName: string; position: number;
  /** …by this later rule… */
  byId: string; byName: string; byPosition: number;
  /** …for these products ("All products" when both apply to everything). */
  products: string[];
}
export interface RuleSetAnalysis {
  duplicates: ReturnType<typeof duplicateRules>;
  overrides: RuleOverride[];
  /** Per product named in any rule: the enabled rules that apply to it, in calculation order. */
  chains: { product: string; productId: string | null; rules: { id: string; name: string; position: number }[] }[];
}

const overlap = (a: FormulaRule, b: FormulaRule): string[] | null => {
  if (!a.products.length && !b.products.length) return ["All products"];
  if (!a.products.length) return b.products.map(p => p.name);
  if (!b.products.length) return a.products.map(p => p.name);
  const ids = new Set(b.products.map(p => p.id.slice(0, 15)));
  const both = a.products.filter(p => ids.has(p.id.slice(0, 15))).map(p => p.name);
  return both.length ? both : null;
};

export function analyzeRules(rules: FormulaRule[]): RuleSetAnalysis {
  const pos = new Map(rules.map((r, i) => [r.id, i + 1]));
  const live = enabledRules(rules).filter(r => parseFormula(r.formula).ok);
  const overrides: RuleOverride[] = [];
  live.forEach((r, i) => {
    // The first LATER rule that overlaps and doesn't build on Net Unit Price replaces r's result for the overlap.
    for (const later of live.slice(i + 1)) {
      const both = overlap(r, later);
      if (!both) continue;
      if (describeFormula(later.formula).buildsOnEarlier) continue;
      overrides.push({ ruleId: r.id, ruleName: r.name, position: pos.get(r.id)!, byId: later.id, byName: later.name, byPosition: pos.get(later.id)!, products: both });
      break;
    }
  });
  const named = new Map<string, { product: string; productId: string | null }>();
  live.forEach(r => r.products.forEach(p => named.set(p.id.slice(0, 15), { product: p.name, productId: p.id })));
  const chains = [...named.entries()].map(([id15, p]) => ({
    ...p,
    rules: live.filter(r => !r.products.length || r.products.some(x => x.id.slice(0, 15) === id15)).map(r => ({ id: r.id, name: r.name, position: pos.get(r.id)! })),
  }));
  if (live.some(r => !r.products.length)) chains.push({ product: "Any other product", productId: null, rules: live.filter(r => !r.products.length).map(r => ({ id: r.id, name: r.name, position: pos.get(r.id)! })) });
  return { duplicates: duplicateRules(rules), overrides, chains };
}

export interface PreviewInput { productId: string | null; quantity: number; listPrice: number; netUnitPrice?: number | null; unitCost?: number | null }
export interface PreviewStep { ruleId: string; name: string; inputs: Record<string, number>; result: number | null; error: string | null }
export interface PreviewResult { steps: PreviewStep[]; startUnitPrice: number; finalUnitPrice: number; lineTotal: number }

const r2 = (x: number) => Math.round(x * 100) / 100;
/**
 * App-side preview of one line: the enabled rules that apply to the product, in order, each fed the running net unit
 * price. `netUnitPrice` = the price after the org's standard steps (defaults to list price). NOT a Salesforce result.
 */
export function previewLine(rules: FormulaRule[], line: PreviewInput): PreviewResult {
  const start = line.netUnitPrice ?? line.listPrice;
  let net = start;
  const steps: PreviewStep[] = [];
  for (const r of enabledRules(rules)) {
    if (r.products.length && !(line.productId && r.products.some(p => p.id.slice(0, 15) === line.productId!.slice(0, 15)))) continue;
    const f = parseFormula(r.formula);
    if (!f.ok) { steps.push({ ruleId: r.id, name: r.name, inputs: {}, result: null, error: f.error }); continue; }
    const values: Record<string, number> = { ListPrice: line.listPrice, NetUnitPrice: net, LineItemQuantity: line.quantity, ItemUnitCost__std: line.unitCost ?? 0, ItemDiscountPercentage: 0, ItemDiscountAmount: 0 };
    const inputs = Object.fromEntries(f.variables.map(v => [label(v), values[v] ?? VARIABLES.find(x => x.tag === v)?.sample ?? 0]));
    const v = evaluate(f, values);
    if (!Number.isFinite(v)) { steps.push({ ruleId: r.id, name: r.name, inputs, result: null, error: "The formula doesn't give a number for these values (division by zero?)." }); continue; }
    net = r2(v);
    steps.push({ ruleId: r.id, name: r.name, inputs, result: net, error: null });
  }
  return { steps, startUnitPrice: start, finalUnitPrice: net, lineTotal: r2(net * line.quantity) };
}
