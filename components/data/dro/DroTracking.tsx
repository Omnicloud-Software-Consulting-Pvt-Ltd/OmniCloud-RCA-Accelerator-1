"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tokens, inputStyle, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, StatusPill, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import type { BillingNavTarget } from "@/lib/billing/client";
import { dependencyGraph, jeopardyFlagged, PHASE_LABEL, stepPhase } from "@/lib/dro/orchestration";
import type { DroPlanDetail, DroPlanRow, DroStep } from "@/lib/dro/types";
import { AutoRoutedNotice, ProgressBar, StageGraph, StatePill, fmtDate, PHASE_COLOR, type GraphNode } from "./droUi";
import { RequestStatus } from "./DroOrchestrate";
import RecoveryControls from "./DroRecovery";

const PLAN_STATES = ["NotStarted", "InProgress", "Freezing", "Frozen", "Completed"];
const JEOPARDY_LABEL = { "on-track": null, "at-risk": "At risk (app estimate)", overdue: "Overdue (app estimate)", unknown: null } as const;

/** PLANS & STATUS TRACKING — every fulfillment plan with progress; open one for live step states, stages, timings and recovery. */
export default function DroTracking({ isDark, initialPlanId, onNavigate }: { isDark: boolean; initialPlanId?: string | null; onNavigate: (t: BillingNavTarget) => void }) {
  const t = tokens(isDark);
  const [state, setState] = useState("");
  const [planId, setPlanId] = useState<string | null>(initialPlanId ?? null);
  const plans = useBillingData<{ plans: DroPlanRow[] }>("Read fulfillment plans", planId ? null : `/api/dro/plans${state ? `?state=${state}` : ""}`);

  if (planId) return <PlanDetail isDark={isDark} planId={planId} onBack={() => setPlanId(null)} onNavigate={onNavigate} />;
  return (
    <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select aria-label="Plan state" value={state} onChange={e => setState(e.target.value)} style={{ ...inputStyle(t), maxWidth: 220 }}>
          <option value="">All plan states</option>
          {PLAN_STATES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <GhostButton isDark={isDark} label="Refresh" icon="refresh" onClick={plans.reload} />
      </div>
      {plans.error && <ErrorPanel isDark={isDark} error={plans.error} />}
      {plans.loading && !plans.data && <LoadingRow isDark={isDark} label="Reading fulfillment plans…" />}
      {plans.data && (plans.data.plans.length === 0
        ? <Notice isDark={isDark} tone="info">No fulfillment plans{state ? ` in state ${state}` : ""} yet. Submit an order on Submit to Orchestration — DRO composes a plan from the scenarios that match its lines.</Notice>
        : (
          <Panel isDark={isDark} title={`Fulfillment plans (${plans.data.plans.length}, newest first)`} icon="git-branch" padding={0}>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {plans.data.plans.map(p => (
                <button key={p.id} onClick={() => setPlanId(p.id)} style={{ display: "grid", gridTemplateColumns: "minmax(90px,120px) minmax(100px,130px) minmax(140px,1fr) minmax(160px,1.3fr) minmax(110px,140px)", gap: 10, alignItems: "center", textAlign: "left", padding: "10px 16px", border: "none", borderBottom: `1px solid ${t.border}`, background: "transparent", color: t.body, cursor: "pointer", fontSize: 12.5 }}>
                  <b style={{ color: t.heading }}>Plan {p.name ?? p.id}</b>
                  <StatusPill isDark={isDark} status={p.state} />
                  <span>{p.source ?? "—"}<span style={{ color: t.dim }}> · {p.sourceType ?? ""}</span></span>
                  <span style={{ display: "flex", flexDirection: "column", gap: 2 }}><ProgressBar isDark={isDark} progress={p.progress} compact /><span style={{ fontSize: 11, color: p.progress.byPhase.failed ? t.error : t.dim }}>{p.progress.total ? `${p.progress.percent}% · ${p.progress.total} steps${p.progress.byPhase.failed ? ` · ${p.progress.byPhase.failed} failed` : ""}${p.progress.byPhase.blocked ? ` · ${p.progress.byPhase.blocked} on hold` : ""}` : "no steps"}</span></span>
                  <span style={{ fontSize: 11.5, color: t.dim }}>{fmtDate(p.createdDate)}</span>
                </button>
              ))}
            </div>
          </Panel>
        ))}
    </div>
  );
}

function PlanDetail({ isDark, planId, onBack, onNavigate }: { isDark: boolean; planId: string; onBack: () => void; onNavigate: (t: BillingNavTarget) => void }) {
  const t = tokens(isDark);
  const detail = useBillingData<DroPlanDetail>("Read fulfillment plan", `/api/dro/plans/${planId}`);
  const [auto, setAuto] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const d = detail.data;

  // Live tracking: re-read the plan every 15 s while auto-refresh is on (the ref keeps the interval stable across renders).
  const reload = useRef(detail.reload);
  useEffect(() => { reload.current = detail.reload; });
  useEffect(() => {
    if (!auto) return;
    const h = setInterval(() => reload.current(), 15_000);
    return () => clearInterval(h);
  }, [auto]);

  const graph = useMemo(() => {
    if (!d) return null;
    const g = dependencyGraph(d.steps.map(s => s.id), d.dependencies.filter(x => x.dependsOnId).map(x => ({ from: x.dependsOnId!, to: x.stepId })));
    const nodes = new Map<string, GraphNode>(d.steps.map(s => [s.id, {
      id: s.id, title: s.name ?? s.id, state: s.state,
      subtitle: `${s.stepType ?? ""}${s.group ? ` · ${s.group}` : ""}${s.scopeIdentifier ? ` · ${s.scopeIdentifier}` : ""}`,
      highlight: stepPhase(s.state) === "failed",
      badge: s.jeopardyStatus || JEOPARDY_LABEL[s.appJeopardy] ? <span style={{ fontSize: 10.5, color: jeopardyFlagged(s.jeopardyStatus) || (!s.jeopardyStatus && JEOPARDY_LABEL[s.appJeopardy]) ? t.warn : t.dim }}>{s.jeopardyStatus ? `Jeopardy: ${s.jeopardyStatus}` : JEOPARDY_LABEL[s.appJeopardy]}</span> : undefined,
    }]));
    // Steps table in execution order: dependency stage first, then the step that started first, then name.
    const stage = new Map(g.layers.flatMap((layer, i) => layer.map(id => [id, i] as const)));
    const ordered = [...d.steps].sort((a, b) => (stage.get(a.id) ?? 99) - (stage.get(b.id) ?? 99) || (a.actualStart ?? "~").localeCompare(b.actualStart ?? "~") || (a.name ?? "").localeCompare(b.name ?? ""));
    return { g, nodes, ordered };
  }, [d, t.warn, t.dim]);
  const sel: DroStep | null = d?.steps.find(s => s.id === selected) ?? null;

  return (
    <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <GhostButton isDark={isDark} label="All plans" icon="arrow-left" onClick={onBack} />
        <GhostButton isDark={isDark} label="Refresh" icon="refresh" onClick={detail.reload} />
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12, color: t.body }}><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} /> Auto-refresh every 15 s</label>
        <GhostButton isDark={isDark} label="Open plan record" icon="external-link" onClick={() => onNavigate({ billing: { moduleKey: "dro-fulfillment-plans", view: "detail", id: planId } })} />
      </div>
      {detail.error && <ErrorPanel isDark={isDark} error={detail.error} />}
      <AutoRoutedNotice isDark={isDark} items={d?.autoRouted} />
      {detail.loading && !d && <LoadingRow isDark={isDark} label="Reading the plan, its steps and dependencies…" />}
      {d && graph && (
        <>
          <Panel isDark={isDark} title={`Fulfillment plan ${d.plan.name ?? d.plan.id}`} icon="git-branch" right={<StatusPill isDark={isDark} status={d.plan.state} />}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: t.body }}>
                <span>Source: <b>{d.plan.source ?? "—"}</b> ({d.plan.sourceType ?? "?"})</span>
                {d.plan.priority && <span>Priority: {d.plan.priority}</span>}
                <span>Created {fmtDate(d.plan.createdDate)}</span>
                <span>Updated {fmtDate(d.plan.lastModifiedDate)}</span>
              </div>
              <RequestStatus isDark={isDark} request={d.request} />
              <ProgressBar isDark={isDark} progress={d.progress} />
              {d.progress.byPhase.failed > 0 && <Notice isDark={isDark} tone="error">{d.progress.byPhase.failed} step{d.progress.byPhase.failed === 1 ? " has" : "s have"} failed — select it below to retry, skip or mark complete. Steps waiting on it won&apos;t start until then.</Notice>}
              {d.fulfillmentOrders.length > 0 && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                  <span style={{ color: t.dim }}>Fulfillment orders:</span>
                  {d.fulfillmentOrders.map(f => <button key={f.id} onClick={() => onNavigate({ billing: { moduleKey: "dro-fulfillment-orders", view: "detail", id: f.id } })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontWeight: 700 }}>{f.number ?? f.id} ({f.status ?? "?"}, {f.items ?? 0} lines)</button>)}
                </div>
              )}
            </div>
          </Panel>
          <Panel isDark={isDark} title="Orchestration — execution stages (select a step)" icon="activity">
            <StageGraph isDark={isDark} layers={graph.g.layers} cycle={graph.g.cycle} nodes={graph.nodes} upstream={graph.g.upstream} onSelect={setSelected} selected={selected} />
          </Panel>
          {sel && <StepPanel isDark={isDark} step={sel} nameOf={id => d.steps.find(s => s.id === id)?.name ?? id} onRecovered={detail.reload} onNavigate={onNavigate} />}
          <Panel isDark={isDark} title={`Steps (${d.steps.length})`} icon="list" padding={0}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <thead><tr style={{ color: t.dim, textAlign: "left" }}>{["Step", "Type", "State", "Started", "Completed", "Retries", "Jeopardy", "Message"].map(h => <th key={h} style={{ padding: "8px 10px", borderBottom: `1px solid ${t.border}`, fontWeight: 700 }}>{h}</th>)}</tr></thead>
                <tbody>
                  {(graph?.ordered ?? d.steps).map(s => (
                    <tr key={s.id} onClick={() => setSelected(s.id)} style={{ cursor: "pointer", background: selected === s.id ? `${t.accent}10` : "transparent", color: t.body }}>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}`, fontWeight: 700, color: t.heading }}>{s.name}</td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}` }}>{s.stepType}</td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}` }}><StatePill isDark={isDark} state={s.state} /></td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}` }}>{fmtDate(s.actualStart)}</td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}` }}>{fmtDate(s.actualCompletion)}</td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}` }}>{s.retryAttempts ?? 0}</td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}`, color: jeopardyFlagged(s.jeopardyStatus) || (!s.jeopardyStatus && JEOPARDY_LABEL[s.appJeopardy]) ? t.warn : t.dim }}>{s.jeopardyStatus ?? JEOPARDY_LABEL[s.appJeopardy] ?? "—"}</td>
                      <td style={{ padding: "7px 10px", borderBottom: `1px solid ${t.border}`, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.executionMessage ?? ""}>{s.executionMessage ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

export function StepPanel({ isDark, step, nameOf, onRecovered, onNavigate }: { isDark: boolean; step: DroStep; nameOf: (id: string) => string | null; onRecovered: () => void; onNavigate: (t: BillingNavTarget) => void }) {
  const t = tokens(isDark);
  const phase = stepPhase(step.state);
  const row = (label: string, v: ReactNode) => <><span style={{ color: t.dim }}>{label}</span><span>{v ?? "—"}</span></>;
  return (
    <Panel isDark={isDark} title={`Step: ${step.name ?? step.id}`} icon="check-square" right={<span style={{ fontSize: 11.5, fontWeight: 700, color: PHASE_COLOR[phase] }}>{PHASE_LABEL[phase]}</span>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "grid", gridTemplateColumns: "170px 1fr", gap: "4px 10px", fontSize: 12.5, color: t.body }}>
          {row("State", <StatePill isDark={isDark} state={step.state} />)}
          {row("Type / scope", `${step.stepType ?? "?"}${step.scope ? ` · ${step.scope}` : ""}${step.scopeIdentifier ? ` · ${step.scopeIdentifier}` : ""}`)}
          {row("Definition", step.definition ? <button onClick={() => onNavigate({ billing: { moduleKey: "dro-step-definitions", view: "detail", id: step.definition!.id } })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer" }}>{step.definition.name ?? step.definition.id}</button> : null)}
          {row("Group", step.group)}
          {row("Runs", step.flowDefinitionName ? `Flow ${step.flowDefinitionName}` : step.integration ? `Integration ${step.integration.name ?? step.integration.id}` : step.assignedTo ? `Task for ${step.assignedTo.name ?? step.assignedTo.id}` : null)}
          {row("Task", step.task ? step.task.name ?? step.task.id : null)}
          {row("Planned", `${fmtDate(step.plannedStart)} → ${fmtDate(step.plannedCompletion)}`)}
          {row("Actual", `${fmtDate(step.actualStart)} → ${fmtDate(step.actualCompletion)}`)}
          {row("Next run", fmtDate(step.nextRun))}
          {row("Retries so far", step.retryAttempts ?? 0)}
          {row("Jeopardy (Salesforce)", step.jeopardyStatus ?? "not flagged")}
          {row("Jeopardy (app estimate)", JEOPARDY_LABEL[step.appJeopardy] ?? (step.appJeopardy === "unknown" ? "no rule / no start time" : "on track"))}
          {row("Fallout queue", step.falloutQueue?.name ?? null)}
          {row("Works on", step.sources.length ? step.sources.map(s => s.line?.name ?? s.line?.id).join(", ") : null)}
          {row("Waiting behind", step.blockedBy.length ? <span style={{ color: t.error }}>{step.blockedBy.map(nameOf).join(", ")} (failed / on hold)</span> : null)}
        </div>
        {step.executionMessage && <Notice isDark={isDark} tone={phase === "failed" ? "error" : "info"}><b>Execution message:</b> {step.executionMessage}</Notice>}
        {step.stepType === "ManualTask" && (step.state === "Ready" || step.state === "Scheduled" || step.state === "Pending") && (
          <Notice isDark={isDark} tone="info">This manual task is <b>{step.state}</b>: DRO hasn&apos;t started it or created its Task yet. <b>Mark complete</b> appears once it&apos;s <b>InProgress</b> (usually within a few seconds), so click <b>Refresh</b>. Use Skip only if the work won&apos;t be done.</Notice>
        )}
        <RecoveryControls isDark={isDark} stepId={step.id} stepName={step.name} actions={step.allowedActions} onDone={onRecovered} stepType={step.stepType} flowDefinitionName={step.flowDefinitionName} />
      </div>
    </Panel>
  );
}
