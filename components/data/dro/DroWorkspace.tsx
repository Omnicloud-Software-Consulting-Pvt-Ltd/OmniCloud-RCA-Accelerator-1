"use client";

import { useCallback, useState } from "react";
import { ObjectWorkspace, type ActionDef } from "@/components/data/dashboardShell";
import { tokens, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import UsageModuleArea, { type UsageAreaView, type UsageExtraView } from "@/components/data/usage/UsageModuleArea";
import type { AppModuleLink } from "@/lib/billing/registry";
import type { BillingNavTarget } from "@/lib/billing/client";
import { DRO_SECTIONS, droSectionForModule, isDroSection, type DroSectionId } from "@/lib/dro/modules";
import type { DroOverview } from "@/lib/dro/types";
import DroPlanBuilder from "./DroPlanBuilder";
import DroDesigner from "./DroDesigner";
import DroOrchestrate from "./DroOrchestrate";
import DroTracking from "./DroTracking";
import DroExceptions, { type DroExceptionFilter } from "./DroExceptions";
import DroRuleHealth from "./DroRuleHealth";
import DroFulfillmentOrderValue from "./DroFulfillmentOrderValue";
import DroStepConditions from "./DroStepConditions";

const ACCENTS = ["#00D4FF", "#3AABFF", "#60B8FF", "#7C83FF", "#E879F9", "#F59E0B", "#00C875", "#94A3B8", "#22D3EE", "#A78BFA", "#FF4066", "#3AABFF"];
const UNAVAILABLE = "Dynamic Revenue Orchestrator may not be enabled in this org, or your user lacks the DRO permission sets.";

export const DRO_HOME_CARDS: ActionDef[] = DRO_SECTIONS.filter(s => s.id !== "home").map((s, i) => ({ id: s.id, title: s.label, desc: s.description, icon: s.icon, accent: ACCENTS[i % ACCENTS.length], workflow: s.id, badge: s.id === "builder" ? "AI" : undefined }));

type Nav = { section: DroSectionId; area?: UsageAreaView | null; planId?: string | null; groupId?: string | null; stepId?: string | null; nonce: number };

/**
 * DYNAMIC REVENUE ORCHESTRATOR workspace — one shell for every DRO page (sidebar items open it at a section). Data is per connected org
 * through the request's own Salesforce session: design objects (groups, steps, dependencies, scenarios, decomposition, jeopardy /
 * fallout / assignment rules, workspaces) through the shared describe-driven AI / manual engine; the Plan Builder for a whole
 * orchestration in one transaction; orchestration through Salesforce's decompose / orchestrate actions; live plan and step tracking;
 * and operator recovery of failed steps.
 */
export default function DroWorkspace({ isDark, initialSection, onSectionChange, onOpenAppModule }: {
  isDark: boolean;
  initialSection?: string | null;
  onSectionChange?: (section: DroSectionId) => void;
  onOpenAppModule: (module: AppModuleLink, recordId?: string) => void;
}) {
  const t = tokens(isDark);
  const [nav, setNav] = useState<Nav>({ section: isDroSection(initialSection) ? initialSection : "home", nonce: 0 });
  const [fresh, setFresh] = useState(0);
  const overview = useBillingData<DroOverview>("Load Dynamic Revenue Orchestrator", `/api/dro/overview${fresh ? `?fresh=1&n=${fresh}` : ""}`);
  const ov = overview.data;

  const open = useCallback((n: Omit<Nav, "nonce">) => { setNav({ ...n, nonce: Date.now() }); onSectionChange?.(n.section); }, [onSectionChange]);
  const openPlan = useCallback((planId: string) => open({ section: "tracking", planId }), [open]);

  const navigate = useCallback((target: BillingNavTarget) => {
    if (target.billing) {
      const b = target.billing;
      const area: UsageAreaView = (b.view === "detail" || b.view === "edit") && b.id ? { kind: b.view, moduleKey: b.moduleKey, id: b.id } : b.view === "create" ? { kind: "create", moduleKey: b.moduleKey, nonce: Date.now() } : { kind: "list", moduleKey: b.moduleKey };
      // A non-DRO record (e.g. an Order or a Billing Policy) opens in the shared detail view of the current record page.
      const own = droSectionForModule(b.moduleKey);
      const current = DRO_SECTIONS.find(x => x.id === nav.section);
      const host = own ?? (current?.modules.length ? nav.section : "records");
      open({ section: host, area });
      return;
    }
    if (target.product) { onOpenAppModule("products", target.product.id); return; }
    if (target.app) onOpenAppModule(target.app.module, target.app.recordId);
  }, [open, onOpenAppModule, nav.section]);

  const section = DRO_SECTIONS.find(s => s.id === nav.section)!;

  if (nav.section === "home") {
    const st = (key: string) => ov?.modules.find(m => m.moduleKey === key);
    const stat = (key: string) => (ov ? String(st(key)?.recordCount ?? "—") : "—");
    const failed = (st("dro-fulfillment-steps")?.statusBreakdown ?? []).filter(b => /Failed/.test(b.status)).reduce((a, b) => a + b.count, 0);
    const available = ov?.modules.filter(m => m.available).length ?? null;
    return (
      <div data-testid="dro-home" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <ObjectWorkspace isDark={isDark} subtitle="Design orchestration plans (step groups, steps, dependencies, scenarios, decomposition, jeopardy & fallout rules) by AI prompt or form, submit orders to DRO, track plans and steps live, and recover failed steps."
          obj={{ id: "dro", label: "Dynamic Revenue Orchestrator", icon: "git-branch", groupLabel: "Revenue Cloud Advanced", color: "#7C83FF", actions: DRO_HOME_CARDS,
            stats: [{ label: "Step definitions", value: stat("dro-step-definitions") }, { label: "Scenarios", value: stat("dro-fulfillment-scenarios") }, { label: "Fulfillment plans", value: stat("dro-fulfillment-plans") }, { label: "Failed steps", value: ov ? String(failed) : "—" }] }}
          onLaunch={wf => { if (isDroSection(wf)) open({ section: wf }); }}
          recentActivityLabel="DRO objects in this org"
          recentActivity={(ov?.modules ?? []).filter(m => m.available && m.lastModifiedDate).sort((a, b) => (b.lastModifiedDate ?? "").localeCompare(a.lastModifiedDate ?? "")).slice(0, 6).map(m => ({ type: "updated", item: m.sobjectLabel ?? m.moduleKey, meta: `${m.recordCount ?? "?"} records`, time: (m.lastModifiedDate ?? "").slice(0, 16).replace("T", " "), color: "#7C83FF" }))}
          extraSection={<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {overview.error && <ErrorPanel isDark={isDark} error={overview.error} />}
            {ov && <Notice isDark={isDark} tone={available ? "info" : "warn"}>This org: {available} of {ov.modules.length} DRO objects available (API {ov.apiVersion}) · Orchestrate Sales Transaction action <b>{ov.actions.orchestrate}</b> · Decompose Sales Transaction action <b>{ov.actions.decompose}</b> (actions on {ov.actionApiVersion}).</Notice>}
            {ov && failed > 0 && <Notice isDark={isDark} tone="error">{failed} fulfillment step{failed === 1 ? " is" : "s are"} failed. <button onClick={() => open({ section: "exceptions" })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontWeight: 700 }}>Open Exceptions &amp; Recovery</button></Notice>}
            <div><GhostButton isDark={isDark} label="Refresh from Salesforce" icon="refresh" onClick={() => setFresh(n => n + 1)} /></div>
          </div>} />
      </div>
    );
  }

  const detailActions = (key: string, id: string) => key === "dro-step-definitions" ? (
    <GhostButton isDark={isDark} label="Set condition (run only when…)" icon="sliders" onClick={() => open({ section: "steps", stepId: id })} />
  ) : key === "dro-step-definition-groups" ? (
    <GhostButton isDark={isDark} label="View execution order & checks" icon="activity" onClick={() => open({ section: "dependencies", groupId: id })} />
  ) : key === "dro-fulfillment-orders" ? (
    <DroFulfillmentOrderValue isDark={isDark} id={id} />
  ) : key === "dro-fulfillment-plans" ? (
    <GhostButton isDark={isDark} label="Track this plan" icon="activity" onClick={() => openPlan(id)} />
  ) : null;

  // Each DRO page is a card dashboard: a Create and a History card per object (History → View / Edit), plus the page's own tools as
  // cards. A deep link (a plan to track, a step's condition, a group's dependency graph) opens that card's screen directly.
  const exceptionCard = (id: DroExceptionFilter, title: string, desc: string, icon: string): UsageExtraView =>
    ({ id, title, desc, icon, render: () => <DroExceptions isDark={isDark} onNavigate={navigate} onOpenPlan={openPlan} fixedFilter={id} /> });
  const page: { modules: string[]; extras: UsageExtraView[]; extrasFirst?: boolean; open?: string | null } =
    nav.section === "steps" ? {
      modules: section.modules,
      extras: [{ id: "conditions", title: "Step Conditions (run only when…)", desc: "Set or change the condition that decides when a step runs, step by step within a group.", icon: "sliders", render: () => <DroStepConditions isDark={isDark} initialGroupId={nav.groupId ?? null} initialStepId={nav.stepId ?? null} /> }],
      open: nav.stepId ? "conditions" : null,
    } : nav.section === "dependencies" ? {
      modules: section.modules, extrasFirst: true,
      extras: [{ id: "designer", title: "Dependency Designer", desc: "Pick a step group to see its execution order, wire dependencies between steps and catch loops.", icon: "git-branch", render: () => <DroDesigner isDark={isDark} initialGroupId={nav.groupId ?? null} onNavigate={navigate} /> }],
      open: nav.groupId ? "designer" : null,
    } : nav.section === "exception-rules" ? {
      modules: section.modules, extrasFirst: true,
      extras: [{ id: "health", title: "Rule Health", desc: "Configuration checks across the org's jeopardy, fallout and task assignment rules.", icon: "check-circle", render: () => <DroRuleHealth isDark={isDark} /> }],
    } : nav.section === "orchestrate" ? {
      modules: ["dro-fulfillment-requests"], extrasFirst: true,
      extras: [{ id: "submit", title: "Submit Order to Orchestration", desc: "Pick an order and send it to DRO — decompose only, or decompose + orchestrate — and see Salesforce's response.", icon: "send", render: () => <DroOrchestrate isDark={isDark} overview={ov} onOpenPlan={openPlan} /> }],
    } : nav.section === "tracking" ? {
      modules: ["dro-fulfillment-plans", "dro-fulfillment-steps"], extrasFirst: true,
      extras: [{ id: "track", title: "Track Plans & Status", desc: "Every fulfillment plan with live step states, progress, dependency graph, jeopardy and timings.", icon: "activity", render: () => <DroTracking isDark={isDark} initialPlanId={nav.planId ?? null} onNavigate={navigate} /> }],
      open: nav.planId ? "track" : null,
    } : nav.section === "exceptions" ? {
      modules: [], extrasFirst: true,
      extras: [
        exceptionCard("all", "All Exceptions", "Every failed, on-hold and in-jeopardy step across plans — retry, skip, complete, hold, resume or escalate.", "alert"),
        exceptionCard("failed", "Failed Steps", "Failed and fatally failed steps with the fallout rule that governs them.", "alert"),
        exceptionCard("on-hold", "On-Hold Steps", "Steps put on hold — resume them when ready.", "clock"),
        exceptionCard("jeopardy", "In-Jeopardy Steps", "Steps Salesforce flagged as late against their jeopardy rule — escalate or recover them.", "activity"),
      ],
    } : { modules: section.modules, extras: [] };

  const initial: UsageAreaView | null = nav.area ?? (page.open ? { kind: "extra", id: page.open } : null);

  return (
    <div data-testid={`dro-view-${nav.section}`} className="flex flex-col h-full overflow-hidden" style={{ background: t.bg }}>
      <nav aria-label="Breadcrumb" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "10px 18px", borderBottom: `1px solid ${t.border}` }}>
        <GhostButton isDark={isDark} label="DRO dashboard" icon="arrow-left" onClick={() => open({ section: "home" })} />
        <span style={{ fontSize: 12, color: t.dim }}>Dynamic Revenue Orchestrator /</span>
        <h1 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: t.heading }}>{section.label}</h1>
      </nav>
      {overview.error && <div style={{ padding: "8px 18px 0" }}><ErrorPanel isDark={isDark} error={overview.error} /></div>}
      <div key={nav.nonce} className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {nav.section === "builder" ? <DroPlanBuilder isDark={isDark} onNavigate={navigate} /> : (
          <UsageModuleArea isDark={isDark} moduleKeys={page.modules} initial={initial} statuses={ov?.modules ?? null} onNavigate={navigate} unavailableHint={UNAVAILABLE}
            detailActions={detailActions}
            dashboard={{ title: section.label, icon: section.icon, subtitle: section.description, extras: page.extras, extrasFirst: page.extrasFirst, groupLabel: "Dynamic Revenue Orchestrator", color: "#7C83FF", onRefresh: () => setFresh(n => n + 1) }} />
        )}
      </div>
    </div>
  );
}
