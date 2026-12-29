"use client";

import { useMemo, useState } from "react";
import { tokens, inputStyle, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import type { BillingNavTarget } from "@/lib/billing/client";
import { dependencyGraph } from "@/lib/dro/orchestration";
import { DRO_STEP_TYPES } from "@/lib/dro/modules";
import type { DroDesign } from "@/lib/dro/types";
import { StageGraph, type GraphNode } from "./droUi";

/**
 * DEPENDENCY DESIGNER — the org's orchestration design read live: pick a step definition group (or all) to see its steps as execution
 * stages, what each waits for, the scenarios that run it, and the app's design checks (empty groups, missing flows / integrations,
 * loops, unused groups, steps without jeopardy / fallout coverage). Read-only; records open in their DRO pages.
 */
export default function DroDesigner({ isDark, initialGroupId, onNavigate }: { isDark: boolean; initialGroupId?: string | null; onNavigate: (t: BillingNavTarget) => void }) {
  const t = tokens(isDark);
  const [groupId, setGroupId] = useState<string>(initialGroupId ?? "");
  const design = useBillingData<DroDesign>("Read orchestration design", `/api/dro/design${groupId ? `?groupId=${groupId}` : ""}`);
  const d = design.data;
  const [selected, setSelected] = useState<string | null>(null);

  const view = useMemo(() => {
    if (!d) return null;
    const steps = groupId ? d.steps.filter(s => s.groupId === groupId) : d.steps;
    const ids = new Set(steps.map(s => s.id));
    const g = dependencyGraph(steps.map(s => s.id), d.dependencies.filter(x => x.stepId && x.dependsOnId && ids.has(x.stepId) && ids.has(x.dependsOnId) && x.stepId !== x.dependsOnId).map(x => ({ from: x.dependsOnId!, to: x.stepId! })));
    const flagged = new Set(d.checks.filter(c => c.severity === "error").flatMap(c => c.recordIds));
    const nodes = new Map<string, GraphNode>(steps.map(s => [s.id, {
      id: s.id, title: s.name, highlight: flagged.has(s.id),
      subtitle: `${DRO_STEP_TYPES.find(x => x.value === s.stepType)?.label ?? s.stepType ?? "?"}${groupId ? "" : ` · ${s.group ?? "no group"}`}${s.flowDefinitionName ? ` · ${s.flowDefinitionName}` : s.integration ? ` · ${s.integration.name ?? "integration"}` : s.assignedTo ? ` · ${s.assignedTo.name ?? "assigned"}` : ""}`,
    }]));
    return { steps, g, nodes };
  }, [d, groupId]);

  const sel = d?.steps.find(s => s.id === selected) ?? null;
  const scenarios = d ? d.scenarios.filter(s => !groupId || s.groupId === groupId) : [];

  return (
    <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select aria-label="Step definition group" value={groupId} onChange={e => { setGroupId(e.target.value); setSelected(null); }} style={{ ...inputStyle(t), maxWidth: 360 }}>
          <option value="">All step definition groups</option>
          {(d?.groups ?? []).map(g => <option key={g.id} value={g.id}>{g.name} ({g.stepCount} steps, {g.scenarioCount} scenarios)</option>)}
        </select>
        <GhostButton isDark={isDark} label="Refresh" icon="refresh" onClick={design.reload} />
        {groupId && <GhostButton isDark={isDark} label="Open group" icon="external-link" onClick={() => onNavigate({ billing: { moduleKey: "dro-step-definition-groups", view: "detail", id: groupId } })} />}
      </div>
      {design.error && <ErrorPanel isDark={isDark} error={design.error} />}
      {design.loading && !d && <LoadingRow isDark={isDark} label="Reading step definitions, dependencies and scenarios…" />}
      {d && view && (
        <>
          <Panel isDark={isDark} title={`Execution order (${view.steps.length} steps, ${view.g.layers.length} stages)`} icon="git-branch">
            <StageGraph isDark={isDark} layers={view.g.layers} cycle={view.g.cycle} nodes={view.nodes} upstream={view.g.upstream} onSelect={setSelected} selected={selected} />
            {!groupId && <div style={{ fontSize: 11.5, color: t.dim, marginTop: 8 }}>All groups together — a real plan only contains the groups its order&apos;s scenarios select. Pick a group to see one flow.</div>}
          </Panel>
          {sel && (
            <Panel isDark={isDark} title={`Step: ${sel.name}`} icon="list" right={<GhostButton isDark={isDark} label="Open step definition" icon="external-link" onClick={() => onNavigate({ billing: { moduleKey: "dro-step-definitions", view: "detail", id: sel.id } })} />}>
              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: "4px 10px", fontSize: 12.5, color: t.body }}>
                <span style={{ color: t.dim }}>Type</span><span>{sel.stepType} — {DRO_STEP_TYPES.find(x => x.value === sel.stepType)?.description}</span>
                <span style={{ color: t.dim }}>Group</span><span>{sel.group ?? "—"}</span>
                <span style={{ color: t.dim }}>Scope</span><span>{sel.scope ?? "—"}</span>
                <span style={{ color: t.dim }}>Flow</span><span>{sel.flowDefinitionName ?? "—"}</span>
                <span style={{ color: t.dim }}>Integration</span><span>{sel.integration?.name ?? "—"}</span>
                <span style={{ color: t.dim }}>Assigned to</span><span>{sel.assignedTo?.name ?? "—"}</span>
                <span style={{ color: t.dim }}>Waits for</span><span>{(view.g.upstream[sel.id] ?? []).map(id => view.nodes.get(id)?.title).join(", ") || "nothing (starts first)"}</span>
                <span style={{ color: t.dim }}>Then starts</span><span>{(view.g.downstream[sel.id] ?? []).map(id => view.nodes.get(id)?.title).join(", ") || "—"}</span>
              </div>
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                {d.dependencies.filter(x => x.stepId === sel.id || x.dependsOnId === sel.id).map(x => (
                  <button key={x.id} onClick={() => onNavigate({ billing: { moduleKey: "dro-step-dependency-defs", view: "detail", id: x.id } })} style={{ textAlign: "left", background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontSize: 12 }}>Dependency {x.name} ({x.scope ?? "Plan"})</button>
                ))}
              </div>
            </Panel>
          )}
          <Panel isDark={isDark} title="Design checks (the app's checks — Salesforce validates when it composes a plan)" icon="check-circle">
            {d.checks.length === 0 ? <Notice isDark={isDark} tone="ok">No problems found.</Notice> : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {(["error", "warning", "info"] as const).flatMap(sv => d.checks.filter(c => c.severity === sv)).map(c => (
                  <Notice key={c.id} isDark={isDark} tone={c.severity === "error" ? "error" : c.severity === "warning" ? "warn" : "info"}>{c.message}</Notice>
                ))}
              </div>
            )}
          </Panel>
          <Panel isDark={isDark} title={`Scenarios that run ${groupId ? "this group" : "these groups"} (${scenarios.length})`} icon="git-branch">
            {scenarios.length === 0 ? <div style={{ fontSize: 12.5, color: t.dim }}>None — create one on Fulfillment Scenarios.</div> : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {scenarios.map(s => (
                  <div key={s.id} style={{ display: "flex", gap: 10, fontSize: 12.5, flexWrap: "wrap" }}>
                    <button onClick={() => onNavigate({ billing: { moduleKey: "dro-fulfillment-scenarios", view: "detail", id: s.id } })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontWeight: 700 }}>{s.name}</button>
                    <span style={{ color: t.body }}>{s.product?.name ?? s.classification?.name ?? "no product"}</span>
                    <span style={{ color: t.dim }}>{(s.action ?? "").split(";").join(", ") || "no action"}</span>
                    {!groupId && <span style={{ color: t.dim }}>→ {d.groups.find(g => g.id === s.groupId)?.name ?? "no group"}</span>}
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
