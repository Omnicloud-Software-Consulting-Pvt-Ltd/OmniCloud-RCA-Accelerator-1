/**
 * Pure (browser-safe) rendering of a quote's line items for contract documents — used by the server merge and by the
 * Template Studio's sample preview, so both show the same table.
 */
import type { ExistingQuoteLineItem } from "@/lib/quotes/types";

const DASH = "—";

export interface ContractQuoteData {
  quoteId: string;
  quoteNumber: string;
  quoteName: string;
  expirationDate: string;
  currency: string | null;
  subtotal: number | null;
  tax: number | null;
  grandTotal: number | null;
  lines: ExistingQuoteLineItem[];
  billingFrequencies: string[];
}

export function formatMoney(n: number | null | undefined, currency: string | null): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  const code = currency || "USD";
  try { return n.toLocaleString(code === "INR" ? "en-IN" : "en-US", { style: "currency", currency: code, maximumFractionDigits: 2 }); }
  catch { return n.toLocaleString("en-US", { maximumFractionDigits: 2 }); }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Count of every line (bundle components included). */
export function countLines(lines: ExistingQuoteLineItem[]): number {
  return lines.reduce((n, l) => n + 1 + countLines(l.children), 0);
}

/** "Laptop (2), Clinic Bundle (1: Telehealth, Scheduling)" — top-level products with their bundle components. */
export function productsSummary(lines: ExistingQuoteLineItem[]): string {
  if (lines.length === 0) return DASH;
  return lines.map(l => `${l.productName} (${l.quantity}${l.children.length ? `: ${l.children.map(c => c.productName).join(", ")}` : ""})`).join(", ");
}

/**
 * The quote's line items as a plain <table> (only <tr>/<th>/<td>, no attributes — the shape the PDF/DOCX converter reads).
 * Bundle components are numbered under their bundle (1.1, 1.2 …, marked "↳"); components priced inside the bundle show
 * "Included". Subtotal, tax and total rows follow.
 */
export function quoteLineItemsTableHtml(q: Pick<ContractQuoteData, "lines" | "currency" | "subtotal" | "tax" | "grandTotal">): string {
  if (q.lines.length === 0) return "<p><em>No quote line items. Link a quote to this contract (Contract → Quote) to list its products and bundles here.</em></p>";
  const money = (n: number | null) => formatMoney(n, q.currency);
  // Columns: data-w = relative width (PDF/DOCX), class="num" = right-aligned amounts.
  const rows: string[] = [
    "<tr><th data-w=\"0.6\">#</th><th data-w=\"3.2\">Product / Service</th><th class=\"num\" data-w=\"0.7\">Qty</th><th class=\"num\" data-w=\"1.4\">List Price</th><th class=\"num\" data-w=\"1.6\">Amount Before Discount</th><th class=\"num\" data-w=\"1.6\">Discount</th><th class=\"num\" data-w=\"1.4\">Net Unit Price</th><th class=\"num\" data-w=\"1.6\">Line Total</th></tr>",
  ];
  const num = (v: string) => `<td class="num">${v}</td>`;
  let n = 0;
  const walk = (ls: ExistingQuoteLineItem[], depth: number, parentNo: string) => {
    ls.forEach((l, i) => {
      const no = depth === 0 ? String(++n) : `${parentNo}.${i + 1}`;
      const name = `${depth > 0 ? "↳ ".repeat(depth) : ""}${esc(l.productName)}${l.children.length ? " (Bundle)" : ""}`;
      const included = depth > 0 && l.pricingInclusion;
      const gross = (l.listPrice || 0) * (l.quantity || 0);
      const discountAmount = Math.max(0, gross - (l.totalPrice || 0));
      const discount = included ? DASH
        : l.discount ? `${l.discount}% (−${money(discountAmount)})`
        : discountAmount > 0.005 ? `−${money(discountAmount)}` : DASH;
      rows.push(`<tr><td>${no}</td><td>${depth === 0 ? `<strong>${name}</strong>` : name}</td>${num(String(l.quantity))}${num(included ? "Included" : money(l.listPrice))}${num(included ? DASH : money(gross))}${num(discount)}${num(included ? "Included" : money(l.unitPrice))}${num(included ? "Included" : money(l.totalPrice))}</tr>`);
      walk(l.children, depth + 1, no);
    });
  };
  walk(q.lines, 0, "");
  const sum = (ls: ExistingQuoteLineItem[]): number => ls.reduce((s, l) => s + (l.totalPrice || 0) + sum(l.children.filter(c => !c.pricingInclusion)), 0);
  const gross = (ls: ExistingQuoteLineItem[]): number => ls.reduce((s, l) => s + (l.listPrice || 0) * (l.quantity || 0) + gross(l.children.filter(c => !c.pricingInclusion)), 0);
  const subtotal = q.subtotal ?? sum(q.lines);
  const totalDiscount = Math.max(0, gross(q.lines) - sum(q.lines));
  const summary = (label: string, value: string, bold = false) => rows.push(`<tr><td></td><td>${bold ? `<strong>${label}</strong>` : label}</td><td></td><td></td><td></td><td></td><td></td>${num(bold ? `<strong>${value}</strong>` : value)}</tr>`);
  if (totalDiscount > 0.005) {
    summary("Total Before Discount", money(gross(q.lines)));
    summary("Total Discount", `−${money(totalDiscount)}`);
  }
  summary("Subtotal", money(subtotal), true);
  if (q.tax) summary("Tax", money(q.tax));
  summary("Total Contract Value", money(q.grandTotal ?? subtotal + (q.tax ?? 0)), true);
  return `<table>${rows.join("")}</table>`;
}

/** Sample quote for the Template Studio preview (no contract selected): a standalone product plus a bundle with components. */
export const SAMPLE_QUOTE: ContractQuoteData = {
  quoteId: "sample", quoteNumber: "00000456", quoteName: "Sample Enterprise Quote", expirationDate: "2026-12-31", currency: "USD",
  subtotal: 26400, tax: 2376, grandTotal: 28776, billingFrequencies: ["Monthly"],
  lines: [
    { id: "s1", productId: "", productName: "Enterprise Platform License", quantity: 50, unitPrice: 300, listPrice: 320, discount: 6.25, totalPrice: 15000, pricingStatus: null, pricingInclusion: false, parentDraftId: null, rootItemId: null, parentItemId: null, children: [] },
    {
      id: "s2", productId: "", productName: "Customer Success Bundle", quantity: 1, unitPrice: 11400, listPrice: 12000, discount: 5, totalPrice: 11400, pricingStatus: null, pricingInclusion: false, parentDraftId: null, rootItemId: null, parentItemId: null,
      children: [
        { id: "s3", productId: "", productName: "Premium Support (24x7)", quantity: 1, unitPrice: 0, listPrice: 0, discount: 0, totalPrice: 0, pricingStatus: null, pricingInclusion: true, parentDraftId: null, rootItemId: null, parentItemId: null, children: [] },
        { id: "s4", productId: "", productName: "Onboarding & Training (40 hrs)", quantity: 1, unitPrice: 0, listPrice: 0, discount: 0, totalPrice: 0, pricingStatus: null, pricingInclusion: true, parentDraftId: null, rootItemId: null, parentItemId: null, children: [] },
      ],
    },
  ],
};
