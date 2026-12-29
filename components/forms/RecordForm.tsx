"use client";

/**
 * Record Form kit — the ONE create/edit form layout used app-wide.
 *
 * It is the Core CRM create form (Accounts, Contacts, Leads, Opportunities, Cases) lifted into shared pieces so every other
 * create/edit screen (Products, Quotes, Orders, Contracts, …) looks and behaves the same:
 *
 *   RecordFormHeader   Cancel · icon · "Create X" · "n sections · n required fields" · required-field progress pill
 *   RecordFormBody     scrolling, centred single column (max-w-3xl)
 *     RecordAiPrompt   "AI Prompt" card — describe the record, Generate fills the fields below (or fill them manually)
 *     RecordSection    card with a tinted header strip and a 2-column field grid
 *       RecordField    label (+ required star + field help) above the control; span={2} for full width
 *     JsonPreviewSection  "JSON Preview" card at the very bottom — HIDDEN by default, one click to view / copy
 *   RecordFormFooter   Cancel on the left, Save Draft / primary action on the right
 *
 * Purely presentational: no Salesforce calls, no state beyond open/closed and focus.
 */

import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Ic, highlightJson, tokens } from "@/components/data/quotes/shared";
import FieldHelp from "@/components/help/FieldHelp";
import PromptGuide from "@/components/ai/PromptGuide";
import type { PromptGuideConfig } from "@/lib/ai/promptGuideConfig";

/* ── Colours (identical to the Core CRM form) ─────────────────────────────── */
export function recordFormColors(isDark: boolean) {
  return {
    cardBg: isDark ? "rgba(6,14,28,0.6)" : "rgba(226,239,255,0.92)",
    cardBorder: isDark ? "1px solid rgba(0,212,255,0.08)" : "1px solid rgba(0,71,171,0.14)",
    stripBg: isDark ? "rgba(0,212,255,0.025)" : "rgba(0,71,171,0.10)",
    stripBorder: isDark ? "1px solid rgba(0,212,255,0.06)" : "1px solid rgba(0,71,171,0.10)",
    sectionIcon: isDark ? "rgba(0,212,255,0.55)" : "rgba(0,71,171,0.70)",
    sectionLabel: isDark ? "rgba(160,190,220,0.8)" : "rgba(0,15,55,0.88)",
    label: isDark ? "rgba(130,160,200,0.7)" : "rgba(0,15,55,0.78)",
    dim: isDark ? "rgba(120,150,190,0.6)" : "rgba(0,15,55,0.55)",
    text: isDark ? "rgba(200,225,245,0.9)" : "rgba(0,15,45,0.85)",
    heading: isDark ? "white" : "#001F5B",
    barBorder: isDark ? "1px solid rgba(0,212,255,0.08)" : "1px solid rgba(0,71,171,0.14)",
    footerBg: isDark ? "rgba(1,9,24,0.55)" : "rgba(220,233,255,0.90)",
    ghostText: isDark ? "rgba(90,122,154,0.7)" : "rgba(0,31,91,0.70)",
    ghostBorder: isDark ? "1px solid rgba(0,212,255,0.1)" : "1px solid rgba(0,71,171,0.18)",
    ghostHover: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.09)",
    required: "#00D4FF",
    error: "#E84444",
  };
}

/** The CRM form's input look (text, number, date, select, textarea). */
export function recordInputStyle(isDark: boolean, focused = false): CSSProperties {
  return {
    width: "100%",
    padding: "8px 12px",
    borderRadius: 8,
    background: isDark
      ? focused ? "rgba(0,212,255,0.06)" : "rgba(0,212,255,0.03)"
      : focused ? "rgba(246,250,255,0.98)" : "rgba(226,239,255,0.92)",
    border: focused
      ? "1px solid rgba(0,212,255,0.35)"
      : isDark ? "1px solid rgba(0,212,255,0.13)" : "1px solid rgba(0,71,171,0.22)",
    boxShadow: focused ? "0 0 0 3px rgba(0,212,255,0.07)" : "none",
    color: isDark ? "rgba(200,225,245,0.9)" : "rgba(0,15,45,0.85)",
    fontSize: 13,
    outline: "none",
    fontFamily: "inherit",
    transition: "border 0.18s, box-shadow 0.18s, background 0.18s",
  };
}

