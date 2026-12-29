/**
 * Formula-Based Pricing formulas: written with plain names ("List Price * 1.18"), checked, evaluated on sample values, and
 * translated to the Salesforce context tags a Formula Based Pricing element reads ("ListPrice * 1.18").
 * Pure (no Salesforce calls, no eval), so the screen and the server use the same code and it is unit-tested.
 */

export interface FormulaVariable { label: string; tag: string; description: string; sample: number }

/** The line values a formula can use (tags verified in the RevSalesTransactionContext context definition). */
export const VARIABLES: FormulaVariable[] = [
  { label: "List Price", tag: "ListPrice", description: "The product's price book list price.", sample: 1000 },
  { label: "Net Unit Price", tag: "NetUnitPrice", description: "The unit price so far (after earlier formulas in this procedure).", sample: 1000 },
  { label: "Quantity", tag: "LineItemQuantity", description: "The line quantity.", sample: 2 },
  { label: "Unit Cost", tag: "ItemUnitCost__std", description: "The product's unit cost on the line.", sample: 600 },
  { label: "Discount Percent", tag: "ItemDiscountPercentage", description: "The Discount (%) typed on the line.", sample: 0 },
  { label: "Discount Amount", tag: "ItemDiscountAmount", description: "The Discount Amount typed on the line.", sample: 0 },
  { label: "Subscription Term", tag: "ItemSubscriptionTerm", description: "The line's subscription term, counted in the product's selling-model term unit: YEARS for yearly products (3 = three years), MONTHS for monthly products (36 = three years). Not set on one-time lines.", sample: 12 },
  { label: "Pricing Term Count", tag: "PricingTermCount", description: "Number of selling-model periods the line is charged for, e.g. 3 for a 3-year yearly subscription.", sample: 12 },
];

export const FUNCTIONS = ["IF", "MIN", "MAX", "ROUND", "ABS"] as const;
const ARITY: Record<string, [number, number]> = { IF: [3, 3], MIN: [2, 10], MAX: [2, 10], ROUND: [1, 2], ABS: [1, 1] };

type Node =
  | { k: "num"; v: number }
  | { k: "var"; tag: string }
  | { k: "neg"; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "fn"; name: string; args: Node[] };

export type FormulaNode = Node;
export interface ParsedFormula { ok: true; tags: string; variables: string[]; ast: Node }
export interface FormulaError { ok: false; error: string }

const byLength = [...VARIABLES.flatMap(v => [{ name: v.label, tag: v.tag }, { name: v.tag, tag: v.tag }])].sort((a, b) => b.name.length - a.name.length);

function tokenize(src: string): { tokens: { t: string; v: string }[] } | FormulaError {
  const tokens: { t: string; v: string }[] = [];
  let i = 0;
  // Currency symbols are dropped; commas always separate function values (write 1500, not 1,500).
  const s = src.replace(/[₹$€£](?=\s*\d)/g, "").replace(/×/g, "*").replace(/÷/g, "/");
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = /^\d+(\.\d+)?%?/.exec(s.slice(i));
    if (num) {
      const raw = num[0];
      tokens.push({ t: "num", v: raw.endsWith("%") ? String(Number(raw.slice(0, -1)) / 100) : raw });
      i += raw.length; continue;
    }
    const op = /^(>=|<=|==|!=|<>|[-+*/(),<>=])/.exec(s.slice(i));
    if (op) { tokens.push({ t: "op", v: op[0] }); i += op[0].length; continue; }
    const rest = s.slice(i);
    const v = byLength.find(x => rest.toLowerCase().startsWith(x.name.toLowerCase()) && !/[A-Za-z0-9_]/.test(rest[x.name.length] ?? ""));
    if (v) { tokens.push({ t: "var", v: v.tag }); i += v.name.length; continue; }
    const fn = /^[A-Za-z]+(?=\s*\()/.exec(rest);
    if (fn && (FUNCTIONS as readonly string[]).includes(fn[0].toUpperCase())) { tokens.push({ t: "fn", v: fn[0].toUpperCase() }); i += fn[0].length; continue; }
    const word = /^[A-Za-z_][A-Za-z0-9_ ]*/.exec(rest)?.[0].trim() ?? c;
    return { ok: false, error: `"${word}" isn't a value or function a formula can use. Use: ${VARIABLES.map(x => x.label).join(", ")}; functions ${FUNCTIONS.join(", ")}.` };
  }
  return { tokens };
}

