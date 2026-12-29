"use client";

import { useState, type ReactNode, type CSSProperties } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { recordFormColors, recordInputStyle } from "@/components/forms/RecordForm";

const PRESS_TRANSITION = { duration: 0.12, ease: [0.22, 1, 0.36, 1] as const };

/**
 * Self-contained UI kit for the Pricing Rules module — mirrors
 * components/data/quotes/shared.tsx's pattern (each domain module keeps
 * its own icon set/tokens/primitives rather than sharing one).
 */
export function Ic({ n, s = 16 }: { n: string; s?: number }) {
  const p = {
    width: s, height: s, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 1.8,
    strokeLinecap: "round" as const, strokeLinejoin: "round" as const,
  };
  switch (n) {
    case "zap":          return <svg {...p}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>;
    case "edit":         return <svg {...p}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>;
    case "plus":         return <svg {...p}><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>;
    case "check":        return <svg {...p}><polyline points="20 6 9 17 4 12"/></svg>;
    case "check-circle": return <svg {...p}><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>;
    case "alert":        return <svg {...p}><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>;
    case "chevron-down": return <svg {...p}><polyline points="6 9 12 15 18 9"/></svg>;
    case "chevron-right":return <svg {...p}><polyline points="9 18 15 12 9 6"/></svg>;
    case "arrow-left":   return <svg {...p}><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>;
    case "arrow-right":  return <svg {...p}><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>;
    case "sparkles":     return <svg {...p}><path d="M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3z"/></svg>;
    case "list":         return <svg {...p}><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>;
    case "table":        return <svg {...p}><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>;
    case "sliders":      return <svg {...p}><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>;
    case "layers":       return <svg {...p}><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>;
    case "package":      return <svg {...p}><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>;
    case "refresh":      return <svg {...p}><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>;
    case "info":         return <svg {...p}><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>;
    case "x":            return <svg {...p}><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;
    case "activity":     return <svg {...p}><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>;
    case "cube":         return <svg {...p}><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>;
    case "clock":        return <svg {...p}><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>;
    case "copy":         return <svg {...p}><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>;
    case "download":     return <svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>;
    case "code":         return <svg {...p}><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>;
    case "external-link":return <svg {...p}><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>;
    default:             return <svg {...p}><circle cx="12" cy="12" r="4"/></svg>;
  }
}

export function tokens(isDark: boolean) {
  return {
    dark:        isDark,
    bg:          isDark ? "rgba(2,6,20,0.97)"       : "rgba(240,246,255,0.99)",
    surface:     isDark ? "rgba(6,12,32,0.95)"      : "rgba(255,255,255,0.97)",
    surfaceAlt:  isDark ? "rgba(8,16,40,0.9)"       : "rgba(245,250,255,0.98)",
    border:      isDark ? "rgba(0,112,214,0.22)"    : "rgba(0,71,171,0.22)",
    borderBright:isDark ? "rgba(0,212,255,0.30)"    : "rgba(0,112,214,0.34)",
    heading:     isDark ? "rgba(220,235,255,0.97)"  : "rgba(0,15,60,0.92)",
    body:        isDark ? "rgba(170,200,235,0.88)"  : "rgba(0,25,80,0.82)",
    dim:         isDark ? "rgba(90,130,170,0.65)"   : "rgba(15,45,100,0.72)",
    accent:      isDark ? "#00D4FF" : "#0098CC",
    accentBlue:  isDark ? "#1E90FF" : "#0968D3",
    accentCyan:  isDark ? "#3AABFF" : "#1789B0",
    inputBg:     isDark ? "rgba(0,15,40,0.7)"       : "rgba(255,255,255,0.95)",
    inputBorder: isDark ? "rgba(0,112,214,0.25)"    : "rgba(0,71,171,0.26)",
    error:       "#FF4066",
    warn:        "#F59E0B",
    shadow:      isDark ? "none" : "0 1px 2px rgba(15,35,80,0.06), 0 6px 20px rgba(15,35,80,0.08)",
  };
}
export type Tokens = ReturnType<typeof tokens>;

