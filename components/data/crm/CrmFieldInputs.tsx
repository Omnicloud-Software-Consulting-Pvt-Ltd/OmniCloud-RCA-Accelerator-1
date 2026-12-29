"use client";

/**
 * Core CRM form inputs shared by the Create form (app/data/page.tsx) and the Edit form (CrmRecordEditor): a plain field
 * (text / number / date / select / textarea) and a lookup field that searches Salesforce and stores the picked record Id.
 */
import { useEffect, useState, type CSSProperties } from "react";
import FieldHelp from "@/components/help/FieldHelp";
import { Ic } from "@/components/data/dashboardShell";
import type { CrmLookupResult } from "@/lib/crm/objects";

export type FieldType = "text" | "email" | "phone" | "url" | "number" | "currency" | "date" | "select" | "textarea";
export interface FieldDef { id: string; label: string; type: FieldType; required?: boolean; placeholder?: string; options?: string[]; span?: 1 | 2;
  /** Core CRM: the Salesforce field written, the object a lookup searches, and why the org can't take this field (if it can't). */
  sf?: string; lookup?: string; unavailable?: string }

// ─────────────────────────────────────────────────────────────────────────────
// FIELD INPUT
// ─────────────────────────────────────────────────────────────────────────────
export function FieldInput({ field, value, onChange, isDark }: {
  field: FieldDef; value: string; onChange: (v: string) => void; isDark: boolean;
}) {
  const [focused, setFocused] = useState(false);

  const baseStyle: CSSProperties = {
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

  const handlers = {
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    // A field the connected org doesn't have (or the user can't write) is shown but can't be filled.
    disabled: !!field.unavailable,
    title: field.unavailable,
  };
  if (field.unavailable) { baseStyle.opacity = 0.5; baseStyle.cursor = "not-allowed"; }

  return (
    <div className={field.span === 2 ? "sm:col-span-2" : ""}>
      <FieldLabel field={field} isDark={isDark} />

      {field.type === "textarea" ? (
        <textarea
          value={value}
          onChange={e => onChange(e.target.value)}
          {...handlers}
          rows={3}
          placeholder={field.placeholder}
          style={{ ...baseStyle, resize: "vertical" }}
        />
      ) : field.type === "select" ? (
        <select
          value={value}
          onChange={e => onChange(e.target.value)}
          {...handlers}
          style={{ ...baseStyle, cursor: field.unavailable ? "not-allowed" : "pointer", appearance: "none" }}
        >
          <option value="">Select {field.label}…</option>
          {field.options?.map(opt => <option key={opt} value={opt}>{opt}</option>)}
        </select>
      ) : (
        <input
          type={field.type === "currency" ? "text" : field.type === "phone" ? "tel" : field.type === "url" ? "url" : field.type === "email" ? "email" : field.type === "number" ? "number" : "text"}
          value={value}
          onChange={e => onChange(e.target.value)}
          {...handlers}
          placeholder={field.type === "currency" && !field.placeholder ? "$0.00" : field.placeholder}
          style={baseStyle}
        />
      )}
    </div>
  );
}

export function FieldLabel({ field, isDark }: { field: FieldDef; isDark: boolean }) {
  return (
    <div className="flex items-center gap-1 mb-1.5">
      <label className="block text-[11px] font-medium" style={{ color: isDark ? "rgba(130,160,200,0.7)" : "rgba(0,15,55,0.78)" }}>
        {field.label}
        {field.required && <span style={{ color: "#00D4FF", marginLeft: 3 }}>*</span>}
      </label>
      <FieldHelp isDark={isDark} label={field.label} apiName={field.sf ?? field.id} />
      {field.unavailable && (
        <span className="text-[9.5px]" style={{ color: isDark ? "rgba(255,180,90,0.75)" : "rgba(160,90,0,0.85)" }} title={field.unavailable}>not in this org</span>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// LOOKUP INPUT (Core CRM reference fields: type-ahead search in Salesforce; the picked record's Id is what gets saved)
// ─────────────────────────────────────────────────────────────────────────────
export function LookupInput({ field, value, pickedId, onType, onPick, isDark, accountId }: {
  field: FieldDef; value: string; pickedId: string; isDark: boolean; accountId?: string | null;
  onType: (v: string) => void; onPick: (r: CrmLookupResult | null) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<CrmLookupResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    if (!focused || pickedId || field.unavailable) return;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true); setError(null);
      try {
        const qs = new URLSearchParams({ object: field.lookup ?? "", q: value });
        if (accountId) qs.set("accountId", accountId);
        const res = await fetch("/api/crm/lookup?" + qs.toString(), { signal: ctl.signal });
        const data = await res.json();
        if (!res.ok) { setError(data.error ?? "Search failed"); setResults([]); }
        else { setResults(data.results ?? []); setActive(-1); }
      } catch (e) { if ((e as Error).name !== "AbortError") setError("Search failed"); }
      finally { if (!ctl.signal.aborted) setLoading(false); }
    }, 250);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [value, focused, pickedId, field.lookup, field.unavailable, accountId]);

  const style: CSSProperties = {
    width: "100%", padding: "8px 12px", paddingRight: 30, borderRadius: 8, fontSize: 13, outline: "none", fontFamily: "inherit",
    background: isDark ? (focused ? "rgba(0,212,255,0.06)" : "rgba(0,212,255,0.03)") : (focused ? "rgba(246,250,255,0.98)" : "rgba(226,239,255,0.92)"),
    border: focused ? "1px solid rgba(0,212,255,0.35)" : isDark ? "1px solid rgba(0,212,255,0.13)" : "1px solid rgba(0,71,171,0.22)",
    boxShadow: focused ? "0 0 0 3px rgba(0,212,255,0.07)" : "none",
    color: isDark ? "rgba(200,225,245,0.9)" : "rgba(0,15,45,0.85)",
    transition: "border 0.18s, box-shadow 0.18s, background 0.18s",
    ...(field.unavailable ? { opacity: 0.5, cursor: "not-allowed" } : {}),
  };
  const open = focused && !pickedId && (loading || !!error || results.length > 0 || value.trim().length > 0);
  const muted = isDark ? "rgba(140,170,210,0.7)" : "rgba(0,15,55,0.6)";
  const plural = field.lookup === "Pricebook2" ? "price books" : (field.lookup ?? "record").toLowerCase() + "s";

  return (
    <div className={field.span === 2 ? "sm:col-span-2" : ""}>
      <FieldLabel field={field} isDark={isDark} />
      <div className="relative">
        <input
          value={value}
          disabled={!!field.unavailable}
          title={field.unavailable}
          onChange={e => onType(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onKeyDown={e => {
            if (!open || !results.length) return;
            if (e.key === "ArrowDown") { e.preventDefault(); setActive(a => Math.min(results.length - 1, a + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
            if (e.key === "Enter" && active >= 0) { e.preventDefault(); onPick(results[active]); setFocused(false); }
          }}
          placeholder={field.placeholder}
          style={style}
        />
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 flex" style={{ color: pickedId ? "#00C875" : isDark ? "rgba(0,212,255,0.4)" : "rgba(0,71,171,0.5)" }}>
          {pickedId ? (
            <button type="button" className="cursor-pointer flex" onMouseDown={e => { e.preventDefault(); onPick(null); }} title={"Linked to " + pickedId + " — click to clear"}><Ic n="check-circle" s={13} /></button>
          ) : <span title="Search Salesforce" className="flex"><Ic n="search" s={13} /></span>}
        </span>
        {open && (
          <div className="absolute z-30 left-0 right-0 mt-1 rounded-lg max-h-60 overflow-y-auto" style={{ background: isDark ? "rgba(6,14,28,0.98)" : "rgba(246,250,255,0.99)", border: isDark ? "1px solid rgba(0,212,255,0.18)" : "1px solid rgba(0,71,171,0.22)", boxShadow: "0 8px 24px rgba(0,0,0,0.25)" }}>
            {loading && <div className="px-3 py-2 text-[11px]" style={{ color: muted }}>Searching Salesforce…</div>}
            {!loading && error && <div className="px-3 py-2 text-[11px]" style={{ color: "#E84444" }}>{error}</div>}
            {!loading && !error && !results.length && <div className="px-3 py-2 text-[11px]" style={{ color: muted }}>No matching {plural}</div>}
            {!loading && results.map((r, i) => (
              <button key={r.id} type="button" onMouseDown={e => { e.preventDefault(); onPick(r); setFocused(false); }}
                className="w-full text-left px-3 py-2 cursor-pointer block"
                style={{ background: i === active ? (isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.08)") : "transparent" }}
                onMouseEnter={() => setActive(i)}>
                <div className="text-[12px] font-medium" style={{ color: isDark ? "rgba(200,225,245,0.9)" : "rgba(0,15,45,0.85)" }}>{r.name}</div>
                {r.sub && <div className="text-[10.5px]" style={{ color: isDark ? "rgba(120,150,190,0.6)" : "rgba(0,15,55,0.55)" }}>{r.sub}</div>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
