"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, Modal, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import type { RuleHealth } from "@/lib/dro/server/fulfillment";
import { describeRetryPolicy } from "@/lib/dro/orchestration";
import { fmtDate } from "./droUi";

type FixResponse = { removed: { id: string; name: string | null; sobject: string }[]; refused: string[]; refreshed: { name: string; ok: boolean; status: string | null; error: string | null }[]; health: RuleHealth };

/**
 * RULE HEALTH — DRO applies fallout (retry → queue) and jeopardy rules only through their decision tables, so a rule created after the
 * table's last sync does nothing. Shows stale tables, exact-duplicate rules (oldest kept) and conflicting rules; the fix deletes only
 * exact duplicates (re-checked on the server) and refreshes the tables, then reads everything back.
 */
export default function DroRuleHealth({ isDark }: { isDark: boolean }) {
  const t = tokens(isDark);
  const health = useBillingData<{ health: RuleHealth }>("Check DRO rules", "/api/dro/rule-health");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [fix, setFix] = useState<FixResponse | null>(null);
  const note = useRecordNotify();
  const h = fix?.health ?? health.data?.health ?? null;
  const dupIds = h ? [...h.fallout.duplicates, ...h.jeopardy.duplicates].flatMap(d => d.remove.map(r => r.id)) : [];
  const stale = h?.tables.filter(x => x.stale) ?? [];

  async function run() {
    setConfirm(false); setBusy(true); setError(null);
    try {
      const r = await quoteApiPost<FixResponse>("Fix DRO rules", "/api/dro/rule-health", { confirm: true, removeIds: dupIds, refresh: true });
      setFix(r);
      const bad = r.refreshed.filter(x => !x.ok);
      if (bad.length) note.error("Rule Tables Not Refreshed", bad.map(x => `${x.name}: ${x.error}`).join(" "), [], "Dynamic Revenue Orchestrator");
      else note.success("DRO Rules Fixed", `${r.removed.length} duplicate rule(s) removed; ${r.refreshed.length} decision table(s) refresh requested.`, [], "Dynamic Revenue Orchestrator");
    } catch (e) { setError(toErrorPanelData(e, "Fixing the DRO rules failed")); }
    finally { setBusy(false); }
  }

  const row = { fontSize: 12.5, color: t.body } as const;
  return (
    <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
      <Notice isDark={isDark} tone="info">DRO reads fallout (retry → fallout queue) and jeopardy rules from <b>decision tables</b>. A rule created or changed after the table&apos;s last sync is ignored until the table is refreshed, and two identical rules make it unclear which one applies.</Notice>
      {health.error && <ErrorPanel isDark={isDark} error={health.error} />}
      {error && <ErrorPanel isDark={isDark} error={error} />}
      {health.loading && !h && <LoadingRow isDark={isDark} label="Reading fallout / jeopardy rules and their decision tables…" />}
      {h && (
        <>
          <Panel isDark={isDark} title="Decision tables" icon="table">
            {h.tables.length === 0 ? <div style={row}>No fallout / jeopardy decision tables were found in this org.</div> : h.tables.map(x => (
              <div key={x.id} style={{ ...row, color: x.stale ? t.error : t.body }}>
                {x.stale ? "✖" : "✓"} <b>{x.label ?? x.apiName}</b> ({x.sourceObject}) — last synced {fmtDate(x.lastSync)}; rules last changed {fmtDate(x.sourceLastModified)}{x.stale ? " — STALE: newer rules are not in effect" : ""}{x.refreshStatus ? ` · refresh status ${x.refreshStatus}` : ""}
              </div>
            ))}
          </Panel>
          <Panel isDark={isDark} title="Duplicate and conflicting rules" icon="alert">
            {[...h.fallout.duplicates.map(d => ({ d, kind: "Fallout" as const })), ...h.jeopardy.duplicates.map(d => ({ d, kind: "Jeopardy" as const }))].map(({ d, kind }) => (
              <div key={d.keep.id} style={row}>
                ⚠ {kind} rule <b>{d.keep.name ?? d.keep.id}</b> ({d.keep.stepType}{"retryPolicy" in d.keep ? ` · ${describeRetryPolicy(d.keep)}` : ""}) has identical cop{d.remove.length > 1 ? "ies" : "y"}: {d.remove.map(r => r.name ?? r.id).join(", ")} — the copies will be removed, {d.keep.name ?? d.keep.id} (oldest) is kept.
              </div>
            ))}
            {[...h.fallout.conflicts, ...h.jeopardy.conflicts].map(c => (
              <div key={c.map(r => r.id).join()} style={{ ...row, color: t.warn }}>⚠ Conflict (not changed automatically): {c.map(r => `${r.name ?? r.id}${"retryPolicy" in r ? ` (${describeRetryPolicy(r as never)})` : ""}`).join(" vs ")} match the same {c[0].stepType} steps with different settings — keep only the one you intend.</div>
            ))}
            {!h.fallout.duplicates.length && !h.jeopardy.duplicates.length && !h.fallout.conflicts.length && !h.jeopardy.conflicts.length && <div style={row}>✓ No duplicate or conflicting rules.</div>}
          </Panel>
          {fix && (
            <Panel isDark={isDark} title="Result" icon="check">
              {fix.removed.map(r => <div key={r.id} style={row}>✓ Removed duplicate {r.sobject} {r.name ?? r.id} ({r.id})</div>)}
              {fix.refused.map(id => <div key={id} style={{ ...row, color: t.warn }}>Not removed {id} — it is no longer an exact duplicate.</div>)}
              {fix.refreshed.map(x => <div key={x.name} style={{ ...row, color: x.ok ? t.body : t.error }}>{x.ok ? "✓" : "✖"} Refresh {x.name}: {x.ok ? (x.status ?? "requested") : x.error}</div>)}
              <div style={{ fontSize: 11.5, color: t.dim }}>Salesforce refreshes in the background — use Re-check after a minute to see the new sync time.</div>
            </Panel>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <PrimaryButton isDark={isDark} label={busy ? "Fixing…" : `Fix: remove ${dupIds.length} duplicate(s) and refresh tables`} icon="refresh" disabled={busy || (!dupIds.length && !stale.length)} onClick={() => setConfirm(true)} />
            <GhostButton isDark={isDark} label={health.loading ? "Checking…" : "Re-check"} icon="refresh" disabled={health.loading} onClick={() => { setFix(null); health.reload(); }} />
          </div>
        </>
      )}
      {confirm && (
        <Modal isDark={isDark} tone="warn" title="Fix the DRO rules?" actions={<><GhostButton isDark={isDark} label="Cancel" onClick={() => setConfirm(false)} /><PrimaryButton isDark={isDark} label="Fix" icon="refresh" onClick={run} /></>}>
          <div style={{ fontSize: 12.5, color: t.body }}>{dupIds.length ? `Deletes ${dupIds.length} rule(s) that exactly duplicate an older rule (the oldest stays), then ` : ""}asks Salesforce to refresh the fallout and jeopardy decision tables so every current rule takes effect. Conflicting rules are not touched.</div>
        </Modal>
      )}
    </div>
  );
}