/**
 * Collapsible section card — same look as the Record Form kit's RecordSection (tinted header strip, card body).
 * Stays collapsible (click the strip) because several pricing screens open sections on demand.
 */
export function Section({ title, icon, isDark, defaultOpen = true, children, right }: {
  title: string; icon: string; isDark: boolean; defaultOpen?: boolean; children: ReactNode; right?: ReactNode;
}) {
  const c = recordFormColors(isDark);
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-xl" style={{ background: c.cardBg, border: c.cardBorder, backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}>
      <motion.button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        whileTap={{ scale: 0.995 }}
        transition={PRESS_TRANSITION}
        className={open ? "rounded-t-xl" : "rounded-xl"}
        style={{
          width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 20px",
          background: c.stripBg, border: "none", borderBottom: open ? c.stripBorder : "none", cursor: "pointer", textAlign: "left",
        }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ color: c.sectionIcon, display: "inline-flex" }}><Ic n={icon} s={14} /></span>
          <span style={{ fontSize: 12, fontWeight: 600, color: c.sectionLabel }}>{title}</span>
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {right}
          <span style={{ color: c.dim, display: "inline-flex" }}><Ic n={open ? "chevron-down" : "chevron-right"} s={14} /></span>
        </span>
      </motion.button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: "hidden" }}
          >
            <div style={{ padding: "14px 20px 18px" }}>{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}


export function Pill({ label, color, isDark }: { label: string; color: string; isDark: boolean }) {
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 600,
      padding: "2px 8px", borderRadius: 999, color, background: isDark ? `${color}1c` : `${color}1f`, border: `1px solid ${color}40`,
    }}>
      {label}
    </span>
  );
}

export function PrimaryButton({ label, icon, onClick, disabled, isDark, style, title }: {
  label: string; icon?: string; onClick?: () => void; disabled?: boolean; isDark: boolean; style?: CSSProperties; title?: string;
}) {
  const t = tokens(isDark);
  const [hovered, setHovered] = useState(false);
  return (
    <motion.button
      onClick={onClick}
      disabled={disabled}
      title={title}
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      whileTap={disabled ? undefined : { scale: 0.98 }}
      transition={PRESS_TRANSITION}
      style={{
        display: "inline-flex", alignItems: "center", gap: 8, padding: "9px 16px", borderRadius: 10,
        border: "none", cursor: disabled ? "not-allowed" : "pointer", fontSize: 13, fontWeight: 600,
        color: "#04101F", background: disabled ? t.dim : `linear-gradient(135deg, ${t.accent}, ${t.accentBlue})`,
        opacity: disabled ? 0.5 : 1,
        filter: hovered && !disabled ? "brightness(1.08)" : "brightness(1)",
        boxShadow: hovered && !disabled ? `0 4px 18px ${t.accent}4d` : "0 0 0 transparent",
        ...style,
      }}
    >
      {icon && <Ic n={icon} s={14} />} {label}
    </motion.button>
  );
}

export function GhostButton({ label, icon, onClick, isDark, danger, disabled }: {
  label: string; icon?: string; onClick?: () => void; isDark: boolean; danger?: boolean; disabled?: boolean;
}) {
  const t = tokens(isDark);
  const color = danger ? t.error : t.body;
  const [hovered, setHovered] = useState(false);
  return (
    <motion.button
      onClick={onClick}
      disabled={disabled}
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      whileTap={disabled ? undefined : { scale: 0.98 }}
      transition={PRESS_TRANSITION}
      style={{
        display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 10,
        border: `1px solid ${danger ? t.error + "50" : (hovered && !disabled ? t.borderBright : t.border)}`,
        background: hovered && !disabled ? (danger ? `${t.error}14` : t.surfaceAlt) : "transparent",
        cursor: disabled ? "not-allowed" : "pointer",
        fontSize: 12.5, fontWeight: 600, color, opacity: disabled ? 0.5 : 1,
      }}
    >
      {icon && <Ic n={icon} s={13} />} {label}
    </motion.button>
  );
}

