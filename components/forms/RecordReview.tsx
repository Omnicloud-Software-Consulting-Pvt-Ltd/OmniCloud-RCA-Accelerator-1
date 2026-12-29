"use client";

/**
 * Record Review kit — the ONE "Preview → Create in Salesforce → Created" experience used app-wide.
 *
 * These are the Core CRM (Accounts, Contacts, …) Preview Record and Record Created screens lifted into shared pieces,
 * so every create flow (products, bundles, attributes, pricing procedures, usage, billing, tax, DRO, ramp, quotes,
 * orders, contracts, …) shows exactly the same two screens:
 *
 *   RecordPreviewScreen   "Back to Form · Preview Record · AI REVIEW" header → record card (icon, name, "n fields
 *                         populated", Ready) with a 2-column field grid → PRE-SAVE CHECKS card → optional extra
 *                         sections → footer: Cancel | Back to Edit · Create Record
 *   RecordSuccessScreen   animated circle tick → "RECORD CREATED SUCCESSFULLY" → "<Object> Created" → ID chip →
 *                         message → Create Another · Back to …  (+ optional details below)
 *
 * Purely presentational: callers keep their own state and their own (unchanged) Salesforce requests.
 */

import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { Ic, hexToRgb } from "@/components/data/dashboardShell";

export interface ReviewField { label: string; value: ReactNode; span?: 1 | 2 }
export interface ReviewCheck { ok: boolean; text: ReactNode; icon?: string }

/** Drops empty values so the record card only lists what will be sent. */
export function reviewFields(entries: Array<[string, unknown]>): ReviewField[] {
  return entries
    .filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0))
    .map(([label, v]) => ({ label, value: typeof v === "boolean" ? (v ? "Yes" : "No") : Array.isArray(v) ? v.join(", ") : String(v) }));
}

const ACCENT = "#00D4FF";

function headerBar(isDark: boolean) {
  return { borderBottom: isDark ? "1px solid rgba(0,212,255,0.08)" : "1px solid rgba(0,71,171,0.14)" };
}

