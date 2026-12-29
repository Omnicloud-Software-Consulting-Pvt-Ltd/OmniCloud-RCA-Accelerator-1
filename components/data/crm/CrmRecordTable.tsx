"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Ic, tokens, Pill, Spinner, EmptyState, GhostButton, inputStyle } from "@/components/data/quotes/shared";
import type { HistoryPage, HistoryRow } from "@/lib/crm/server/records";
import { loadSession } from "@/lib/auth/session";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";

export const SOBJECT_OF = { leads: "Lead", accounts: "Account", contacts: "Contact", opportunities: "Opportunity", cases: "Case" } as const;
export type CrmTableObject = keyof typeof SOBJECT_OF;

/** Open a record in Salesforce (the connected org), or null when there's no session. */
export function salesforceUrl(sobject: string, id: string): string | null {
  const instanceUrl = loadSession()?.instanceUrl;
  return instanceUrl ? buildSalesforceRecordUrl(instanceUrl, sobject, id) : null;
}

const STATUS_COLOR = (v: string) => /closed won|converted|completed|resolved/i.test(v) ? "#00C875" : /lost|escalated|critical|high/i.test(v) ? "#E84444" : /closed/i.test(v) ? "#8A9BB0" : "#1E90FF";

function formatCell(kind: string | undefined, v: string | number | null): string {
  if (v === null || v === "") return "—";
  if (kind === "date" && typeof v === "string") { const d = new Date(v.length === 10 ? v + "T00:00:00" : v); return isNaN(d.getTime()) ? v : d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }); }
  if (kind === "currency" && typeof v === "number") return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(v);
}

/**
 * Live list of one Core CRM object from the connected org: search, newest first, "Load more" paging, optional checkboxes
 * (bulk actions), and per-row actions. `reloadKey` refetches from the first page (e.g. after an edit or a bulk action).
 */
export default function CrmRecordTable({ isDark, object, filter, selectable, selected, onToggle, onToggleAll, rowActions, rowNote, reloadKey = 0, emptyHint, canSelect }: {
  isDark: boolean; object: CrmTableObject; filter?: "unconverted" | "open";
  selectable?: boolean; selected?: Set<string>; onToggle?: (row: HistoryRow) => void; onToggleAll?: (rows: HistoryRow[], on: boolean) => void;
  rowActions?: (row: HistoryRow) => ReactNode; rowNote?: (row: HistoryRow) => ReactNode; reloadKey?: number; emptyHint?: string;
  canSelect?: (row: HistoryRow) => boolean;
}) {
  const t = tokens(isDark);
  const [q, setQ] = useState("");
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(async (offset: number, query: string, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ q: query, offset: String(offset) });
    if (filter) qs.set("filter", filter);
    const res = await fetch(`/api/crm/${object}/records?${qs}`, { signal });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Couldn't load the records");
    return data as HistoryPage;
  }, [object, filter]);

  useEffect(() => {
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true); setError(null);
      fetchPage(0, q, ctl.signal)
        .then(p => { setPage(p); setRows(p.rows); })
        .catch(e => { if ((e as Error).name !== "AbortError") setError((e as Error).message); })
        .finally(() => { if (!ctl.signal.aborted) setLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [q, fetchPage, reloadKey]);

  const loadMore = async () => {
    setMore(true);
    try { const p = await fetchPage(rows.length, q); setPage(p); setRows(r => [...r, ...p.rows]); }
    catch (e) { setError((e as Error).message); }
    finally { setMore(false); }
  };

  const selectableRows = rows.filter(r => !canSelect || canSelect(r));
  const allOn = selectable && selectableRows.length > 0 && selectableRows.every(r => selected?.has(r.id));
  const cols = page?.columns ?? [];
  const cellPad = "9px 12px";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ position: "relative", flex: "1 1 280px", maxWidth: 420 }}>
          <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: t.dim, display: "flex" }}><Ic n="search" s={13} /></span>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name…" style={{ ...inputStyle(t), paddingLeft: 30 }} />
        </div>
        <span style={{ fontSize: 11.5, color: t.dim }}>{page ? `${page.total.toLocaleString()} record${page.total === 1 ? "" : "s"} · newest first` : ""}</span>
      </div>

      {error && <div style={{ fontSize: 12, color: t.error }}>{error}</div>}

      <div style={{ border: `1px solid ${t.border}`, borderRadius: 10, overflowX: "auto", background: t.surface }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: t.surfaceAlt, textAlign: "left" }}>
              {selectable && (
                <th style={{ padding: cellPad, width: 34 }}>
                  <input type="checkbox" checked={!!allOn} onChange={() => onToggleAll?.(selectableRows, !allOn)} aria-label="Select all shown" />
                </th>
              )}
              {cols.map(c => <th key={c.key} style={{ padding: cellPad, fontSize: 11, fontWeight: 700, color: t.dim, textTransform: "uppercase", letterSpacing: "0.04em", whiteSpace: "nowrap" }}>{c.label}</th>)}
              {rowActions && <th style={{ padding: cellPad }} />}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const can = !canSelect || canSelect(r);
              return (
                <tr key={r.id} style={{ borderTop: `1px solid ${t.border}`, opacity: selectable && !can ? 0.55 : 1 }}>
                  {selectable && (
                    <td style={{ padding: cellPad }}>
                      <input type="checkbox" disabled={!can} checked={!!selected?.has(r.id)} onChange={() => onToggle?.(r)} aria-label={"Select " + r.name} />
                    </td>
                  )}
                  {cols.map((c, i) => {
                    const v = r.cells[c.key] ?? null;
                    return (
                      <td key={c.key} style={{ padding: cellPad, color: i === 0 ? t.heading : t.body, fontWeight: i === 0 ? 600 : 400, whiteSpace: "nowrap", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {c.kind === "status" && typeof v === "string" && v ? <Pill label={v} color={STATUS_COLOR(v)} isDark={isDark} /> : formatCell(c.kind, v)}
                        {i === 0 && r.converted && <span style={{ marginLeft: 6 }}><Pill label="Converted" color="#00C875" isDark={isDark} /></span>}
                        {i === 0 && rowNote?.(r)}
                      </td>
                    );
                  })}
                  {rowActions && <td style={{ padding: "6px 12px", whiteSpace: "nowrap", textAlign: "right" }}>{rowActions(r)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {loading && <div style={{ padding: 18, display: "flex", justifyContent: "center" }}><Spinner isDark={isDark} /></div>}
        {!loading && !rows.length && !error && <div style={{ padding: 12 }}><EmptyState isDark={isDark} icon="list" title="No records found" hint={emptyHint ?? (q ? "Try a different search." : "Nothing in this org yet.")} /></div>}
      </div>

      {!loading && page && rows.length < page.total && (
        <div><GhostButton isDark={isDark} label={more ? "Loading…" : `Load more (${(page.total - rows.length).toLocaleString()} left)`} icon="chevron-down" onClick={loadMore} disabled={more} /></div>
      )}
    </div>
  );
}