/** Parses a formula written with plain names or Salesforce tags. */
export function parseFormula(src: string): ParsedFormula | FormulaError {
  if (!src.trim()) return { ok: false, error: "Enter a formula." };
  if (src.length > 500) return { ok: false, error: "The formula is too long (500 characters at most)." };
  const tk = tokenize(src);
  if ("ok" in tk) return tk;
  const t = tk.tokens;
  let p = 0;
  const peek = () => t[p];
  const eat = (v: string) => { if (peek()?.v === v) { p++; return true; } return false; };
  const fail = (m: string): never => { throw new Error(m); };
  const comparison = (): Node => {
    const a = additive();
    const op = peek();
    if (op?.t === "op" && ["<", ">", "<=", ">=", "=", "==", "!=", "<>"].includes(op.v)) {
      p++;
      const norm = op.v === "=" ? "==" : op.v === "<>" ? "!=" : op.v;
      return { k: "bin", op: norm, a, b: additive() };
    }
    return a;
  };
  const additive = (): Node => {
    let a = term();
    while (peek()?.t === "op" && (peek().v === "+" || peek().v === "-")) { const op = t[p++].v; a = { k: "bin", op, a, b: term() }; }
    return a;
  };
  const term = (): Node => {
    let a = unary();
    while (peek()?.t === "op" && (peek().v === "*" || peek().v === "/")) { const op = t[p++].v; a = { k: "bin", op, a, b: unary() }; }
    return a;
  };
  const unary = (): Node => (eat("-") ? { k: "neg", a: unary() } : eat("+") ? unary() : primary());
  const primary = (): Node => {
    const x = peek();
    if (!x) return fail("The formula ends too early.");
    if (x.t === "num") { p++; return { k: "num", v: Number(x.v) }; }
    if (x.t === "var") { p++; return { k: "var", tag: x.v }; }
    if (x.t === "fn") {
      p++;
      if (!eat("(")) fail(`${x.v} needs brackets: ${x.v}(…).`);
      const args: Node[] = [];
      if (!eat(")")) {
        do { args.push(comparison()); } while (eat(","));
        if (!eat(")")) fail(`Close the bracket of ${x.v}(…).`);
      }
      const [min, max] = ARITY[x.v];
      if (args.length < min || args.length > max) fail(min === max ? `${x.v} takes ${min} value${min > 1 ? "s" : ""}.` : `${x.v} takes ${min} to ${max} values.`);
      return { k: "fn", name: x.v, args };
    }
    if (eat("(")) { const e = comparison(); if (!eat(")")) fail("A bracket isn't closed."); return e; }
    return fail(`Unexpected "${x.v}".`);
  };
  try {
    const ast = comparison();
    if (p < t.length) fail(`Unexpected "${t[p].v}".`);
    if (isComparison(ast)) fail("The formula must give a price, not a yes/no comparison. Wrap it in IF(…, price, price).");
    const variables = [...new Set(collect(ast))];
    return { ok: true, ast, tags: render(ast), variables };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const isComparison = (n: Node) => n.k === "bin" && ["<", ">", "<=", ">=", "==", "!="].includes(n.op);
const collect = (n: Node): string[] => n.k === "var" ? [n.tag] : n.k === "neg" ? collect(n.a) : n.k === "bin" ? [...collect(n.a), ...collect(n.b)] : n.k === "fn" ? n.args.flatMap(collect) : [];
const PREC: Record<string, number> = { "<": 1, ">": 1, "<=": 1, ">=": 1, "==": 1, "!=": 1, "+": 2, "-": 2, "*": 3, "/": 3 };

/** The formula in Salesforce context-tag form, fully bracketed where precedence needs it. */
function render(n: Node, parentPrec = 0, right = false): string {
  switch (n.k) {
    case "num": return String(n.v);
    case "var": return n.tag;
    case "neg": return `-${render(n.a, 4)}`;
    case "fn": return `${n.name}(${n.args.map(a => render(a)).join(", ")})`;
    case "bin": {
      const pr = PREC[n.op];
      const s = `${render(n.a, pr)} ${n.op} ${render(n.b, pr, true)}`;
      return pr < parentPrec || (right && pr === parentPrec) ? `(${s})` : s;
    }
  }
}

/** Plain-name form for showing a stored formula back ("ListPrice" → "List Price"). */
export function displayFormula(tags: string): string {
  let out = tags;
  for (const v of [...VARIABLES].sort((a, b) => b.tag.length - a.tag.length)) out = out.replace(new RegExp(`\\b${v.tag}\\b`, "g"), v.label);
  return out;
}

/** Evaluates a parsed formula for the given values (by tag; missing → the variable's sample). */
export function evaluate(f: ParsedFormula, values: Partial<Record<string, number>> = {}): number {
  const val = (tag: string) => values[tag] ?? VARIABLES.find(v => v.tag === tag)?.sample ?? 0;
  const ev = (n: Node): number => {
    switch (n.k) {
      case "num": return n.v;
      case "var": return val(n.tag);
      case "neg": return -ev(n.a);
      case "bin": {
        const a = ev(n.a), b = ev(n.b);
        switch (n.op) {
          case "+": return a + b; case "-": return a - b; case "*": return a * b; case "/": return b === 0 ? NaN : a / b;
          case "<": return +(a < b); case ">": return +(a > b); case "<=": return +(a <= b); case ">=": return +(a >= b); case "==": return +(a === b); case "!=": return +(a !== b);
        }
        return NaN;
      }
      case "fn": {
        const xs = n.name === "IF" ? [] : n.args.map(ev);
        switch (n.name) {
          case "IF": return ev(n.args[0]) ? ev(n.args[1]) : ev(n.args[2]);
          case "MIN": return Math.min(...xs); case "MAX": return Math.max(...xs); case "ABS": return Math.abs(xs[0]);
          case "ROUND": { const d = xs[1] ?? 0; const m = 10 ** d; return Math.round(xs[0] * m) / m; }
        }
        return NaN;
      }
    }
  };
  return ev(f.ast);
}

/**
 * Plain sentence → formula (plain names), for the common cases. Null when the sentence isn't recognised: the user then
 * writes the formula directly.
 */
export function formulaFromWords(text: string): { formula: string; meaning: string } | null {
  const s = text.toLowerCase().replace(/[₹$€£,]/g, "").replace(/\s+/g, " ").trim();
  const num = (r: RegExp) => { const m = r.exec(s); return m ? Number(m[1]) : null; };
  const qty = num(/(?:quantity|qty|units?)\s*(?:is\s*)?(?:of\s*)?(?:at least|>=|over|above|more than|greater than|or more|minimum)\s*(\d+(?:\.\d+)?)/) ?? num(/(\d+(?:\.\d+)?)\s*(?:or more|\+)\s*(?:units|qty|quantity)/);
  const pct = num(/(\d+(?:\.\d+)?)\s*%/) ?? num(/(\d+(?:\.\d+)?)\s*percent/);
  const amt = num(/(?:add|plus|\+|increase by|surcharge(?: of)?|fee(?: of)?)\s*(\d+(?:\.\d+)?)(?!\s*%)/);
  const strictQty = qty !== null && /over|above|more than|greater than/.test(s) ? ">" : ">=";
  const f = (n: number) => String(Math.round(n * 1e6) / 1e6);

  if (/cost/.test(s) && pct !== null && /(plus|margin|markup|mark up|\+)/.test(s)) return { formula: `Unit Cost * ${f(1 + pct / 100)}`, meaning: `Unit cost plus ${pct}%.` };
  if (pct !== null && /(off|discount|less|reduce|minus)/.test(s)) {
    const disc = `List Price * ${f(1 - pct / 100)}`;
    if (qty !== null) return { formula: `IF(Quantity ${strictQty} ${qty}, ${disc}, List Price)`, meaning: `${pct}% off the list price when the quantity is ${strictQty === ">" ? "over" : "at least"} ${qty}; otherwise the list price.` };
    return { formula: disc, meaning: `${pct}% off the list price.` };
  }
  if (pct !== null && /(markup|mark up|uplift|increase|add|plus|surcharge|premium|more)/.test(s)) return { formula: `List Price * ${f(1 + pct / 100)}`, meaning: `List price plus ${pct}%.` };
  if (amt !== null && /(off|less|minus|reduce)/.test(s) === false) return { formula: `List Price + ${f(amt)}`, meaning: `List price plus ${amt} per unit.` };
  const off = num(/(?:minus|less|reduce by|subtract)\s*(\d+(?:\.\d+)?)/) ?? num(/(\d+(?:\.\d+)?)\s*off/);
  if (off !== null) return { formula: `MAX(List Price - ${f(off)}, 0)`, meaning: `${off} off the list price (never below 0).` };
  const times = num(/(?:\btimes|\bmultiply by|\bx|×)\s*(\d+(?:\.\d+)?)/);
  if (times !== null) return { formula: `List Price * ${f(times)}`, meaning: `List price × ${times}.` };
  return null;
}