/* ── Preview Record ─────────────────────────────────────────────────────────── */
export function RecordPreviewScreen({
  isDark, objectLabel, recordName, icon = "file-text", color = "#1E90FF", fields, checks, checksTitle = "PRE-SAVE CHECKS",
  children, saving, error, onBack, onCreate, onCancel, createLabel = "Create Record", savingLabel = "Creating…",
  backLabel = "Back to Edit", disabled = false, note,
}: {
  isDark: boolean;
  /** Singular object name, e.g. "Pricing Procedure", "Billing Policy". */
  objectLabel: string;
  recordName: string;
  icon?: string;
  color?: string;
  fields: ReviewField[];
  checks?: ReviewCheck[];
  checksTitle?: string;
  /** Extra review content (line items, child records, JSON preview, …) shown below the checks. */
  children?: ReactNode;
  saving: boolean;
  /** Shown above the footer when the create call failed — the user stays on the preview to retry or go back. */
  error?: ReactNode;
  onBack: () => void;
  onCreate: () => void;
  onCancel?: () => void;
  createLabel?: string;
  savingLabel?: string;
  backLabel?: string;
  disabled?: boolean;
  note?: ReactNode;
}) {
  const rgb = hexToRgb(color);
  const dim = isDark ? "rgba(100,130,170,0.6)" : "rgba(0,15,55,0.70)";
  const allChecks: ReviewCheck[] = checks ?? [{ ok: true, icon: "info", text: `Saves as a ${objectLabel} record in your connected Salesforce org.` }];
  return (
    <div className="flex flex-col h-full min-h-0" data-record-preview>
      {/* Header */}
      <div className="px-6 py-3.5 shrink-0 flex items-center gap-3" style={headerBar(isDark)}>
        <motion.button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-lg cursor-pointer"
          style={{ color: isDark ? "rgba(90,122,154,0.7)" : "rgba(0,31,91,0.70)", border: isDark ? "1px solid rgba(0,212,255,0.1)" : "1px solid rgba(0,71,171,0.18)", background: "transparent" }}
          whileHover={{ background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.09)" }}
          whileTap={{ scale: 0.97 }}
        >
          <Ic n="arrow-left" s={12} />
          Back to Form
        </motion.button>
        <div>
          <span className="text-[14px] font-bold" style={{ color: isDark ? "white" : "#001F5B", letterSpacing: "-0.02em" }}>Preview Record</span>
          <span className="text-[10px] ml-2 font-mono" style={{ color: "rgba(0,212,255,0.5)" }}>AI REVIEW</span>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5" style={{ scrollbarWidth: "thin" }}>
        <div className="max-w-3xl mx-auto flex flex-col gap-5">
          {/* Record card */}
          <motion.div
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
            className="rounded-xl p-5"
            style={{
              background: isDark ? `linear-gradient(135deg, rgba(${rgb},0.09) 0%, rgba(8,16,32,0.72) 100%)` : `linear-gradient(135deg, rgba(${rgb},0.07) 0%, rgba(230,242,255,0.88) 100%)`,
              border: `1px solid rgba(${rgb},0.22)`, backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)",
            }}
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: `rgba(${rgb},0.2)`, color, border: `1px solid rgba(${rgb},0.3)`, boxShadow: `0 0 16px rgba(${rgb},0.15)` }}>
                <Ic n={icon} s={20} />
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-bold truncate" style={{ color: isDark ? "white" : "#001F5B", letterSpacing: "-0.02em" }}>{recordName || `New ${objectLabel}`}</p>
                <p className="text-[11px]" style={{ color: dim }}>{objectLabel} · {fields.length} fields populated</p>
              </div>
              <div className="ml-auto flex items-center gap-1.5">
                <motion.span className="w-2 h-2 rounded-full" style={{ background: ACCENT }} animate={{ opacity: [1, 0.3, 1] }} transition={{ duration: 1.6, repeat: Infinity }} />
                <span className="text-[10px] font-medium" style={{ color: ACCENT }}>Ready</span>
              </div>
            </div>
            {fields.length > 0 && (
              <div className="grid grid-cols-2 gap-2.5">
                {fields.map((f, i) => (
                  <div key={`${f.label}-${i}`} className={`rounded-lg px-3 py-2 min-w-0${f.span === 2 ? " col-span-2" : ""}`} style={{ background: isDark ? "rgba(0,212,255,0.04)" : "rgba(0,71,171,0.08)", border: isDark ? "1px solid rgba(0,212,255,0.07)" : "1px solid rgba(0,71,171,0.12)" }}>
                    <p className="text-[10px] mb-0.5" style={{ color: isDark ? "rgba(90,120,160,0.6)" : "rgba(0,15,55,0.65)" }}>{f.label}</p>
                    <div className="text-[12px] font-medium break-words" style={{ color: isDark ? "rgba(200,225,245,0.85)" : "rgba(0,15,45,0.8)" }}>{f.value}</div>
                  </div>
                ))}
              </div>
            )}
          </motion.div>

          {/* Checks */}
          <motion.div
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}
            className="rounded-xl p-5"
            style={{ background: isDark ? "rgba(6,14,28,0.6)" : "rgba(225,238,255,0.90)", border: isDark ? "1px solid rgba(0,212,255,0.14)" : "1px solid rgba(0,212,255,0.18)", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}
          >
            <div className="flex items-center gap-2 mb-3">
              <span style={{ color: "#1E90FF" }}><Ic n="sparkles" s={14} /></span>
              <span className="text-[11px] font-semibold tracking-widest" style={{ color: "#1E90FF" }}>{checksTitle}</span>
            </div>
            <div className="flex flex-col gap-2.5">
              {allChecks.map((r, i) => (
                <motion.div key={i} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.15 + i * 0.05 }}
                  className="flex items-start gap-2.5 text-[12px] leading-relaxed" style={{ color: isDark ? "rgba(160,190,220,0.75)" : "rgba(0,15,55,0.84)" }}>
                  <span className="mt-0.5 shrink-0" style={{ color: r.ok ? "#00C875" : "#F59E0B" }}><Ic n={r.icon ?? (r.ok ? "check-circle" : "alert")} s={13} /></span>
                  <span>{r.text}</span>
                </motion.div>
              ))}
            </div>
          </motion.div>

          {children}
        </div>
      </div>

      {error && (
        <div role="alert" className="px-6 py-2.5 shrink-0 text-[12px]" style={{ color: "#FF6B6B", borderTop: "1px solid rgba(255,107,107,0.25)", background: isDark ? "rgba(255,107,107,0.06)" : "rgba(255,107,107,0.08)" }}>
          {error}
        </div>
      )}

      {/* Footer */}
      <div className="px-6 py-3.5 shrink-0 flex items-center justify-between gap-3" style={{ borderTop: isDark ? "1px solid rgba(0,212,255,0.08)" : "1px solid rgba(0,71,171,0.14)", background: isDark ? "rgba(1,9,24,0.55)" : "rgba(220,233,255,0.90)" }}>
        {onCancel ? (
          <motion.button type="button" onClick={onCancel} className="text-[12px] font-medium px-4 py-2 rounded-lg cursor-pointer"
            style={{ color: isDark ? "rgba(90,122,154,0.7)" : "rgba(0,31,91,0.70)", border: isDark ? "1px solid rgba(0,212,255,0.1)" : "1px solid rgba(0,71,171,0.18)", background: "transparent" }}
            whileHover={{ background: isDark ? "rgba(0,212,255,0.05)" : "rgba(0,71,171,0.09)" }} whileTap={{ scale: 0.97 }}>
            Cancel
          </motion.button>
        ) : <span />}
        <div className="flex items-center gap-2">
          {note && <span className="text-[11px] mr-2" style={{ color: dim }}>{note}</span>}
          <motion.button type="button" onClick={onBack} className="text-[12px] font-medium px-4 py-2 rounded-lg cursor-pointer"
            style={{ color: isDark ? "rgba(0,212,255,0.8)" : "#0047AB", border: isDark ? "1px solid rgba(0,212,255,0.2)" : "1px solid rgba(0,71,171,0.32)", background: "transparent" }}
            whileHover={{ background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.09)" }} whileTap={{ scale: 0.97 }}>
            {backLabel}
          </motion.button>
          <motion.button type="button" onClick={saving || disabled ? undefined : onCreate} disabled={saving || disabled} aria-busy={saving}
            className="text-[12px] font-semibold px-5 py-2 rounded-lg flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            style={{ background: "linear-gradient(135deg, #1E90FF 0%, #00D4FF 100%)", color: "rgba(0,10,20,0.92)", opacity: disabled ? 0.5 : 1 }}
            whileHover={saving || disabled ? {} : { scale: 1.025 }} whileTap={saving || disabled ? {} : { scale: 0.97 }}>
            {saving ? (
              <><motion.span animate={{ rotate: 360 }} transition={{ duration: 0.8, repeat: Infinity, ease: "linear" }}><Ic n="refresh" s={13} /></motion.span>{savingLabel}</>
            ) : (
              <><Ic n="check-circle" s={13} />{createLabel}</>
            )}
          </motion.button>
        </div>
      </div>
    </div>
  );
}

