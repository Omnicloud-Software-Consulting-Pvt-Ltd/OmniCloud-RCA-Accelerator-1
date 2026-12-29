"use client";

import type { ReactNode } from "react";
import { tokens } from "@/components/data/quotes/shared";
import { PHASE_LABEL, stepPhase, type PlanProgress, type StepPhase } from "@/lib/dro/orchestration";

export const PHASE_COLOR: Record<StepPhase, string> = { waiting: "#94A3B8", active: "#3AABFF", blocked: "#F59E0B", failed: "#FF4066", done: "#00C875", closed: "#7C83FF" };

export function StatePill({ isDark, state }: { isDark: boolean; state: string | null | undefined }) {
  const c = PHASE_COLOR[stepPhase(state)];
  if (!state) return null;
  return (
    <span title={PHASE_LABEL[stepPhase(state)]} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10.5, fontWeight: 700, padding: "2px 8px", borderRadius: 999, color: c, background: isDark ? `${c}1c` : `${c}1a`, border: `1px solid ${c}45`, whiteSpace: "nowrap" }}>
      <span style={{ width: 5, height: 5, borderRadius: 999, background: c }} /> {state}
    </span>
  );
}

export function ProgressBar({ isDark, progress, compact }: { isDark: boolean; progress: PlanProgress; compact?: boolean }) {
  const t = tokens(isDark);
  const order: StepPhase[] = ["done", "active", "blocked", "failed", "waiting"];
  const total = Math.max(progress.total - progress.byPhase.closed, 0);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: compact ? 120 : 200 }}>
      <div role="img" aria-label={`${progress.percent}% of steps done`} style={{ display: "flex", height: compact ? 6 : 9, borderRadius: 999, overflow: "hidden", background: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,40,100,0.08)" }}>
        {total > 0 && order.map(p => progress.byPhase[p] ? <div key={p} style={{ width: `${(progress.byPhase[p] / total) * 100}%`, background: PHASE_COLOR[p] }} /> : null)}
      </div>
      {!compact && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11, color: t.dim }}>
          <span style={{ color: t.heading, fontWeight: 700 }}>{progress.percent}% done</span>
          {order.filter(p => progress.byPhase[p]).map(p => <span key={p}><span style={{ color: PHASE_COLOR[p] }}>●</span> {PHASE_LABEL[p]} {progress.byPhase[p]}</span>)}
          {progress.byPhase.closed > 0 && <span>Superseded {progress.byPhase.closed}</span>}
        </div>
      )}
    </div>
  );
}

export interface GraphNode { id: string; title: string; subtitle?: string | null; state?: string | null; badge?: ReactNode; highlight?: boolean }

/**
 * Execution order of a dependency graph as stages (Kahn layers): everything in a stage can run in parallel once the stages to its
 * left are done. Each card lists what it waits for. Nodes on a loop are shown separately — they can never start.
 */
export function StageGraph({ isDark, layers, cycle, nodes, upstream, onSelect, selected }: {
  isDark: boolean; layers: string[][]; cycle: string[]; nodes: Map<string, GraphNode>; upstream: Record<string, string[]>; onSelect?: (id: string) => void; selected?: string | null;
}) {
  const t = tokens(isDark);
  const card = (id: string, loop = false) => {
    const nd = nodes.get(id);
    if (!nd) return null;
    const c = loop ? t.error : nd.state ? PHASE_COLOR[stepPhase(nd.state)] : t.accent;
    const waits = (upstream[id] ?? []).map(u => nodes.get(u)?.title ?? u);
    return (
      <button key={id} onClick={() => onSelect?.(id)} style={{ textAlign: "left", cursor: onSelect ? "pointer" : "default", display: "flex", flexDirection: "column", gap: 4, padding: "9px 11px", borderRadius: 10, minWidth: 170, maxWidth: 240,
        borderTop: `1px solid ${selected === id ? t.accent : `${c}66`}`, borderRight: `1px solid ${selected === id ? t.accent : `${c}66`}`, borderBottom: `1px solid ${selected === id ? t.accent : `${c}66`}`, borderLeft: `4px solid ${c}`, background: nd.highlight ? `${t.error}12` : t.surface, color: t.body, boxShadow: selected === id ? `0 0 0 2px ${t.accent}44` : "none" }}>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: t.heading }}>{nd.title}</span>
        {nd.subtitle && <span style={{ fontSize: 11, color: t.dim }}>{nd.subtitle}</span>}
        {nd.state && <StatePill isDark={isDark} state={nd.state} />}
        {nd.badge}
        {waits.length > 0 && <span style={{ fontSize: 10.5, color: t.dim }}>waits for {waits.join(", ")}</span>}
      </button>
    );
  };
  if (!layers.length && !cycle.length) return <div style={{ fontSize: 12.5, color: t.dim }}>No steps.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 6 }}>
        {layers.map((layer, i) => (
          <div key={i} style={{ display: "flex", alignItems: "stretch", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: 0.4, textTransform: "uppercase", color: t.dim }}>Stage {i + 1}{layer.length > 1 ? " · parallel" : ""}</span>
              {layer.map(id => card(id))}
            </div>
            {i < layers.length - 1 && <div aria-hidden style={{ alignSelf: "center", color: t.dim, fontSize: 18 }}>→</div>}
          </div>
        ))}
      </div>
      {cycle.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: t.error }}>Dependency loop — these steps wait for each other and can never start:</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{cycle.map(id => card(id, true))}</div>
        </div>
      )}
    </div>
  );
}

export function fmtDate(v: string | null | undefined): string {
  if (!v) return "—";
  return v.slice(0, 16).replace("T", " ");
}

export function TabBar<T extends string>({ isDark, tabs, active, onChange }: { isDark: boolean; tabs: { id: T; label: string }[]; active: T; onChange: (id: T) => void }) {
  const t = tokens(isDark);
  return (
    <div role="tablist" style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "10px 18px 0" }}>
      {tabs.map(x => (
        <button key={x.id} role="tab" aria-selected={active === x.id} onClick={() => onChange(x.id)} style={{ padding: "6px 12px", borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: "pointer", border: `1px solid ${active === x.id ? t.accent : t.border}`, background: active === x.id ? `${t.accent}18` : t.surface, color: active === x.id ? t.accent : t.body }}>{x.label}</button>
      ))}
    </div>
  );
}

/** Steps the app routed to their fallout queue automatically on this read (Salesforce never assigns the queue itself). */
export function AutoRoutedNotice({ isDark, items }: { isDark: boolean; items: { stepId: string; stepName: string | null; queueName: string | null; ruleName: string | null }[] | null | undefined }) {
  const t = tokens(isDark);
  if (!items?.length) return null;
  return (
    <div role="status" style={{ fontSize: 12.5, color: t.body, border: `1px solid ${t.accent}`, borderRadius: 10, padding: "8px 12px", background: isDark ? "rgba(58,171,255,0.08)" : "rgba(58,171,255,0.06)" }}>
      <b>Automatically routed to fallout queue:</b>{" "}
      {items.map((x, i) => <span key={x.stepId}>{i ? "; " : ""}{x.stepName ?? x.stepId} → {x.queueName ?? "queue"}{x.ruleName ? ` (rule ${x.ruleName})` : ""}</span>)}
      {" "}— read back from Salesforce. The steps stay Fatally Failed until someone retries, completes or skips them.
    </div>
  );
}
