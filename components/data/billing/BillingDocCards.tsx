"use client";

import { ActionCard, type ActionDef } from "@/components/data/dashboardShell";
import { tokens } from "@/components/data/quotes/shared";

/**
 * The action cards on the Payments / Credit Memos / Debit Memos dashboards (e.g. Settle Payment · Record Payment · Payment
 * History) — the same cards every other dashboard in the app uses. Each card opens its own page.
 */
export default function BillingDocCards({ isDark, cards, onLaunch }: { isDark: boolean; cards: ActionDef[]; onLaunch: (id: string) => void }) {
  const t = tokens(isDark);
  return (
    <div data-testid="billing-doc-cards">
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: t.dim, marginBottom: 8 }}>Actions</div>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))" }}>
        {cards.map((c, i) => <ActionCard key={c.id} action={c} isDark={isDark} index={i} onLaunch={onLaunch} />)}
      </div>
    </div>
  );
}