/** Labelled field — the Record Form kit label (11px, required star in cyan) above the control. */
export function Field({ label, isDark, children, hint, required }: { label: string; isDark: boolean; children: ReactNode; hint?: string; required?: boolean }) {
  const c = recordFormColors(isDark);
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 11, fontWeight: 500, color: c.label }}>
        {label}{required && <span style={{ color: c.required, marginLeft: 3 }}>*</span>}
      </span>
      {children}
      {hint && <span style={{ fontSize: 10.5, color: c.dim }}>{hint}</span>}
    </label>
  );
}

/** Record Form kit input look (text, number, select, textarea). `readOnly` dims it like a locked field. */
export function inputStyle(t: Tokens, opts?: { readOnly?: boolean }): CSSProperties {
  const base = recordInputStyle(t.dark);
  return opts?.readOnly ? { ...base, opacity: 0.7, cursor: "default" } : base;
}

export function PageShell({ header, footer, children }: { header?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col h-full overflow-hidden">
      {header}
      <div className="flex-1 min-h-0 overflow-y-auto" style={{ scrollbarWidth: "thin" }}>{children}</div>
      {footer}
    </div>
  );
}

/** Bottom action bar — the Record Form kit footer (tinted bar, Cancel/Back left, actions right). */
export function FooterBar({ isDark, children }: { isDark: boolean; children: ReactNode }) {
  const c = recordFormColors(isDark);
  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap",
      padding: "14px 24px", borderTop: c.barBorder, background: c.footerBg, flexShrink: 0,
    }}>
      {children}
    </div>
  );
}


export function EmptyState({ isDark, icon, title, hint }: { isDark: boolean; icon: string; title: string; hint?: string }) {
  const t = tokens(isDark);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: "36px 20px", textAlign: "center" }}>
      <span style={{ color: t.dim, opacity: 0.6 }}><Ic n={icon} s={28} /></span>
      <div style={{ fontSize: 13, fontWeight: 600, color: t.body }}>{title}</div>
      {hint && <div style={{ fontSize: 11.5, color: t.dim, maxWidth: 340 }}>{hint}</div>}
    </div>
  );
}

export function Spinner({ isDark, size = 16 }: { isDark: boolean; size?: number }) {
  const t = tokens(isDark);
  return (
    <span
      className="animate-spin"
      style={{ display: "inline-block", width: size, height: size, borderRadius: "50%", border: `2px solid ${t.border}`, borderTopColor: t.accent }}
    />
  );
}

export interface ErrorPanelData {
  title: string;
  message: string;
  possibleCause?: string | null;
  code?: string | null;
  status?: number | null;
  raw?: unknown;
}

export function ErrorPanel({ isDark, error, onRetry }: { isDark: boolean; error: ErrorPanelData; onRetry?: () => void }) {
  const t = tokens(isDark);
  return (
    <div style={{
      borderRadius: 12, border: `1px solid ${t.error}55`,
      background: isDark ? "rgba(255,64,102,0.08)" : "rgba(255,64,102,0.07)",
      padding: 14, display: "flex", flexDirection: "column", gap: 8, boxShadow: t.shadow,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, color: t.error, fontWeight: 700, fontSize: 13.5 }}>
        <Ic n="alert" s={16} /> {error.title}
      </div>
      <div style={{ fontSize: 12.5, color: t.body }}>{error.message}</div>
      {error.possibleCause && (
        <div style={{ fontSize: 12, color: t.dim }}><strong style={{ color: t.body }}>Suggested fix: </strong>{error.possibleCause}</div>
      )}
      {onRetry && (
        <div style={{ marginTop: 4 }}>
          <GhostButton label="Retry" icon="refresh" isDark={isDark} onClick={onRetry} />
        </div>
      )}
    </div>
  );
}

export function formatCurrency(n: number): string {
  return n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}
