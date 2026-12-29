"use client";

import { useState, type ReactNode } from "react";
import { tokens, GhostButton } from "@/components/data/quotes/shared";
import { ToolbarButton } from "@/components/data/billing/billingUi";
import { ObjectWorkspace, type ActionDef } from "@/components/data/dashboardShell";
import BillingHistory from "@/components/data/billing/BillingHistory";
import BillingCreateWorkspace from "@/components/data/billing/BillingCreateWorkspace";
import BillingRecordDetail from "@/components/data/billing/BillingRecordDetail";
import BillingEditWorkspace from "@/components/data/billing/BillingEditWorkspace";
import { Notice } from "@/components/data/ramp/rampUi";
import { getBillingModule } from "@/lib/billing/registry";
import type { BillingNavTarget } from "@/lib/billing/client";
import type { BillingModuleStatus, BillingReferenceValue } from "@/lib/billing/types";
import { toUsageModuleKey } from "@/lib/usage/modules";

export type UsageAreaView =
  | { kind: "dashboard" }
  | { kind: "extra"; id: string }
  | { kind: "list"; moduleKey: string }
  | { kind: "create"; moduleKey: string; nonce: number; prompt?: string; prefill?: Record<string, BillingReferenceValue> }
  | { kind: "detail" | "edit"; moduleKey: string; id: string };

/** A dashboard card that opens a page-specific screen instead of a record list / create form (e.g. Consumption's Traceability). */
export type UsageExtraView = { id: string; title: string; desc: string; icon: string; render: () => ReactNode };

/** The page's card dashboard (Usage Management pages): one Create card and one History card per object, plus any extra screens. */
export type UsageDashboard = { title: string; icon: string; subtitle?: string; extras?: UsageExtraView[]; extrasFirst?: boolean; onRefresh?: () => void; groupLabel?: string; color?: string };

const ACCENTS = ["#00D4FF", "#3AABFF", "#7C83FF", "#E879F9", "#F59E0B", "#00C875", "#22D3EE", "#A78BFA", "#60B8FF", "#94A3B8"];

/** Card wording where "Create <singular>" doesn't say what the record does. */
const CREATE_TITLES: Record<string, { title: string; desc?: string }> = {
  "um-price-book-rate-cards": { title: "Assign Rate Card to Price Book", desc: "Attach a rate card to a price book so quotes and orders on that price book rate usage with it." },
  "um-product-selling-model-options": { title: "Add Selling Model to Product", desc: "Let a usage product be sold with a selling model (one time, term, evergreen)." },
  "um-product-usage-resources": { title: "Create Product Usage Resource", desc: "Associate a usage resource with a product — effective dates, status and optional flag." },
  "um-transaction-journals": { title: "Record Usage", desc: "Ingest usage as a Usage Management transaction journal (AI prompt or form); Salesforce processes it from Pending." },
};

type Row = { key: string; kind: "create" | "list" } | { extra: string };
const keyOf = (r: Row) => ("extra" in r ? `extra:${r.extra}` : `${r.kind}:${r.key}`);

/**
 * One Usage Management page. With `dashboard` it opens on a card dashboard — for each Salesforce object a Create card (AI prompt →
 * editable preview → validate → create, or the manual form) and a History card (every record in the org with View / Edit / Delete) —
 * and every screen has Back to the dashboard. Without it (e.g. DRO) it keeps the object tabs + list layout. Nothing here talks to
 * Salesforce directly; the shared components call /api/billing/<um- key>/*, which runs on the Usage Management API version.
 */