/* ── Buttons ──────────────────────────────────────────────────────────────── */
export function RecordGhostButton({ isDark, label, icon, onClick, disabled, small }: {
  isDark: boolean; label: string; icon?: string; onClick?: () => void; disabled?: boolean; small?: boolean;
}) {
  const c = recordFormColors(isDark);
  return (
    <motion.button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={`flex items-center gap-1.5 font-medium rounded-lg ${small ? "text-[11px] px-2.5 py-1.5" : "text-[12px] px-4 py-2"}`}
      style={{ color: c.ghostText, border: c.ghostBorder, background: "transparent", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.5 : 1 }}
      whileHover={disabled ? {} : { background: c.ghostHover }}
      whileTap={disabled ? {} : { scale: 0.97 }}
    >
      {icon && <Ic n={icon} s={12} />}
      {label}
    </motion.button>
  );
}

/** Outlined accent button (the CRM form's "Save Draft"). */
export function RecordOutlineButton({ isDark, label, icon, onClick, disabled }: {
  isDark: boolean; label: string; icon?: string; onClick?: () => void; disabled?: boolean;
}) {
  return (
    <motion.button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className="text-[12px] font-medium px-4 py-2 rounded-lg flex items-center gap-1.5"
      style={{
        color: isDark ? "rgba(0,212,255,0.75)" : "#0047AB",
        border: isDark ? "1px solid rgba(0,212,255,0.2)" : "1px solid rgba(0,71,171,0.32)",
        background: "transparent", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.5 : 1,
      }}
      whileHover={disabled ? {} : { background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.09)" }}
      whileTap={disabled ? {} : { scale: 0.97 }}
    >
      {icon && <Ic n={icon} s={13} />}
      {label}
    </motion.button>
  );
}

/** Gradient primary button (the CRM form's "Preview Record" / "Create Record"). Shows a spinner while `busy`. */
export function RecordPrimaryButton({ isDark, label, icon, onClick, disabled, busy, busyLabel }: {
  isDark: boolean; label: string; icon?: string; onClick?: () => void; disabled?: boolean; busy?: boolean; busyLabel?: string;
}) {
  const enabled = !disabled && !busy;
  return (
    <motion.button
      type="button"
      onClick={enabled ? onClick : undefined}
      disabled={!enabled}
      className="text-[12px] font-semibold px-5 py-2 rounded-lg flex items-center gap-2"
      style={{
        background: enabled || busy
          ? "linear-gradient(135deg, #1E90FF 0%, #00D4FF 100%)"
          : isDark ? "rgba(0,212,255,0.07)" : "rgba(0,71,171,0.12)",
        color: enabled || busy ? "rgba(0,10,20,0.92)" : isDark ? "rgba(0,212,255,0.28)" : "rgba(0,71,171,0.48)",
        cursor: enabled ? "pointer" : busy ? "progress" : "not-allowed",
        opacity: busy ? 0.8 : 1,
        transition: "background 0.22s, color 0.22s",
      }}
      whileHover={enabled ? { scale: 1.025 } : {}}
      whileTap={enabled ? { scale: 0.97 } : {}}
    >
      {busy
        ? <motion.span animate={{ rotate: 360 }} transition={{ duration: 0.8, repeat: Infinity, ease: "linear" }} className="flex"><Ic n="refresh" s={13} /></motion.span>
        : icon && <Ic n={icon} s={13} />}
      {busy ? busyLabel ?? label : label}
    </motion.button>
  );
}

/* ── Header ───────────────────────────────────────────────────────────────── */
export interface RecordFormStep { id: string; label: string }

export function RecordFormHeader({ isDark, icon, color = "#1E90FF", title, subtitle, onCancel, cancelLabel = "Cancel", progress, steps, activeStep, badges }: {
  isDark: boolean;
  icon: string | ReactNode;
  /** Accent colour of the record icon tile. */
  color?: string;
  title: string;
  subtitle?: ReactNode;
  onCancel?: () => void;
  cancelLabel?: string;
  /** Required fields filled / total — the CRM progress pill. */
  progress?: { filled: number; total: number } | null;
  /** Multi-step flows (Quote, Order): compact step chips shown next to the title. */
  steps?: RecordFormStep[];
  activeStep?: string;
  /** Small chips after the title (e.g. EDITING, product code). */
  badges?: ReactNode;
}) {
  const c = recordFormColors(isDark);
  const rgb = hexToRgb(color);
  const pct = progress && progress.total ? Math.min(100, (progress.filled / progress.total) * 100) : 100;
  const allFilled = !progress || progress.filled >= progress.total;
  const stepIdx = steps && activeStep ? steps.findIndex(s => s.id === activeStep) : -1;
  return (
    <div className="px-6 py-3.5 shrink-0 flex items-center justify-between gap-4 flex-wrap" style={{ borderBottom: c.barBorder }}>
      <div className="flex items-center gap-3 min-w-0">
        {onCancel && (
          <>
            <RecordGhostButton isDark={isDark} small icon="arrow-left" label={cancelLabel} onClick={onCancel} />
            <div className="h-4 w-px" style={{ background: isDark ? "rgba(0,212,255,0.12)" : "rgba(0,71,171,0.18)" }} />
          </>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="w-5 h-5 rounded-md flex items-center justify-center shrink-0" style={{ background: `rgba(${rgb},0.2)`, color }}>
              {typeof icon === "string" ? <Ic n={icon} s={12} /> : icon}
            </div>
            <span className="text-[14px] font-bold truncate" style={{ color: c.heading, letterSpacing: "-0.02em" }}>{title}</span>
            {badges}
          </div>
          {subtitle && <p className="text-[10px] ml-7 mt-0.5" style={{ color: isDark ? "rgba(100,130,170,0.55)" : "rgba(0,15,55,0.67)" }}>{subtitle}</p>}
        </div>
      </div>

      <div className="flex items-center gap-4 shrink-0">
        {steps && steps.length > 0 && (
          <div className="hidden md:flex items-center gap-1.5">
            {steps.map((s, i) => {
              const done = i < stepIdx, active = i === stepIdx;
              const col = active || done ? (isDark ? "#00D4FF" : "#0047AB") : c.dim;
              return (
                <div key={s.id} className="flex items-center gap-1.5">
                  {i > 0 && <span className="w-3 h-px" style={{ background: isDark ? "rgba(0,212,255,0.18)" : "rgba(0,71,171,0.22)" }} />}
                  <span className="flex items-center gap-1 text-[10.5px] font-semibold px-2 py-1 rounded-md"
                    style={{ color: col, background: active ? (isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.10)") : "transparent", border: active ? (isDark ? "1px solid rgba(0,212,255,0.22)" : "1px solid rgba(0,71,171,0.25)") : "1px solid transparent" }}>
                    {done ? <Ic n="check" s={11} /> : <span className="font-mono">{i + 1}</span>}
                    {s.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {progress && progress.total > 0 && (
          <div className="hidden sm:flex items-center gap-2.5">
            <div className="h-1.5 w-32 rounded-full overflow-hidden" style={{ background: isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.14)" }}>
              <motion.div
                className="h-full rounded-full"
                style={{ background: allFilled ? "linear-gradient(90deg, #1E90FF, #00D4FF)" : "linear-gradient(90deg, #1E90FF, #3AABFF)" }}
                animate={{ width: `${pct}%` }}
                transition={{ duration: 0.35 }}
              />
            </div>
            <span className="text-[10px] font-mono" style={{ color: isDark ? "rgba(0,212,255,0.5)" : "rgba(0,71,171,0.66)" }}>
              {progress.filled}/{progress.total}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Body (scrolling, centred column) ─────────────────────────────────────── */
export function RecordFormBody({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-6" style={{ scrollbarWidth: "thin" }}>
      <div className="max-w-3xl mx-auto flex flex-col gap-6">{children}</div>
    </div>
  );
}

/** Full-height column: header, scrolling body, footer — the CRM form frame. */
export function RecordFormShell({ header, footer, children, style }: { header?: ReactNode; footer?: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <div className="flex flex-col h-full overflow-hidden" style={style}>
      {header}
      {children}
      {footer}
    </div>
  );
}

/* ── Section card ─────────────────────────────────────────────────────────── */
export function RecordSection({ isDark, icon, label, children, index = 0, right, columns = 2, description, collapsible }: {
  isDark: boolean; icon: string | ReactNode; label: string; children: ReactNode;
  /** Position in the form — staggers the entrance animation like the CRM form. */
  index?: number;
  right?: ReactNode;
  /** 2 = the CRM two-column grid (default); 1 = a single full-width column; 0 = no grid (free layout). */
  columns?: 0 | 1 | 2;
  description?: ReactNode;
  /** Optional: the header opens/closes the section (the caller owns the open state). Absent = always open. */
  collapsible?: { open: boolean; onToggle: () => void };
}) {
  const c = recordFormColors(isDark);
  const open = !collapsible || collapsible.open;
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.055, duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
      className="rounded-xl"
      style={{ background: c.cardBg, border: c.cardBorder, backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}
    >
      <div className={`flex items-center gap-2 px-5 py-3 ${open ? "rounded-t-xl" : "rounded-xl"}`} style={{ borderBottom: open ? c.stripBorder : "none", background: c.stripBg }}>
        {collapsible ? (
          <button type="button" aria-expanded={open} onClick={collapsible.onToggle} className="flex items-center gap-2 flex-1 text-left" style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}>
            <span style={{ color: c.dim }}><Ic n={open ? "chevron-down" : "chevron-right"} s={14} /></span>
            <span style={{ color: c.sectionIcon }}>{typeof icon === "string" ? <Ic n={icon} s={14} /> : icon}</span>
            <span className="text-[12px] font-semibold" style={{ color: c.sectionLabel }}>{label}</span>
          </button>
        ) : (
          <>
            <span style={{ color: c.sectionIcon }}>{typeof icon === "string" ? <Ic n={icon} s={14} /> : icon}</span>
            <span className="text-[12px] font-semibold" style={{ color: c.sectionLabel }}>{label}</span>
          </>
        )}
        {right && <span className="ml-auto flex items-center gap-2">{right}</span>}
      </div>
      {open && <div className="p-5">
        {description && <p className="text-[11px] leading-relaxed mb-4" style={{ color: c.dim }}>{description}</p>}
        {columns === 0 ? children : <div className={`grid ${columns === 2 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"} gap-4`}>{children}</div>}
      </div>}
    </motion.div>
  );
}

/* ── Field ────────────────────────────────────────────────────────────────── */
export function RecordFieldLabel({ isDark, label, required, apiName, help = true, extra }: {
  isDark: boolean; label: string; required?: boolean; apiName?: string; help?: boolean; extra?: ReactNode;
}) {
  const c = recordFormColors(isDark);
  return (
    <div className="flex items-center gap-1 mb-1.5">
      <span className="block text-[11px] font-medium" style={{ color: c.label }}>
        {label}
        {required && <span style={{ color: c.required, marginLeft: 3 }}>*</span>}
      </span>
      {help && <FieldHelp isDark={isDark} label={label} apiName={apiName} />}
      {extra}
    </div>
  );
}

/** A labelled form field in a RecordSection grid. `span={2}` takes the full row. */
export function RecordField({ isDark, label, required, hint, error, apiName, span = 1, help = true, children, labelExtra }: {
  isDark: boolean; label: string; required?: boolean; hint?: ReactNode; error?: ReactNode; apiName?: string;
  span?: 1 | 2; help?: boolean; children: ReactNode; labelExtra?: ReactNode;
}) {
  const c = recordFormColors(isDark);
  return (
    <div className={span === 2 ? "sm:col-span-2" : ""}>
      <RecordFieldLabel isDark={isDark} label={label} required={required} apiName={apiName} help={help} extra={labelExtra} />
      {children}
      {error && <div className="mt-1 text-[10.5px]" style={{ color: c.error }}>{error}</div>}
      {hint && !error && <div className="mt-1 text-[10.5px]" style={{ color: c.dim }}>{hint}</div>}
    </div>
  );
}

/* ── Controls with the CRM focus treatment ────────────────────────────────── */
type InputProps = { isDark: boolean; value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean; mono?: boolean; style?: CSSProperties };

export function RecordInput({ isDark, value, onChange, placeholder, disabled, mono, style, type = "text", min, onKeyDown }: InputProps & {
  type?: "text" | "number" | "date" | "email" | "tel" | "url"; min?: number; onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <input
      type={type} min={min} value={value} placeholder={placeholder} disabled={disabled}
      onChange={e => onChange(e.target.value)} onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ ...recordInputStyle(isDark, focused), ...(mono ? { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" } : {}), ...(disabled ? { opacity: 0.55, cursor: "not-allowed" } : {}), ...style }}
    />
  );
}

export function RecordSelect({ isDark, value, onChange, options, placeholder, disabled, style }: Omit<InputProps, "mono"> & {
  options: ReadonlyArray<string | { value: string; label: string }>;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <select
      value={value} disabled={disabled}
      onChange={e => onChange(e.target.value)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ ...recordInputStyle(isDark, focused), cursor: disabled ? "not-allowed" : "pointer", ...(disabled ? { opacity: 0.55 } : {}), ...style }}
    >
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(o => {
        const v = typeof o === "string" ? o : o.value;
        const l = typeof o === "string" ? o : o.label;
        if (placeholder !== undefined && v === "") return null;
        return <option key={v || "__empty"} value={v}>{l || "—"}</option>;
      })}
    </select>
  );
}

export function RecordTextarea({ isDark, value, onChange, placeholder, disabled, rows = 3, style }: Omit<InputProps, "mono"> & { rows?: number }) {
  const [focused, setFocused] = useState(false);
  return (
    <textarea
      value={value} rows={rows} placeholder={placeholder} disabled={disabled}
      onChange={e => onChange(e.target.value)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ ...recordInputStyle(isDark, focused), resize: "vertical", ...style }}
    />
  );
}

/** Segmented choice (Yes / No …) styled like the CRM inputs. */
export function RecordToggle<T extends string | boolean | null>({ isDark, value, options, onChange }: {
  isDark: boolean; value: T; options: ReadonlyArray<{ label: string; value: T }>; onChange: (v: T) => void;
}) {
  return (
    <div className="flex gap-2">
      {options.map(o => {
        const on = o.value === value;
        return (
          <motion.button key={o.label} type="button" onClick={() => onChange(o.value)}
            className="flex-1 py-2 rounded-lg text-[11.5px] font-medium cursor-pointer"
            style={{
              background: on ? (isDark ? "rgba(0,212,255,0.10)" : "rgba(0,71,171,0.14)") : (isDark ? "rgba(0,212,255,0.03)" : "rgba(226,239,255,0.92)"),
              border: on ? "1px solid rgba(0,212,255,0.35)" : isDark ? "1px solid rgba(0,212,255,0.13)" : "1px solid rgba(0,71,171,0.22)",
              color: on ? (isDark ? "#00D4FF" : "#0047AB") : (isDark ? "rgba(140,170,210,0.7)" : "rgba(0,15,55,0.6)"),
            }}
            whileTap={{ scale: 0.97 }}>{o.label}</motion.button>
        );
      })}
    </div>
  );
}

/* ── AI Prompt card ───────────────────────────────────────────────────────── */
export function RecordAiPrompt({ isDark, subject, prompt, onPromptChange, onGenerate, generating, placeholder, guide, generateLabel = "Generate", status, children, rows = 3, title = "AI Prompt", intro }: {
  isDark: boolean;
  /** "product", "quote", … — used in "Describe the {subject} and click Generate". */
  subject: string;
  prompt: string;
  onPromptChange: (v: string) => void;
  onGenerate: () => void;
  generating: boolean;
  placeholder?: string;
  guide?: PromptGuideConfig;
  generateLabel?: string;
  /** Shown next to the Generate button (e.g. "Fields filled from your prompt"). */
  status?: ReactNode;
  /** Extra content under the guide (errors, notes, related records…). */
  children?: ReactNode;
  rows?: number;
  /** Heading of the prompt card (default "AI Prompt"). */
  title?: string;
  /** Replaces the default one-line intro next to the heading. */
  intro?: ReactNode;
}) {
  const c = recordFormColors(isDark);
  const ready = !!prompt.trim() && !generating;
  return (
    <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl"
      style={{ background: c.cardBg, border: isDark ? "1px solid rgba(0,212,255,0.18)" : "1px solid rgba(0,71,171,0.22)" }}>
      <div className="flex items-center gap-2 px-5 py-3 rounded-t-xl flex-wrap" style={{ borderBottom: c.stripBorder, background: c.stripBg }}>
        <span style={{ color: "#1E90FF" }}><Ic n="sparkles" s={14} /></span>
        <span className="text-[12px] font-semibold" style={{ color: c.sectionLabel }}>{title}</span>
        <span className="text-[10.5px]" style={{ color: c.dim }}>{intro ?? <>Describe the {subject} and click Generate — or fill the fields below manually.</>}</span>
      </div>
      <div className="p-5 flex flex-col gap-3">
        <textarea
          value={prompt}
          onChange={e => onPromptChange(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) onGenerate(); }}
          rows={rows}
          placeholder={placeholder ?? guide?.example?.prompt}
          disabled={generating}
          style={{
            width: "100%", padding: "8px 12px", borderRadius: 8, fontSize: 13, outline: "none", fontFamily: "inherit", resize: "vertical",
            background: isDark ? "rgba(0,212,255,0.03)" : "rgba(246,250,255,0.98)", border: isDark ? "1px solid rgba(0,212,255,0.13)" : "1px solid rgba(0,71,171,0.22)",
            color: c.text,
          }}
        />
        <div className="flex items-center gap-3 flex-wrap">
          <motion.button
            type="button"
            onClick={ready ? onGenerate : undefined}
            className="text-[12px] font-semibold px-4 py-2 rounded-lg flex items-center gap-2"
            style={{
              background: prompt.trim() ? "linear-gradient(135deg, #1E90FF 0%, #00D4FF 100%)" : isDark ? "rgba(0,212,255,0.07)" : "rgba(0,71,171,0.12)",
              color: prompt.trim() ? "rgba(0,10,20,0.92)" : isDark ? "rgba(0,212,255,0.28)" : "rgba(0,71,171,0.48)",
              cursor: ready ? "pointer" : "not-allowed", opacity: generating ? 0.75 : 1,
            }}
            whileHover={ready ? { scale: 1.025 } : {}}
            whileTap={ready ? { scale: 0.97 } : {}}
          >
            {generating
              ? <motion.span animate={{ rotate: 360 }} transition={{ duration: 0.8, repeat: Infinity, ease: "linear" }} className="flex"><Ic n="refresh" s={13} /></motion.span>
              : <Ic n="sparkles" s={13} />}
            {generating ? "Generating…" : generateLabel}
          </motion.button>
          {status ?? <span className="text-[10.5px]" style={{ color: c.dim }}>Ctrl/⌘ + Enter · nothing is saved until you create the record</span>}
        </div>
        {guide && <PromptGuide isDark={isDark} config={guide} onUseExample={onPromptChange} />}
        {children}
      </div>
    </motion.div>
  );
}

/* ── Footer ───────────────────────────────────────────────────────────────── */
export function RecordFormFooter({ isDark, onCancel, cancelLabel = "Cancel", left, children, note }: {
  isDark: boolean; onCancel?: () => void; cancelLabel?: string;
  /** Extra left-side buttons (e.g. Back). */
  left?: ReactNode;
  /** Right-side actions (Save Draft, primary…). */
  children?: ReactNode;
  /** Small text before the right-side actions (e.g. "Draft saved 10:42"). */
  note?: ReactNode;
}) {
  const c = recordFormColors(isDark);
  return (
    <div className="px-6 py-3.5 shrink-0 flex items-center justify-between gap-3 flex-wrap" style={{ borderTop: c.barBorder, background: c.footerBg }}>
      <div className="flex items-center gap-2">
        {onCancel && <RecordGhostButton isDark={isDark} label={cancelLabel} onClick={onCancel} />}
        {left}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        {note && <span className="text-[10.5px]" style={{ color: c.dim }}>{note}</span>}
        {children}
      </div>
    </div>
  );
}

/* ── Notices ──────────────────────────────────────────────────────────────── */
export function RecordNotice({ isDark, tone = "info", children, action }: { isDark: boolean; tone?: "info" | "error" | "success" | "warn"; children: ReactNode; action?: ReactNode }) {
  const col = tone === "error" ? "#E84444" : tone === "success" ? "#00C875" : tone === "warn" ? "#F59E0B" : isDark ? "#00D4FF" : "#0047AB";
  const icon = tone === "error" ? "alert" : tone === "success" ? "check-circle" : tone === "warn" ? "alert" : "info";
  return (
    <div className="rounded-xl px-4 py-3 flex items-start gap-2.5 text-[12px]" style={{ background: `${col}12`, border: `1px solid ${col}40`, color: tone === "info" ? recordFormColors(isDark).text : col }}>
      <span className="mt-0.5 shrink-0" style={{ color: col }}><Ic n={icon} s={13} /></span>
      <div className="flex-1 min-w-0">{children}</div>
      {action && <div className="shrink-0 flex items-center gap-2">{action}</div>}
    </div>
  );
}

/* ── JSON Preview (bottom of every form, hidden by default) ───────────────── */
export function JsonPreviewSection({ isDark, data, title = "JSON Preview", description, defaultOpen = false }: {
  isDark: boolean;
  data: unknown;
  title?: string;
  description?: ReactNode;
  defaultOpen?: boolean;
}) {
  const c = recordFormColors(isDark);
  const t = tokens(isDark);
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const regionId = useId();
  const json = JSON.stringify(data ?? {}, null, 2);
  const copy = () => {
    try { void navigator.clipboard.writeText(json); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ }
  };
  return (
    <div className="rounded-xl" style={{ background: c.cardBg, border: c.cardBorder }}>
      <div className={`flex items-center gap-2 px-5 py-3 ${open ? "rounded-t-xl" : "rounded-xl"}`} style={{ background: c.stripBg, borderBottom: open ? c.stripBorder : "none" }}>
        <button type="button" aria-expanded={open} aria-controls={regionId} onClick={() => setOpen(v => !v)}
          className="flex items-center gap-2 flex-1 text-left cursor-pointer" style={{ background: "transparent", border: "none" }}>
          <span style={{ color: c.sectionIcon }}><Ic n="terminal" s={14} /></span>
          <span className="text-[12px] font-semibold" style={{ color: c.sectionLabel }}>{title}</span>
          <span className="text-[10.5px]" style={{ color: c.dim }}>{open ? "Hide" : "Show"} the request this form sends</span>
          <span className="ml-auto" style={{ color: c.dim }}><Ic n={open ? "chevron-down" : "chevron-right"} s={14} /></span>
        </button>
        <button type="button" onClick={copy} className="flex items-center gap-1 text-[10.5px] font-semibold px-2 py-1 rounded-md cursor-pointer"
          style={{ color: copied ? "#00C875" : isDark ? "rgba(0,212,255,0.75)" : "#0047AB", border: isDark ? "1px solid rgba(0,212,255,0.2)" : "1px solid rgba(0,71,171,0.28)", background: "transparent" }}>
          <Ic n={copied ? "check" : "copy"} s={11} />{copied ? "Copied" : "Copy"}
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div id={regionId} role="region" aria-label={title}
            initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }} style={{ overflow: "hidden" }}>
            <div className="p-5">
              {description && <p className="text-[11px] mb-3 leading-relaxed" style={{ color: c.dim }}>{description}</p>}
              <pre className="rounded-lg" style={{
                margin: 0, padding: 12, fontSize: 11.5, lineHeight: 1.6, overflow: "auto", maxHeight: 420,
                background: isDark ? "rgba(0,4,12,0.6)" : "rgba(246,250,255,0.98)", border: isDark ? "1px solid rgba(0,212,255,0.10)" : "1px solid rgba(0,71,171,0.16)",
                color: t.body, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
              }}>
                {highlightJson(json, t)}
              </pre>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── helpers ──────────────────────────────────────────────────────────────── */
export function hexToRgb(hex: string): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map(x => x + x).join("") : h;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return "30,144,255";
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}
