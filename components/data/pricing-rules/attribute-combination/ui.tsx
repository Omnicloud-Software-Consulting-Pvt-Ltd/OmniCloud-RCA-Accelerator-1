"use client";

import type { CSSProperties, ReactNode } from "react";
import { tokens } from "../shared";
import { recordFormColors, recordInputStyle, RecordNotice } from "@/components/forms/RecordForm";
import type { Adjustment, Condition } from "@/lib/pricing-rules/attribute-combination/types";

/** The status vocabulary used across this workflow. */
export type StepStatus = "Pending" | "Processing" | "Generated" | "Validated" | "Requires Attention" | "Failed" | "Active";

export function statusColor(s: string, isDark: boolean): string {
  const t = tokens(isDark);
  switch (s) {
    case "Active": case "Validated": case "up-to-date": case "written": return "#10B981";
    case "Generated": case "Draft": return t.accent;
    case "Processing": return t.accentBlue;
    case "Requires Attention": case "needs-recalculation": case "Inactive": case "skipped": return t.warn;
    case "Failed": case "error": case "failed": return t.error;
    default: return t.dim;
  }
}

export function StatusBadge({ status, isDark, label }: { status: string; isDark: boolean; label?: string }) {
  const c = statusColor(status, isDark);
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 999, color: c, background: `${c}1c`, border: `1px solid ${c}40`, whiteSpace: "nowrap" }}>
      <span style={{ width: 6, height: 6, borderRadius: 999, background: c }} />
      {label ?? status}
    </span>
  );
}

export async function api<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((json as { error?: string })?.error ?? `Request failed (HTTP ${res.status})`) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = (json as { code?: string })?.code;
    throw err;
  }
  return json as T;
}

export function money(n: number | null | undefined, currency?: string | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  try {
    return n.toLocaleString(currency === "INR" ? "en-IN" : undefined, { style: "currency", currency: currency || "USD", maximumFractionDigits: 2 });
  } catch {
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
}

export function adjustmentLabel(a: Adjustment, currency?: string | null): string {
  if (a.method === "override") return `Override price: ${money(a.value, currency)}`;
  const verb = a.direction === "charge" ? "Additional charge" : "Discount";
  return `${verb} ${a.method === "percent" ? `${a.value}%` : money(a.value, currency)}`;
}

const QTY: Record<string, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=" };
export function conditionLabel(c: Condition): string {
  if (c.kind === "quantity") return `${c.scope === "quote" ? "Quote quantity" : "Quantity"} ${QTY[c.operator]} ${c.value}`;
  if (c.operator === "in") return `${c.attributeName} is ${c.values.join(" or ")}`;
  return `${c.attributeName} ${c.operator === "eq" ? "=" : "≠"} ${c.values[0]}`;
}

/** Read-only table in the Record Form look (CRM card colours, small caps header strip). */
export function Table({ isDark, head, rows, empty }: { isDark: boolean; head: ReactNode[]; rows: ReactNode[][]; empty?: string }) {
  const c = recordFormColors(isDark);
  const line = isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.12)";
  const cell: CSSProperties = { padding: "8px 12px", borderBottom: `1px solid ${line}`, fontSize: 12.5, color: c.text, textAlign: "left", verticalAlign: "top" };
  return (
    <div style={{ overflowX: "auto", border: c.cardBorder, borderRadius: 10 }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>{head.map((h, i) => <th key={i} style={{ ...cell, fontSize: 10.5, fontWeight: 600, color: c.label, letterSpacing: 0.3, textTransform: "uppercase", background: c.stripBg, whiteSpace: "nowrap" }}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={head.length} style={{ ...cell, color: c.dim, textAlign: "center" }}>{empty ?? "Nothing to show."}</td></tr>}
          {rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} style={cell}>{v}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** Inline notice, same look as the Record Form kit's RecordNotice. */
export function Note({ isDark, tone = "info", children }: { isDark: boolean; tone?: "info" | "warn" | "error" | "ok"; children: ReactNode }) {
  return <RecordNotice isDark={isDark} tone={tone === "ok" ? "success" : tone}>{children}</RecordNotice>;
}

/** The Record Form input look for inline selects / inputs (keeps its natural width). */
export function selectStyle(isDark: boolean): CSSProperties {
  return { ...recordInputStyle(isDark), width: "auto", padding: "7px 10px", fontSize: 12.5 };
}
