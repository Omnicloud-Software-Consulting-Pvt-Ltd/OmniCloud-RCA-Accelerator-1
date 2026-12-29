"use client";

import { Pill, formatCurrency, tokens } from "@/components/data/quotes/shared";
import type { LinePricingInsight } from "@/lib/quotes/server/linePricingInsight";

const RULE_LABEL: Record<LinePricingInsight["rules"][number]["kind"], string> = { formula: "Formula", tier: "Tier", volume: "Volume", attribute: "Attribute", bundle: "Bundle" };

/** Under a saved line: Salesforce's price against the list price, and the pricing rules set up for the product. */
export default function LinePricingNote({ isDark, info, currency, depth, procedure }: { isDark: boolean; info: LinePricingInsight; currency?: string | null; depth: number; procedure: string | null }) {
  const t = tokens(isDark);
  const changed = info.outcome === "rule";
  const color = changed ? "#10B981" : info.note ? t.warn : t.dim;
  const headline = info.listPrice == null || info.netUnitPrice == null ? "Price not read"
    : changed ? `Pricing rule applied: list ${formatCurrency(info.listPrice, currency)} → ${formatCurrency(info.netUnitPrice, currency)} per unit`
    : info.outcome === "discount" ? `List ${formatCurrency(info.listPrice, currency)} − ${info.discount}% manual discount = ${formatCurrency(info.netUnitPrice, currency)} per unit`
    : `List price ${formatCurrency(info.netUnitPrice, currency)} per unit (no pricing rule changed it)`;
  return (
    <div style={{ marginLeft: depth * 18 + 10, padding: "2px 10px 8px", fontSize: 11.5, color: t.dim, display: "flex", flexDirection: "column", gap: 3, borderBottom: `1px solid ${t.border}` }}>
      <span style={{ color, fontWeight: 600 }}>{changed ? "✓ " : info.note ? "! " : ""}{headline}</span>
      {info.rules.length > 0 && (
        <span style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <span>Rules for this product:</span>
          {info.rules.map(r => <Pill key={r.kind + r.label} label={`${RULE_LABEL[r.kind]}: ${r.label}`} color={r.kind === "formula" ? "#1E90FF" : t.accentCyan} isDark={isDark} />)}
        </span>
      )}
      {info.note && <span style={{ color: t.warn }}>{info.note}</span>}
      {changed && procedure && info.rules.some(r => r.kind === "formula") && <span>Priced with {procedure}.</span>}
    </div>
  );
}

