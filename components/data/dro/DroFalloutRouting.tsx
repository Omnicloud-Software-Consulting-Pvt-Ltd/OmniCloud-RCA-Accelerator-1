"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Modal } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import type { DroExceptionRow } from "@/lib/dro/types";
import { JsonPreviewSection } from "@/components/forms/RecordForm";

type RouteResult = { stepId: string; stepName: string | null; route: boolean; queueName?: string | null; ruleName?: string | null; reason?: string; routed?: boolean; error?: string };

/**
 * FALLOUT ROUTING. Salesforce retries a failed step per its fallout rule and marks it Fatally Failed, but never puts it in the rule's
 * fallout queue (verified p13 / p14, API 68). This control does that hand-off: every Fatally Failed step not yet in a queue is assigned
 * to the queue its matching rule names (FalloutQueueId + owner), so the queue's members own it. Values are read back from Salesforce.
 */
export default function FalloutRouting({ isDark, rows, onDone }: { isDark: boolean; rows: DroExceptionRow[]; onDone: () => void }) {
  const t = tokens(isDark);
  const pending = rows.filter(r => r.needsRouting);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [results, setResults] = useState<RouteResult[] | null>(null);
  const note = useRecordNotify();

  async function run() {
    setConfirm(false); setBusy(true); setError(null); setResults(null);
    try {
      const r = await quoteApiPost<{ results: RouteResult[] }>("Route fallout steps", "/api/dro/fallout/route", { confirm: true, stepIds: pending.map(p => p.step.id) });
      setResults(r.results); onDone();
      const ok = r.results.filter(x => x.routed);
      const refs = ok.map(x => ({ sobject: "FulfillmentStep", id: x.stepId, name: x.stepName ?? "Fulfillment step" }));
      if (ok.length === pending.length) note.success("Fallout routed", `${ok.length} step${ok.length === 1 ? "" : "s"} assigned to ${[...new Set(ok.map(x => x.queueName))].join(", ")}.`, refs, "Dynamic Revenue Orchestrator");
      else note.warning("Fallout routing — check", `${ok.length} of ${pending.length} step(s) routed.`, refs, "Dynamic Revenue Orchestrator");
    } catch (e) { setError(toErrorPanelData(e, "Fallout routing failed")); }
    finally { setBusy(false); }
  }

  if (!pending.length && !results && !error) return null;
  return (
    <div data-testid="dro-fallout-routing" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {pending.length > 0 && (
        <Notice isDark={isDark} tone="warn">
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span><b>{pending.length}</b> fatally failed step{pending.length === 1 ? " has" : "s have"} used up the retries but {pending.length === 1 ? "isn't" : "aren't"} in a fallout queue — Salesforce retries but doesn&apos;t hand the step to the queue. Route {pending.length === 1 ? "it" : "them"} to the queue the fallout rule names ({[...new Set(pending.map(p => p.falloutRule?.queue))].join(", ")}).</span>
            <PrimaryButton isDark={isDark} label={busy ? "Routing…" : `Route to fallout queue${pending.length === 1 ? "" : "s"}`} icon="arrow-right" disabled={busy} onClick={() => setConfirm(true)} />
          </div>
        </Notice>
      )}
      {error && <ErrorPanel isDark={isDark} error={error} />}
      {results && results.length > 0 && (
        <Notice isDark={isDark} tone={results.every(r => r.routed) ? "ok" : "warn"}>
          {results.map(r => <div key={r.stepId}>{r.stepName ?? r.stepId}: {r.routed ? <>now in <b>{r.queueName}</b> (rule {r.ruleName}) — read back from Salesforce</> : <span style={{ color: t.warn }}>{r.error ?? r.reason ?? "not routed"}</span>}</div>)}
        </Notice>
      )}
      {confirm && (
        <Modal isDark={isDark} title="Route to fallout queue?" tone="warn" actions={<><GhostButton isDark={isDark} label="Cancel" onClick={() => setConfirm(false)} /><PrimaryButton isDark={isDark} label="Route" onClick={run} /></>}>
          <div style={{ fontSize: 13, color: t.body, display: "flex", flexDirection: "column", gap: 6 }}>
            <span>Each step below is assigned to its fallout rule&apos;s queue in Salesforce (Fallout Queue and owner). The queue&apos;s members then own the step; nothing else changes.</span>
            {pending.map(p => <span key={p.step.id}>• {p.step.name} → {p.falloutRule?.queue} (rule {p.falloutRule?.name})</span>)}
          </div>
          <JsonPreviewSection isDark={isDark} data={{ request: "POST /api/dro/fallout/route", body: { confirm: true, stepIds: pending.map(p => p.step.id) } }} />
        </Modal>
      )}
    </div>
  );
}
