/**
 * Saved-quote reconciliation: are the prices Salesforce SAVED on the quote the prices the pricing procedure produces, and do
 * the saved records agree with each other? Pure (numbers in, findings out) so it is unit-tested.
 *
 * Sources (no second pricing engine — every expected number comes from Salesforce or from arithmetic on saved values):
 *   expected per line = Salesforce running the same procedure on the same quote in memory (list, net unit, net total, and the
 *                       pricing waterfall's adjustments by technique)
 *   saved             = the QuoteLineItem / Quote records read back after the save
 * Checks, each counted only when both sides have a value:
 *   line:  ListPrice, NetUnitPrice, NetTotalPrice and TotalPrice vs expected;
 *          Subtotal = ListPrice × Quantity;  TotalAdjustmentAmount = NetTotalPrice − Subtotal
 *   quote: TotalPrice = Σ line TotalPrice;  Subtotal = Σ line Subtotal;  GrandTotal = TotalPrice + Tax
 *          TotalPrice = Σ expected line net totals
 *   tax:   when the org can't calculate tax, the saved Tax must be empty/0; otherwise the saved Tax is reported (its expected
 *          amount comes from the tax engine, which the app doesn't recompute) — listed under notChecked, never counted as a pass.
 * Amounts are compared at the quote currency's precision (half a unit of the last decimal place).
 */

export interface ExpectedLine {
  id: string; product: string | null;
  listPrice: number | null; netUnitPrice: number | null; netTotalPrice: number | null;
  /** Adjustments from Salesforce's pricing waterfall, by technique (element type), per unit or line as Salesforce reports. */
  adjustments?: { technique: string; amount: number | null }[];
}
export interface SavedLine {
  id: string; product: string | null; quantity: number | null;
  listPrice: number | null; netUnitPrice: number | null; netTotalPrice: number | null; totalPrice: number | null;
  subtotal: number | null; totalAdjustmentAmount: number | null; discount: number | null;
  /** A bundle component whose price is included in its bundle's price (Salesforce saves its Subtotal as 0). null = unknown. */
  includedInBundle?: boolean | null;
}
export interface SavedQuoteTotals { subtotal: number | null; totalPrice: number | null; grandTotal: number | null; tax: number | null }
export interface TaxContext { canCalculate: boolean; reason: string }

export interface ReconcileFinding { scope: string; field: string; expected: number | null; saved: number | null; ok: boolean; source: string }
export interface Reconciliation {
  ok: boolean;
  decimals: number;
  checked: number;
  mismatches: ReconcileFinding[];
  findings: ReconcileFinding[];
  /** Fields that weren't compared, and why (so "0 mismatches" never hides an unchecked field). */
  notChecked: { scope: string; field: string; reason: string }[];
  /** Per-technique adjustments Salesforce applied (from its pricing waterfall), for traceability. */
  techniques: { line: string; technique: string; amount: number | null }[];
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export function reconcileQuote(input: { expected: ExpectedLine[]; saved: SavedLine[]; quote: SavedQuoteTotals; decimals: number; tax: TaxContext }): Reconciliation {
  const d = Number.isInteger(input.decimals) && input.decimals >= 0 && input.decimals <= 6 ? input.decimals : 2;
  const tol = 0.5 * 10 ** -d;
  const findings: ReconcileFinding[] = [];
  const notChecked: Reconciliation["notChecked"] = [];
  const check = (scope: string, field: string, expected: number | null, saved: number | null, source: string) => {
    if (expected === null || saved === null) { notChecked.push({ scope, field, reason: expected === null ? `no expected value (${source})` : "not saved by Salesforce" }); return; }
    findings.push({ scope, field, expected: round(expected, d), saved: round(saved, d), source, ok: Math.abs(round(expected, d) - round(saved, d)) <= tol });
  };
  const byId = new Map(input.saved.map(l => [l.id.slice(0, 15), l]));
  const techniques: Reconciliation["techniques"] = [];
  for (const e of input.expected) {
    const s = byId.get(e.id.slice(0, 15));
    const scope = `${e.product ?? e.id} (${e.id})`;
    if (!s) { notChecked.push({ scope, field: "line", reason: "line not found on the saved quote" }); continue; }
    check(scope, "ListPrice", e.listPrice, s.listPrice, "procedure run in Salesforce");
    check(scope, "NetUnitPrice", e.netUnitPrice, s.netUnitPrice, "procedure run in Salesforce");
    check(scope, "NetTotalPrice", e.netTotalPrice, s.netTotalPrice, "procedure run in Salesforce");
    check(scope, "TotalPrice", e.netTotalPrice, s.totalPrice, "procedure run in Salesforce");
    if (s.includedInBundle) check(scope, "Subtotal", 0, s.subtotal, "included in the bundle price");
    else check(scope, "Subtotal", s.listPrice !== null && s.quantity !== null ? s.listPrice * s.quantity : null, s.subtotal, "ListPrice × Quantity");
    check(scope, "TotalAdjustmentAmount", s.netTotalPrice !== null && s.subtotal !== null ? s.netTotalPrice - s.subtotal : null, s.totalAdjustmentAmount, "NetTotalPrice − Subtotal");
    for (const a of e.adjustments ?? []) techniques.push({ line: scope, technique: a.technique, amount: a.amount });
  }
  for (const s of input.saved) if (!input.expected.some(e => e.id.slice(0, 15) === s.id.slice(0, 15))) notChecked.push({ scope: `${s.product ?? s.id} (${s.id})`, field: "line", reason: "not returned by the in-memory pricing run" });
  const sum = (xs: (number | null)[]) => (xs.every(x => x !== null) ? (xs as number[]).reduce((a, b) => a + b, 0) : null);
  const q = input.quote;
  check("Quote", "TotalPrice", sum(input.saved.map(l => l.totalPrice)), q.totalPrice, "Σ line TotalPrice");
  check("Quote", "TotalPrice (vs procedure)", sum(input.expected.map(l => l.netTotalPrice)), q.totalPrice, "Σ procedure line net totals");
  check("Quote", "Subtotal", sum(input.saved.map(l => l.subtotal)), q.subtotal, "Σ line Subtotal");
  check("Quote", "GrandTotal", q.totalPrice !== null ? q.totalPrice + (q.tax ?? 0) : null, q.grandTotal, "TotalPrice + Tax");
  if (!input.tax.canCalculate) check("Quote", "Tax (none expected)", 0, q.tax ?? 0, input.tax.reason);
  else notChecked.push({ scope: "Quote", field: "Tax", reason: `saved tax ${q.tax ?? "empty"}; the expected amount comes from the org's tax engine, which the app doesn't recompute (${input.tax.reason})` });
  const mismatches = findings.filter(f => !f.ok);
  return { ok: mismatches.length === 0 && findings.length > 0, decimals: d, checked: findings.length, mismatches, findings, notChecked, techniques };
}
