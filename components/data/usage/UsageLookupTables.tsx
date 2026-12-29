"use client";

import { useEffect, useState } from "react";
import { tokens, GhostButton, PrimaryButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, StatusPill, Modal, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import type { UsageLookupTable } from "@/lib/usage/decisionTables";

const when = (v: string | null) => (v ? new Date(v).toLocaleString() : "never");

/**
 * Pricing & rating lookup tables (Salesforce decision tables on PricebookEntry / PriceBookRateCard / RateCardEntry). A new price or
 * rate is invisible to quote pricing and to the quote line's Applicable Rate until its table is refreshed — this shows which tables
 * are older than their records and refreshes them in Salesforce after confirmation, then follows the refresh until it completes.
 */
export default function UsageLookupTables({ isDark }: { isDark: boolean }) {
  const t = tokens(isDark);
  const [n, setN] = useState(0);
  const data = useBillingData<{ tables: UsageLookupTable[] }>("Read pricing & rating lookup tables", `/api/usage/lookup-tables?n=${n}`);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const note = useRecordNotify();
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [requested, setRequested] = useState<number | null>(null);
  const tables = data.data?.tables ?? [];
  const stale = tables.filter(x => x.stale);
  const refreshing = tables.some(x => x.refreshing);

  // Follow a requested refresh: re-read every 6 s while Salesforce works (up to 4 minutes).
  useEffect(() => {
    // Stop following once Salesforce reports every table current (or after 4 minutes) — nothing to clear, just no next read.
    if (requested === null || (!refreshing && !stale.length) || Date.now() - requested > 240_000) return;
    const h = setTimeout(() => setN(x => x + 1), 6000);
    return () => clearTimeout(h);
  }, [requested, refreshing, stale.length, data.data]);

  async function refresh() {
    setConfirm(false); setBusy(true); setError(null);
    try {
      const r = await quoteApiPost<{ success: boolean; results: { name: string; ok: boolean; error: string | null }[] }>("Refresh lookup tables", "/api/usage/lookup-tables", { names: stale.map(x => x.name), confirm: true });
      const failed = r.results.filter(x => !x.ok);
      if (failed.length) setError({ title: "Salesforce didn't accept every refresh", message: failed.map(f => `${f.name}: ${f.error}`).join(" · ") } as ErrorPanelDataLike);
      const okNames = r.results.filter(x => x.ok).map(x => x.name);
      if (okNames.length) note.success("Lookup Table Refresh Started", `Salesforce accepted the refresh of ${okNames.join(", ")} — status updates below.`, [], "Usage Management");
      if (failed.length) note.error("Lookup Table Refresh Refused", failed.map(f => `${f.name}: ${f.error}`).join(" "), [], "Usage Management");
      setRequested(Date.now()); setN(x => x + 1);
    } catch (e) { setError(toErrorPanelData(e, "Couldn't refresh the lookup tables")); }
    finally { setBusy(false); }
  }

  return (
    <Panel isDark={isDark} title="Pricing & rating lookup tables" right={<div style={{ display: "flex", gap: 6 }}>
      <GhostButton isDark={isDark} label={data.loading ? "Checking…" : "Check again"} icon="refresh" onClick={() => setN(x => x + 1)} />
      {stale.length > 0 && <PrimaryButton isDark={isDark} label={busy ? "Requesting…" : `Refresh ${stale.length} table(s) in Salesforce`} icon="refresh" disabled={busy || refreshing} onClick={() => setConfirm(true)} />}
    </div>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 12, color: t.dim }}>Salesforce prices quote lines and finds a usage line&apos;s Applicable Rate through these decision tables. They only see prices, price book rate cards and rate card entries as of their last sync.</div>
        {data.error && <ErrorPanel isDark={isDark} error={data.error} />}
        {error && <ErrorPanel isDark={isDark} error={error} />}
        {data.data && (stale.length
          ? <Notice isDark={isDark} tone="warn">{stale.length} table(s) are older than their records — quotes won&apos;t find this product&apos;s new price or usage rate until they&apos;re refreshed.</Notice>
          : refreshing ? <Notice isDark={isDark} tone="info">Salesforce is refreshing the tables…</Notice>
          : <Notice isDark={isDark} tone="ok">Every table includes the latest prices and rates.</Notice>)}
        {tables.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead><tr>{["Decision table", "Built from", "Last synced", "Records changed", "Status"].map(h => <th key={h} style={{ textAlign: "left", padding: "6px 8px", color: t.dim, borderBottom: `1px solid ${t.border}` }}>{h}</th>)}</tr></thead>
            <tbody>{tables.map(x => {
              const synced = [x.lastSync, x.lastIncrementalSync].filter(Boolean).sort().pop() ?? null;
              return (
                <tr key={x.id}>
                  <td style={{ padding: "6px 8px", color: t.heading }}>{x.label ?? x.name}</td>
                  <td style={{ padding: "6px 8px", color: t.body }}>{x.sourceObject}</td>
                  <td style={{ padding: "6px 8px", color: t.body }}>{when(synced)}</td>
                  <td style={{ padding: "6px 8px", color: t.body }}>{when(x.sourceChangedAt)}</td>
                  <td style={{ padding: "6px 8px" }}><StatusPill isDark={isDark} status={x.refreshing ? "In Progress" : x.stale ? "Stale" : "Current"} />{x.refreshFailure ? <span style={{ color: t.error, marginLeft: 6 }}>{x.refreshFailure}</span> : null}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </div>
      {confirm && (
        <Modal isDark={isDark} title="Refresh decision tables in Salesforce?" tone="warn" actions={<>
          <GhostButton isDark={isDark} label="Cancel" icon="x" onClick={() => setConfirm(false)} />
          <PrimaryButton isDark={isDark} label="Refresh" icon="refresh" onClick={refresh} />
        </>}>
          <div>Asks Salesforce to rebuild {stale.map(x => x.label ?? x.name).join(", ")} from the current records. It changes no business record, but it applies to the whole org — every recent price and rate change becomes visible to quotes at once.</div>
        </Modal>
      )}
    </Panel>
  );
}
