"use client";

import type { ReactNode } from "react";
import { ActionCard, type ActionDef } from "@/components/data/dashboardShell";
import { tokens, GhostButton } from "@/components/data/quotes/shared";
import { Modal } from "@/components/data/billing/billingUi";

/** A RAMP page's own card dashboard (e.g. Ramp Schedules: Create card + History card), same cards as every other dashboard. */
export function RampCards({ isDark, title, subtitle, cards, onLaunch }: { isDark: boolean; title: string; subtitle?: string; cards: ActionDef[]; onLaunch: (id: string) => void }) {
  const t = tokens(isDark);
  return (
    <div data-testid="ramp-page-cards" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 800, color: t.heading }}>{title}</div>
        {subtitle && <div style={{ fontSize: 12, color: t.dim, marginTop: 2 }}>{subtitle}</div>}
      </div>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))" }}>
        {cards.map((c, i) => <ActionCard key={c.id} action={c} isDark={isDark} index={i} onLaunch={onLaunch} />)}
      </div>
    </div>
  );
}

/** "← Back to <page> dashboard" above a RAMP page's history list. */
export function RampBackBar({ isDark, label, onBack }: { isDark: boolean; label: string; onBack: () => void }) {
  return <div><GhostButton isDark={isDark} label={`← ${label}`} onClick={onBack} /></div>;
}

/** Read-only record view (History → View). */
export function RampViewModal({ isDark, title, rows, children, onClose, actions }: { isDark: boolean; title: string; rows: [string, ReactNode][]; children?: ReactNode; onClose: () => void; actions?: ReactNode }) {
  const t = tokens(isDark);
  return (
    <Modal isDark={isDark} title={title} tone="accent" actions={<>{actions}<GhostButton isDark={isDark} label="Close" onClick={onClose} /></>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(140px, 180px) 1fr", gap: "6px 12px", fontSize: 12.5 }}>
          {rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}><span style={{ color: t.dim }}>{k}</span><span style={{ color: t.body }}>{v}</span></div>
          ))}
        </div>
        {children}
      </div>
    </Modal>
  );
}
