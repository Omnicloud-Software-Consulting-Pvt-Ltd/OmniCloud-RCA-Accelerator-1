"use client";

/**
 * Small Record Form–styled pieces shared by the reusable pricing cards (manual discount, formula, tier, volume, bundle,
 * attribute). Purely presentational — no Salesforce calls.
 */
import type { CSSProperties, ReactNode } from "react";
import { recordFormColors } from "@/components/forms/RecordForm";
import { Spinner } from "../shared";

/** A checkbox row in the Record Form look (label text to the right). */
export function CheckRow({ isDark, checked, onChange, children, disabled, ariaLabel }: {
  isDark: boolean; checked: boolean; onChange: (checked: boolean) => void; children: ReactNode; disabled?: boolean; ariaLabel?: string;
}) {
  const c = recordFormColors(isDark);
  return (
    <label className="flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-[12.5px]"
      style={{ color: c.text, cursor: disabled ? "not-allowed" : "pointer", background: isDark ? "rgba(0,212,255,0.03)" : "rgba(246,250,255,0.7)", border: isDark ? "1px solid rgba(0,212,255,0.10)" : "1px solid rgba(0,71,171,0.16)", opacity: disabled ? 0.6 : 1 }}>
      <input type="checkbox" checked={checked} disabled={disabled} aria-label={ariaLabel} onChange={e => onChange(e.target.checked)} style={{ marginTop: 2, accentColor: "#1E90FF" }} />
      <span className="flex-1 min-w-0">{children}</span>
    </label>
  );
}

/** Small status chip for the form header ("Active v3", "Not in Salesforce"…). */
export function ProcedureBadge({ label, tone }: { label: string; tone: "ok" | "warn" | "neutral" }) {
  const col = tone === "ok" ? "#00C875" : tone === "warn" ? "#F59E0B" : "#7C8DB5";
  return <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wide" style={{ color: col, background: `${col}1f`, border: `1px solid ${col}40` }}>{label}</span>;
}

/** Rounded chip (selected product, example prompt…). */
export function chipStyle(isDark: boolean): CSSProperties {
  const c = recordFormColors(isDark);
  return { display: "inline-flex", gap: 6, alignItems: "center", padding: "4px 10px", borderRadius: 999, fontSize: 11.5, color: c.text, background: isDark ? "rgba(0,212,255,0.04)" : "rgba(246,250,255,0.9)", border: isDark ? "1px solid rgba(0,212,255,0.14)" : "1px solid rgba(0,71,171,0.2)" };
}

/** "Working…" line shown while a request runs. */
export function BusyLine({ isDark, label }: { isDark: boolean; label: string | null }) {
  if (!label) return null;
  return <div className="flex items-center gap-2 text-[12px]" style={{ color: recordFormColors(isDark).dim }}><Spinner isDark={isDark} size={13} /> {label}…</div>;
}

/** Small sub-heading inside a RecordSection. */
export function SubLabel({ isDark, children }: { isDark: boolean; children: ReactNode }) {
  return <div className="text-[11px] font-medium" style={{ color: recordFormColors(isDark).label }}>{children}</div>;
}
