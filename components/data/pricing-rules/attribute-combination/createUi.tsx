"use client";

/**
 * The building blocks the other pricing-procedure create screens use (Tier-, Volume- and Attribute-Based):
 * the prompt guide, warning panels, suggestion buttons, the analysis checklist, the confirmation summary rows and the
 * progress list. Same look, so this screen reads like the others.
 */
import type { CSSProperties, ReactNode } from "react";
import { Ic, Pill, tokens } from "../shared";
import { recordFormColors, recordInputStyle } from "@/components/forms/RecordForm";

type T = ReturnType<typeof tokens>;

/** The Record Form textarea look. `t` only tells light from dark (dark tokens use the #00D4FF accent). */
export function textareaStyle(t: T): CSSProperties {
  return { ...recordInputStyle(t.accent === "#00D4FF"), minHeight: 120, lineHeight: 1.55, resize: "vertical" };
}

export function PipelineChips({ steps, t }: { steps: string[]; t: T }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontSize: 11, color: t.dim }}>How this works:</div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {steps.map((step, i) => (
          <div key={step} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 999, border: `1px solid ${t.border}`, background: t.surfaceAlt, color: t.body }}>{step}</span>
            {i < steps.length - 1 && <span style={{ color: t.dim }}><Ic n="arrow-right" s={12} /></span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function GuideTier({ label, color, isDark, children }: { label: string; color: string; isDark: boolean; children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <Pill label={label} color={color} isDark={isDark} />
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>{children}</div>
    </div>
  );
}

export function GuideGroup({ heading, points, t, dot }: { heading?: string; points: string[]; t: T; dot?: string }) {
  return (
    <div>
      {heading && <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading, marginBottom: 4 }}>{heading}</div>}
      <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 4 }}>
        {points.map((p, i) => (
          <li key={i} style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, color: t.body }}>
            <span style={{ flexShrink: 0, marginTop: 5, width: 4, height: 4, borderRadius: "50%", background: dot ?? t.accent }} />
            <span>{p}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GuideNote({ children, t, color }: { children: ReactNode; t: T; color: string }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 11.5, color: t.body, background: t.surfaceAlt, border: `1px solid ${t.border}`, borderRadius: 10, padding: "8px 10px" }}>
      <span style={{ flexShrink: 0, marginTop: 1, color }}><Ic n="check-circle" s={12} /></span>
      <span>{children}</span>
    </div>
  );
}

/** The accent "important guidance" box under the prompt guide. */
export function GuidanceBox({ isDark, items }: { isDark: boolean; items: { strong: string; text: string }[] }) {
  const t = tokens(isDark);
  return (
    <div style={{ borderRadius: 12, border: `1px solid ${t.accent}40`, background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,212,255,0.05)", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
      {items.map(it => (
        <div key={it.strong} style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, color: t.body }}>
          <span style={{ flexShrink: 0, marginTop: 1, color: t.accent }}><Ic n="info" s={13} /></span>
          <span><strong style={{ color: t.heading }}>{it.strong}</strong> {it.text}</span>
        </div>
      ))}
    </div>
  );
}

export function WarnPanel({ isDark, title, children, tone = "warn" }: { isDark: boolean; title: string; children: ReactNode; tone?: "warn" | "ok" }) {
  const t = tokens(isDark);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, color: tone === "ok" ? "#22C55E" : t.warn, fontWeight: 700, fontSize: 13 }}>
        <Ic n={tone === "ok" ? "check-circle" : "alert"} s={16} /> {title}
      </div>
      {children}
    </div>
  );
}

export function SuggestionButton({ isDark, label, onClick, disabled }: { isDark: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  const t = tokens(isDark);
  return (
    <button onClick={onClick} disabled={disabled} style={{
      display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, padding: "5px 12px", borderRadius: 8, color: "#04101F",
      border: "none", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.5 : 1, background: `linear-gradient(135deg, ${t.accent}, ${t.accentBlue})`,
    }}>
      <Ic n="check" s={11} /> {label}
    </button>
  );
}

export interface CheckItem { status: "success" | "error" | "info"; message: string }

export function StepChecklist({ isDark, items }: { isDark: boolean; items: CheckItem[] }) {
  const t = tokens(isDark);
  if (items.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "14px 16px", borderBottom: `1px solid ${t.border}` }}>
      {items.map((s, i) => {
        const color = s.status === "success" ? "#22C55E" : s.status === "error" ? t.warn : t.dim;
        return (
          <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, color: t.body }}>
            <span style={{ flexShrink: 0, marginTop: 1, color }}><Ic n={s.status === "success" ? "check" : s.status === "error" ? "alert" : "info"} s={13} /></span>
            <span>{s.message}</span>
          </div>
        );
      })}
    </div>
  );
}

export function SummaryRow({ label, items, icon, color, t }: { label: string; items: string[]; icon: string; color: string; t: T }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: t.dim, margin: "0 0 5px" }}>{label}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {items.map((item, i) => (
          <span key={`${item}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, padding: "3px 9px", borderRadius: 999, border: `1px solid ${color}40`, background: `${color}14`, color }}>
            <Ic n={icon} s={11} /> {item}
          </span>
        ))}
      </div>
    </div>
  );
}

export type ProgressStatus = "pending" | "running" | "done" | "warning" | "failed";
const GLYPH: Record<ProgressStatus, string> = { pending: "○", running: "⏳", done: "✓", warning: "⚠", failed: "✕" };

export function ProgressList({ isDark, rows }: { isDark: boolean; rows: { label: string; status: ProgressStatus; detail?: string }[] }) {
  const t = tokens(isDark);
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 10 }}>
      {rows.map((row, i) => (
        <div key={row.label} style={{ display: "flex", flexDirection: "column", padding: "5px 0", borderTop: i === 0 ? "none" : `1px solid ${t.border}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
            <span style={{ color: row.status === "done" ? "#22C55E" : row.status === "failed" ? t.error : row.status === "warning" ? t.warn : t.dim, width: 14 }}>{GLYPH[row.status]}</span>
            <span style={{ color: t.body }}>{row.label}</span>
          </div>
          {row.detail && <div style={{ fontSize: 11, color: t.dim, paddingLeft: 22 }}>{row.detail}</div>}
        </div>
      ))}
    </div>
  );
}

/** A table in the other screens' style: uppercase dim header row, bordered, right-aligned amount column optional. */
export function PlanTable({ isDark, head, rows, alignRight = [] }: { isDark: boolean; head: string[]; rows: ReactNode[][]; alignRight?: number[] }) {
  const t = tokens(isDark);
  const c = recordFormColors(isDark);
  return (
    <div style={{ overflowX: "auto", borderRadius: 10, border: c.cardBorder }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
        <thead>
          <tr style={{ background: c.stripBg }}>
            {head.map((h, i) => <th key={h} style={{ textAlign: alignRight.includes(i) ? "right" : "left", padding: "8px 12px", color: c.label, fontWeight: 600, fontSize: 10.5, textTransform: "uppercase", letterSpacing: 0.3, borderBottom: `1px solid ${t.border}` }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} style={{ borderBottom: i < rows.length - 1 ? `1px solid ${t.border}` : undefined }}>
              {r.map((c, j) => <td key={j} style={{ padding: "8px 12px", color: t.body, textAlign: alignRight.includes(j) ? "right" : "left", verticalAlign: "middle" }}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