export default function UsageModuleArea({ isDark, moduleKeys, initial, statuses, onNavigate, detailActions, dashboard, unavailableHint = "Usage Management may not be enabled, or your user lacks access." }: {
  isDark: boolean;
  /** Second sentence of the "not available in this org" notice (other sections, e.g. DRO, reuse this area). */
  unavailableHint?: string;
  moduleKeys: string[];
  initial?: UsageAreaView | null;
  statuses: BillingModuleStatus[] | null;
  /** A link to a record outside this page (another usage page, a product, an app module). */
  onNavigate: (target: BillingNavTarget) => void;
  /** Extra buttons over a record's details (e.g. "Configure usage product"). */
  detailActions?: (moduleKey: string, id: string) => ReactNode;
  dashboard?: UsageDashboard;
}) {
  const t = tokens(isDark);
  const home: UsageAreaView = dashboard ? { kind: "dashboard" } : { kind: "list", moduleKey: moduleKeys[0] };
  const [view, setView] = useState<UsageAreaView>(initial ?? home);
  const [back, setBack] = useState<UsageAreaView[]>([]);
  const go = (v: UsageAreaView) => { setBack(b => [...b.slice(-19), view]); setView(v); };
  const goBack = () => {
    const prev = back[back.length - 1];
    setBack(b => b.slice(0, -1));
    setView(prev ?? (dashboard ? home : { kind: "list", moduleKey: "moduleKey" in view ? view.moduleKey : moduleKeys[0] }));
  };
  const goHome = () => { setBack([]); setView(home); };

  const status = (key: string) => statuses?.find(s => s.moduleKey === key) ?? null;
  const canCreateKey = (key: string) => { const st = status(key); return !!st?.createable && !getBillingModule(key)?.viewOnly; };

  // Lookups inside these pages: stay here when the record belongs to this page, otherwise hand it to the workspace.
  const navigate = (target: BillingNavTarget) => {
    const b = target.billing;
    if (b) {
      const key = toUsageModuleKey(b.moduleKey);
      if (moduleKeys.includes(key)) {
        if ((b.view === "detail" || b.view === "edit") && b.id) go({ kind: b.view, moduleKey: key, id: b.id });
        else if (b.view === "create") go({ kind: "create", moduleKey: key, nonce: Date.now() });
        else go({ kind: "list", moduleKey: key });
        return;
      }
      onNavigate({ billing: { ...b, moduleKey: key } });
      return;
    }
    onNavigate(target);
  };

  /* ── Dashboard ── */
  if (view.kind === "dashboard" && dashboard) {
    const extras = dashboard.extras ?? [];
    const moduleRows: Row[] = moduleKeys.flatMap(k => {
      const def = getBillingModule(k);
      const st = status(k);
      if (!def) return [];
      // Hide Create while the org says the object isn't createable (or isn't there); show it while statuses are still loading.
      const showCreate = !def.viewOnly && (!st || (st.available && st.createable));
      return [...(showCreate ? [{ key: k, kind: "create" as const }] : []), { key: k, kind: "list" as const }];
    });
    const extraRows: Row[] = extras.map(e => ({ extra: e.id }));
    const rows = dashboard.extrasFirst ? [...extraRows, ...moduleRows] : [...moduleRows, ...extraRows];
    const actions: ActionDef[] = rows.map((r, i) => {
      const accent = ACCENTS[i % ACCENTS.length];
      if ("extra" in r) {
        const e = extras.find(x => x.id === r.extra)!;
        return { id: keyOf(r), title: e.title, desc: e.desc, icon: e.icon, accent, workflow: keyOf(r) };
      }
      const def = getBillingModule(r.key)!;
      const st = status(r.key);
      if (r.kind === "create") {
        const o = CREATE_TITLES[r.key];
        return { id: keyOf(r), title: o?.title ?? `Create ${def.singular}`, desc: o?.desc ?? def.description, icon: "plus", accent, workflow: keyOf(r) };
      }
      const editable = !def.viewOnly;
      return {
        id: keyOf(r), title: `${def.singular} History`, icon: def.icon, accent, workflow: keyOf(r),
        desc: editable ? `Every ${def.label.toLowerCase()} record in the org — view, edit or delete one.` : `Every ${def.label.toLowerCase()} record in the org (generated by Salesforce, view only).`,
        badge: st && !st.available ? "Not in org" : st?.recordCount !== null && st?.recordCount !== undefined ? String(st.recordCount) : undefined,
      };
    });
    const launch = (wf: string) => {
      const [kind, id] = [wf.slice(0, wf.indexOf(":")), wf.slice(wf.indexOf(":") + 1)];
      if (kind === "extra") go({ kind: "extra", id });
      else if (kind === "create") go({ kind: "create", moduleKey: id, nonce: Date.now() });
      else go({ kind: "list", moduleKey: id });
    };
    const stat = (k: string) => { const st = status(k); return !st ? "—" : !st.available ? "n/a" : String(st.recordCount ?? "—"); };
    return (
      <div data-testid="usage-area-dashboard" className="flex flex-col h-full overflow-hidden">
        <ObjectWorkspace isDark={isDark} subtitle={dashboard.subtitle} onLaunch={launch}
          obj={{ id: `usage-${dashboard.title}`, label: dashboard.title, icon: dashboard.icon, groupLabel: dashboard.groupLabel ?? "Usage Management", color: dashboard.color ?? "#00D4FF", actions,
            stats: moduleKeys.map(k => ({ label: getBillingModule(k)?.label ?? k, value: stat(k) })) }}
          recentActivityLabel="Last changed in this org"
          recentActivity={moduleKeys.map(k => status(k)).filter((s): s is BillingModuleStatus => !!s?.available && !!s.lastModifiedDate)
            .sort((a, b) => (b.lastModifiedDate ?? "").localeCompare(a.lastModifiedDate ?? ""))
            .map(s => ({ type: "updated", item: getBillingModule(s.moduleKey)?.label ?? s.moduleKey, meta: `${s.recordCount ?? "?"} records`, time: (s.lastModifiedDate ?? "").slice(0, 16).replace("T", " "), color: "#3AABFF" }))}
          extraSection={dashboard.onRefresh ? <div style={{ marginBottom: 24 }}><GhostButton isDark={isDark} label="Refresh counts from Salesforce" icon="refresh" onClick={dashboard.onRefresh} /></div> : undefined} />
      </div>
    );
  }

  /* ── Extra screen (page-specific) ── */
  if (view.kind === "extra") {
    const e = dashboard?.extras?.find(x => x.id === view.id);
    return (
      <div className="flex flex-col h-full overflow-hidden">
        <div style={{ padding: "10px 18px 0", display: "flex", alignItems: "center", gap: 8 }}>
          <GhostButton isDark={isDark} label="Back to dashboard" icon="arrow-left" onClick={goHome} />
          <span style={{ fontSize: 14, fontWeight: 800, color: t.heading }}>{e?.title}</span>
        </div>
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{e?.render()}</div>
      </div>
    );
  }
  if (view.kind === "dashboard") return null; // dashboard view without a dashboard config never happens

  const def = getBillingModule(view.moduleKey)!;
  const st = status(view.moduleKey);
  const canCreate = canCreateKey(view.moduleKey);
  const canDelete = !!dashboard && view.moduleKey.startsWith("um-") && !def.viewOnly;

  // Object tabs only in the classic (non-dashboard) layout.
  const tabs = !dashboard && moduleKeys.length > 1 && (
    <div role="tablist" aria-label="Objects" style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "10px 18px 0" }}>
      {moduleKeys.map(k => {
        const d = getBillingModule(k)!;
        const s = status(k);
        const active = view.moduleKey === k;
        return (
          <button key={k} role="tab" aria-selected={active} onClick={() => { setBack([]); setView({ kind: "list", moduleKey: k }); }}
            style={{ padding: "6px 12px", borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: "pointer", border: `1px solid ${active ? t.accent : t.border}`, background: active ? `${t.accent}18` : t.surface, color: active ? t.accent : s && !s.available ? t.dim : t.body }}>
            {d.label}{s?.recordCount !== null && s?.recordCount !== undefined ? ` · ${s.recordCount}` : s && !s.available ? " · n/a" : ""}
          </button>
        );
      })}
    </div>
  );

  const unavailable = st && !st.available;
  return (
    <div className="flex flex-col h-full overflow-hidden">
      {tabs}
      <div style={{ padding: "10px 18px 0", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {(dashboard || view.kind !== "list") && <GhostButton isDark={isDark} label="Back" icon="arrow-left" onClick={goBack} />}
        {dashboard && back.length > 0 && <GhostButton isDark={isDark} label="Dashboard" icon="layers" onClick={goHome} />}
        <span style={{ fontSize: 12, color: t.dim, flex: 1, minWidth: 200 }}>{def.description}</span>
        {!dashboard && view.kind === "list" && canCreate && <ToolbarButton isDark={isDark} label={`Create ${def.singular}`} icon="plus" primary onClick={() => go({ kind: "create", moduleKey: view.moduleKey, nonce: Date.now() })} />}
      </div>
      {unavailable && (
        <div style={{ padding: "10px 18px" }}>
          <Notice isDark={isDark} tone="warn">{def.label} aren&apos;t available in this org (looked for {st.candidatesTried.join(", ")}). {unavailableHint}</Notice>
        </div>
      )}
      {!unavailable && def.viewOnly && view.kind === "list" && (
        <div style={{ padding: "10px 18px 0" }}><Notice isDark={isDark} tone="info">{def.viewOnly}</Notice></div>
      )}
      {!unavailable && (
        <div key={`${view.kind}:${view.moduleKey}:${"id" in view ? view.id : ""}:${view.kind === "create" ? view.nonce : ""}`} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {view.kind === "list" && (
            <BillingHistory isDark={isDark} moduleKey={view.moduleKey}
              // Dashboard pages create from their Create card only — no second Create button on the history.
              canCreate={canCreate && !dashboard} canDelete={canDelete}
              onCreate={() => go({ kind: "create", moduleKey: view.moduleKey, nonce: Date.now() })}
              onOpen={id => go({ kind: "detail", moduleKey: view.moduleKey, id })}
              onEdit={def.viewOnly ? undefined : id => go({ kind: "edit", moduleKey: view.moduleKey, id })}
              onNavigate={navigate} />
          )}
          {view.kind === "create" && (
            <BillingCreateWorkspace isDark={isDark} moduleKey={view.moduleKey} initialPrompt={view.prompt} initialReferences={view.prefill}
              onCancel={goBack}
              onOpenRecord={(key, id) => navigate({ billing: { moduleKey: key, view: "detail", id } })}
              onOpenHistory={() => setView({ kind: "list", moduleKey: view.moduleKey })}
              onSwitchModule={(key, prompt) => { const k = toUsageModuleKey(key); if (moduleKeys.includes(k)) go({ kind: "create", moduleKey: k, nonce: Date.now(), prompt }); else onNavigate({ billing: { moduleKey: k, view: "create" } }); }} />
          )}
          {view.kind === "detail" && (
            <div className="flex flex-col h-full overflow-hidden">
              {detailActions && <div style={{ padding: "8px 18px 0", display: "flex", gap: 8, flexWrap: "wrap" }}>{detailActions(view.moduleKey, view.id)}</div>}
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <BillingRecordDetail isDark={isDark} moduleKey={view.moduleKey} recordId={view.id} onNavigate={navigate} onBack={goBack}
                  onEdit={def.viewOnly ? undefined : () => go({ kind: "edit", moduleKey: view.moduleKey, id: view.id })} />
              </div>
            </div>
          )}
          {view.kind === "edit" && (
            <BillingEditWorkspace isDark={isDark} moduleKey={view.moduleKey} recordId={view.id} onCancel={goBack}
              onSaved={id => setView({ kind: "detail", moduleKey: view.moduleKey, id })}
              onOpenRecord={(key, id) => navigate({ billing: { moduleKey: key, view: "detail", id } })}
              onEditRecord={(key, id) => navigate({ billing: { moduleKey: key, view: "edit", id } })}
              onCreateChild={(key, refs) => { const k = toUsageModuleKey(key); if (moduleKeys.includes(k)) go({ kind: "create", moduleKey: k, nonce: Date.now(), prefill: refs }); else onNavigate({ billing: { moduleKey: k, view: "create" } }); }} />
          )}
        </div>
      )}
    </div>
  );
}
