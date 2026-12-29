"use client";

import { useState } from "react";
import { tokens, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import type { BillingNavTarget } from "@/lib/billing/client";
import type { DroAutoRouted, DroExceptionRow, DroRuleSummary } from "@/lib/dro/types";
import { AutoRoutedNotice, StatePill, fmtDate, TabBar } from "./droUi";
import { jeopardyFlagged } from "@/lib/dro/orchestration";
import RecoveryControls from "./DroRecovery";
import FalloutRouting from "./DroFalloutRouting";
import EscalateControls from "./DroEscalate";

type Data = { rows: DroExceptionRow[]; rules: { jeopardy: DroRuleSummary[]; fallout: DroRuleSummary[] }; autoRouted?: DroAutoRouted[] };
export type DroExceptionFilter = "all" | "failed" | "on-hold" | "jeopardy";
type Filter = DroExceptionFilter;

/**
 * EXCEPTIONS & RECOVERY — the fallout queue across every plan: failed / fatally failed steps (with the fallout rule that most likely
 * governs them and its retry policy), held steps, and steps Salesforce flagged in jeopardy. Each can be retried, skipped, marked
 * complete, held or resumed in place. The org's jeopardy and fallout rules are listed with the app's configuration checks.
 */
export default function DroExceptions({ isDark, onNavigate, onOpenPlan, fixedFilter }: { isDark: boolean; onNavigate: (t: BillingNavTarget) => void; onOpenPlan: (planId: string) => void; /** Opened from a dashboard card for one queue: no filter tabs. */ fixedFilter?: DroExceptionFilter }) {
  const t = tokens(isDark);
  const data = useBillingData<Data>("Read fulfillment exceptions", "/api/dro/exceptions");
  const [filter, setFilter] = useState<Filter>(fixedFilter ?? "all");
  const rows = (data.data?.rows ?? []).filter(r => filter === "all" || r.kind === filter);
  const count = (k: Filter) => (data.data?.rows ?? []).filter(r => k === "all" || r.kind === k).length;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {!fixedFilter && <TabBar isDark={isDark} active={filter} onChange={setFilter} tabs={[
        { id: "all", label: `All exceptions · ${count("all")}` }, { id: "failed", label: `Failed · ${count("failed")}` },
        { id: "on-hold", label: `On hold · ${count("on-hold")}` }, { id: "jeopardy", label: `In jeopardy · ${count("jeopardy")}` },
      ]} />}
      <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
        <div style={{ display: "flex", justifyContent: "flex-end" }}><GhostButton isDark={isDark} label="Refresh from Salesforce" icon="refresh" onClick={data.reload} /></div>
        {data.error && <ErrorPanel isDark={isDark} error={data.error} />}
        <AutoRoutedNotice isDark={isDark} items={data.data?.autoRouted} />
        {data.data && <FalloutRouting isDark={isDark} rows={data.data.rows} onDone={data.reload} />}
        {data.loading && !data.data && <LoadingRow isDark={isDark} label="Reading failed, held and in-jeopardy steps…" />}
        {data.data && rows.length === 0 && <Notice isDark={isDark} tone="ok">No {filter === "all" ? "" : `${filter.replace("-", " ")} `}steps right now.</Notice>}
        {rows.map(r => (
          <Panel key={r.step.id} isDark={isDark} title={`${r.step.name ?? r.step.id}`} icon={r.kind === "failed" ? "alert" : r.kind === "on-hold" ? "clock" : "activity"}
            right={<span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}><StatePill isDark={isDark} state={r.step.state} /><GhostButton isDark={isDark} label={`Plan ${r.plan.name ?? ""}`} icon="external-link" onClick={() => onOpenPlan(r.plan.id)} /></span>}>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: t.body }}>
                <span>{r.step.stepType}{r.step.group ? ` · ${r.step.group}` : ""}</span>
                <span>Retries: {r.step.retryAttempts ?? 0}</span>
                <span>Updated {fmtDate(r.step.lastModifiedDate)}</span>
                {r.step.integration && <span>Integration: {r.step.integration.name ?? r.step.integration.id}</span>}
                {r.step.flowDefinitionName && <span>Flow: {r.step.flowDefinitionName}</span>}
                {r.step.assignedTo && <span>Assigned to: <b>{r.step.assignedTo.name ?? r.step.assignedTo.id}</b></span>}
                {r.step.falloutQueue ? <span>Fallout queue: <b>{r.step.falloutQueue.name}</b></span> : r.needsRouting ? <span style={{ color: t.warn }}>Not in a fallout queue yet</span> : null}
                {jeopardyFlagged(r.step.jeopardyStatus) && <span style={{ color: t.warn }}>Jeopardy: {r.step.jeopardyStatus}</span>}
              </div>
              {r.step.executionMessage && <Notice isDark={isDark} tone={r.kind === "failed" ? "error" : "info"}><b>Execution message:</b> {r.step.executionMessage}</Notice>}
              {r.kind === "failed" && (r.falloutRule
                ? <div style={{ fontSize: 12, color: t.body }}>Likely fallout rule (the app&apos;s match — Salesforce doesn&apos;t record which rule it applied): <button onClick={() => onNavigate({ billing: { moduleKey: "dro-fallout-rules", view: "detail", id: r.falloutRule!.id } })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontWeight: 700 }}>{r.falloutRule.name}</button> — {r.falloutRule.policy}{r.falloutRule.queue ? ` → ${r.falloutRule.queue}` : ""}</div>
                : <div style={{ fontSize: 12, color: t.warn }}>No fallout rule matches this step&apos;s type and error — it isn&apos;t retried automatically. Add one on Jeopardy &amp; Fallout Rules.</div>)}
              {(r.kind === "jeopardy" || r.kind === "failed") && <EscalateControls isDark={isDark} stepId={r.step.id} stepName={r.step.name} assignedTo={r.step.assignedTo?.name ?? null} onDone={data.reload} />}
              <RecoveryControls isDark={isDark} stepId={r.step.id} stepName={r.step.name} actions={r.step.allowedActions} onDone={data.reload} stepType={r.step.stepType} flowDefinitionName={r.step.flowDefinitionName} />
            </div>
          </Panel>
        ))}
        {data.data && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
            <RuleList isDark={isDark} title="Fallout & retry rules" moduleKey="dro-fallout-rules" rules={data.data.rules.fallout} onNavigate={onNavigate} empty="No fallout rules — failed callouts and auto tasks aren't retried or routed." />
            <RuleList isDark={isDark} title="Jeopardy rules" moduleKey="dro-jeopardy-rules" rules={data.data.rules.jeopardy} onNavigate={onNavigate} empty="No jeopardy rules — late steps are never flagged." />
          </div>
        )}
      </div>
    </div>
  );
}

function RuleList({ isDark, title, moduleKey, rules, onNavigate, empty }: { isDark: boolean; title: string; moduleKey: string; rules: DroRuleSummary[]; onNavigate: (t: BillingNavTarget) => void; empty: string }) {
  const t = tokens(isDark);
  return (
    <Panel isDark={isDark} title={`${title} (${rules.length})`} icon="shield" right={<GhostButton isDark={isDark} label="Create" icon="plus" onClick={() => onNavigate({ billing: { moduleKey, view: "create" } })} />}>
      {rules.length === 0 ? <div style={{ fontSize: 12.5, color: t.dim }}>{empty}</div> : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {rules.map(r => (
            <div key={r.id} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12.5 }}>
              <span><button onClick={() => onNavigate({ billing: { moduleKey, view: "detail", id: r.id } })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontWeight: 700 }}>{r.name ?? r.id}</button> <span style={{ color: t.dim }}>· {r.stepType}</span></span>
              <span style={{ color: t.body }}>{r.detail}</span>
              {r.problems.map((p, i) => <span key={i} style={{ fontSize: 11.5, color: t.warn }}>{p}</span>)}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