/* ── Record Created ─────────────────────────────────────────────────────────── */
export function RecordSuccessScreen({
  isDark, objectLabel, recordId, recordName, title, message, salesforceUrl, onCreateAnother, createAnotherLabel = "+ Create Another",
  onReturn, returnLabel = "Back", children, extraActions, eyebrow,
}: {
  isDark: boolean;
  objectLabel: string;
  recordId?: string | null;
  recordName?: string | null;
  /** Defaults to "<objectLabel> Created". */
  title?: string;
  /** Small label above the title. Defaults to RECORD CREATED SUCCESSFULLY, or COMPLETED SUCCESSFULLY when the title isn't a "…Created" title. */
  eyebrow?: string;
  message?: ReactNode;
  salesforceUrl?: string | null;
  onCreateAnother?: () => void;
  createAnotherLabel?: string;
  onReturn?: () => void;
  returnLabel?: string;
  /** Details shown below the buttons (child records created, verification tables, next steps, …). */
  children?: ReactNode;
  /** Extra buttons next to Create Another / Back (e.g. "Create Order", "Set Up Billing"). */
  extraActions?: ReactNode;
}) {
  return (
    <div className="flex flex-col h-full min-h-0 overflow-y-auto" data-record-success style={{ scrollbarWidth: "thin" }}>
      <div className="flex flex-col items-center justify-center flex-1 px-6 py-10 text-center">
        <motion.div initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 240, damping: 18 }} className="relative mb-8">
          <motion.div className="absolute inset-0 rounded-full" style={{ border: "1px solid rgba(0,212,255,0.3)" }} animate={{ scale: [1, 1.7, 1.7], opacity: [0.5, 0, 0] }} transition={{ duration: 2, repeat: Infinity }} />
          <motion.div className="absolute inset-0 rounded-full" style={{ border: "1px solid rgba(30,144,255,0.15)" }} animate={{ scale: [1, 2.2, 2.2], opacity: [0.3, 0, 0] }} transition={{ duration: 2, delay: 0.4, repeat: Infinity }} />
          <div className="w-24 h-24 rounded-full flex items-center justify-center relative z-10" style={{ background: "rgba(30,144,255,0.12)", border: "1.5px solid rgba(30,144,255,0.45)", color: "#1E90FF", boxShadow: "0 0 40px rgba(30,144,255,0.25)" }}>
            <Ic n="check-circle" s={44} />
          </div>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.22 }}>
          <div className="text-[10px] font-mono tracking-widest mb-2" style={{ color: "rgba(0,212,255,0.6)" }}>{eyebrow ?? (title && !/Created/i.test(title) ? "COMPLETED SUCCESSFULLY" : "RECORD CREATED SUCCESSFULLY")}</div>
          <h2 className="text-[26px] font-black mb-2" style={{ color: isDark ? "white" : "#001F5B", letterSpacing: "-0.03em" }}>{title ?? `${objectLabel} Created`}</h2>
          {recordName && <p className="text-[13px] font-semibold mb-2" style={{ color: isDark ? "rgba(200,225,245,0.85)" : "rgba(0,15,45,0.8)" }}>{recordName}</p>}
          {recordId && (
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl mb-3" style={{ background: isDark ? "rgba(0,212,255,0.08)" : "rgba(0,212,255,0.06)", border: "1px solid rgba(0,212,255,0.22)" }}>
              <span className="text-[10px] font-mono" style={{ color: "rgba(0,212,255,0.6)" }}>ID</span>
              <span className="text-[13px] font-mono font-semibold" style={{ color: ACCENT }}>{recordId}</span>
            </div>
          )}
          <div className="text-[12px]" style={{ color: isDark ? "rgba(100,130,170,0.6)" : "rgba(0,15,55,0.70)" }}>{message ?? "Record created in Salesforce."}</div>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.38 }} className="flex items-center justify-center flex-wrap gap-3 mt-9">
          {salesforceUrl && (
            <motion.a href={salesforceUrl} target="_blank" rel="noopener noreferrer" className="text-[12px] font-medium px-5 py-2.5 rounded-xl cursor-pointer inline-flex items-center gap-2"
              style={{ color: isDark ? "rgba(0,212,255,0.85)" : "#0047AB", border: isDark ? "1px solid rgba(0,212,255,0.22)" : "1px solid rgba(0,71,171,0.32)" }}
              whileHover={{ background: isDark ? "rgba(0,212,255,0.07)" : "rgba(0,71,171,0.10)" }} whileTap={{ scale: 0.97 }}>
              <Ic n="external-link" s={13} />View in Salesforce
            </motion.a>
          )}
          {onCreateAnother && (
            <motion.button type="button" onClick={onCreateAnother} className="text-[12px] font-medium px-5 py-2.5 rounded-xl cursor-pointer"
              style={{ color: isDark ? "rgba(0,212,255,0.85)" : "#0047AB", border: isDark ? "1px solid rgba(0,212,255,0.22)" : "1px solid rgba(0,71,171,0.32)", background: "transparent" }}
              whileHover={{ background: isDark ? "rgba(0,212,255,0.07)" : "rgba(0,71,171,0.10)" }} whileTap={{ scale: 0.97 }}>
              {createAnotherLabel}
            </motion.button>
          )}
          {extraActions}
          {onReturn && (
            <motion.button type="button" onClick={onReturn} className="text-[12px] font-semibold px-5 py-2.5 rounded-xl cursor-pointer flex items-center gap-2"
              style={{ background: "linear-gradient(135deg, #1E90FF 0%, #00D4FF 100%)", color: "rgba(0,10,20,0.92)" }} whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }}>
              <Ic n="arrow-left" s={13} />{returnLabel}
            </motion.button>
          )}
        </motion.div>
      </div>
      {children && <div className="w-full max-w-3xl mx-auto px-6 pb-8 text-left">{children}</div>}
    </div>
  );
}
