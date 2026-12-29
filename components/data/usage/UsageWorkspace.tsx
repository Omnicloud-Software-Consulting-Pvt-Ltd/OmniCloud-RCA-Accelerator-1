"use client";

import { useCallback, useState } from "react";
import { ObjectWorkspace, type ActionDef } from "@/components/data/dashboardShell";
import { tokens, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import type { AppModuleLink } from "@/lib/billing/registry";
import type { BillingNavTarget } from "@/lib/billing/client";
import { USAGE_SECTIONS, isUsageSection, sectionForModule, toUsageModuleKey, type UsageSectionId } from "@/lib/usage/modules";
import type { UsageOverview } from "@/lib/usage/types";
import UsageModuleArea, { type UsageAreaView } from "./UsageModuleArea";
import UsageGuidedSetup from "./UsageGuidedSetup";
import UsageConsumption from "./UsageConsumption";

const ACCENTS = ["#00D4FF", "#3AABFF", "#60B8FF", "#7C83FF", "#E879F9", "#F59E0B", "#00C875", "#94A3B8", "#22D3EE", "#A78BFA"];

/** Home cards — one per Usage Management page. */
export const USAGE_HOME_CARDS: ActionDef[] = USAGE_SECTIONS.filter(s => s.id !== "home").map((s, i) => ({ id: s.id, title: s.label, desc: s.description, icon: s.icon, accent: ACCENTS[i % ACCENTS.length], workflow: s.id }));

type Nav = { section: UsageSectionId; area?: UsageAreaView | null; productId?: string | null; nonce: number };

/**
 * USAGE MANAGEMENT workspace — one shell for every Usage Management page (sidebar items open it at a section). Data is per connected
 * org through the request's own Salesforce session: objects, fields and picklists from describe, records via SOQL, creation through the
 * shared AI / manual engine, and validation / activation / traceability through Salesforce's Usage Management business APIs.
 */
export default function UsageWorkspace({ isDark, initialSection, onSectionChange, onOpenAppModule }: {
  isDark: boolean;
  initialSection?: string | null;
  onSectionChange?: (section: UsageSectionId) => void;
  onOpenAppModule: (module: AppModuleLink, recordId?: string) => void;
}) {
  const t = tokens(isDark);
  const [nav, setNav] = useState<Nav>({ section: isUsageSection(initialSection) ? initialSection : "home", nonce: 0 });
  const [fresh, setFresh] = useState(0);
  const overview = useBillingData<UsageOverview>("Load Usage Management", `/api/usage/overview${fresh ? `?fresh=1&n=${fresh}` : ""}`);
  const ov = overview.data;

  const open = useCallback((n: Omit<Nav, "nonce">) => { setNav({ ...n, nonce: Date.now() }); onSectionChange?.(n.section); }, [onSectionChange]);

  // Any record link from a usage page: another usage page, the usage product, or an existing app module.
  const navigate = useCallback((target: BillingNavTarget) => {
    if (target.billing) {
      const key = toUsageModuleKey(target.billing.moduleKey);
      const section = sectionForModule(key);
      const b = target.billing;
      const area: UsageAreaView = (b.view === "detail" || b.view === "edit") && b.id ? { kind: b.view, moduleKey: key, id: b.id } : b.view === "create" ? { kind: "create", moduleKey: key, nonce: Date.now() } : { kind: "list", moduleKey: key };
      // A non-usage record (e.g. a Billing Policy on a usage product) opens in the shared detail view of the current page.
      const host = section ?? (USAGE_SECTIONS.find(x => x.id === nav.section)?.modules.length ? nav.section : "products");
      open({ section: host, area });
      return;
    }
    if (target.product) { open({ section: "products", area: { kind: "detail", moduleKey: "um-usage-products", id: target.product.id } }); return; }
    if (target.app) onOpenAppModule(target.app.module, target.app.recordId);
  }, [open, onOpenAppModule, nav.section]);

  const section = USAGE_SECTIONS.find(s => s.id === nav.section)!;
  const available = ov?.modules.filter(m => m.available).length ?? null;

  if (nav.section === "home") {
    const count = (key: string) => ov?.modules.find(m => m.moduleKey === key)?.recordCount;
    const stat = (key: string) => (ov ? String(count(key) ?? "—") : "—");
    return (
      <div data-testid="usage-home" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <ObjectWorkspace isDark={isDark} subtitle="Usage products, resources, grants, policies, rates and consumption — created by AI prompt or form, validated and activated through Salesforce's Usage Management APIs."
          obj={{ id: "usage", label: "Usage Management", icon: "activity", groupLabel: "Revenue Cloud Core", color: "#00D4FF", actions: USAGE_HOME_CARDS,
            stats: [{ label: "Usage products", value: stat("um-usage-products") }, { label: "Usage resources", value: stat("um-usage-resources") }, { label: "Grants", value: stat("um-product-usage-grants") }, { label: "Rate card entries", value: stat("um-rate-card-entries") }] }}
          onLaunch={wf => { if (isUsageSection(wf)) open({ section: wf }); }}
          recentActivityLabel="Usage objects in this org"
          recentActivity={(ov?.modules ?? []).filter(m => m.available && m.lastModifiedDate).sort((a, b) => (b.lastModifiedDate ?? "").localeCompare(a.lastModifiedDate ?? "")).slice(0, 6).map(m => ({ type: "updated", item: m.sobjectLabel ?? m.moduleKey, meta: `${m.recordCount ?? "?"} records`, time: (m.lastModifiedDate ?? "").slice(0, 16).replace("T", " "), color: "#3AABFF" }))}
          extraSection={<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {overview.error && <ErrorPanel isDark={isDark} error={overview.error} />}
            {ov && <Notice isDark={isDark} tone="info">This org: {available} of {ov.modules.length} Usage Management objects available (API {ov.apiVersion}) · Usage Product Validation API <b>{ov.businessApis.validate}</b> · Activation API <b>{ov.businessApis.activate}</b> · Consumption trace <b>{ov.businessApis.trace}</b> (business APIs on {ov.businessApiVersion}).</Notice>}
            <div><GhostButton isDark={isDark} label="Refresh from Salesforce" icon="refresh" onClick={() => setFresh(n => n + 1)} /></div>
          </div>} />
      </div>
    );
  }

  return (
    <div data-testid={`usage-view-${nav.section}`} className="flex flex-col h-full overflow-hidden" style={{ background: t.bg }}>
      <nav aria-label="Breadcrumb" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "10px 18px", borderBottom: `1px solid ${t.border}` }}>
        <GhostButton isDark={isDark} label="Usage home" icon="arrow-left" onClick={() => open({ section: "home" })} />
        <span style={{ fontSize: 12, color: t.dim }}>Usage Management /</span>
        <h1 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: t.heading }}>{section.label}</h1>
        {nav.section !== "setup" && nav.section !== "consumption" && (
          <span style={{ marginLeft: "auto" }}><GhostButton isDark={isDark} label="Configure Usage Product" icon="sparkles" onClick={() => open({ section: "setup" })} /></span>
        )}
      </nav>
      {overview.error && <div style={{ padding: "8px 18px 0" }}><ErrorPanel isDark={isDark} error={overview.error} /></div>}
      <div key={nav.nonce} className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {nav.section === "setup" ? (
          <UsageGuidedSetup isDark={isDark} overview={ov} initialProductId={nav.productId ?? null} onNavigate={navigate} />
        ) : nav.section === "consumption" ? (
          <UsageConsumption isDark={isDark} overview={ov} onNavigate={navigate} reloadOverview={() => setFresh(n => n + 1)} />
        ) : (
          <UsageModuleArea isDark={isDark} moduleKeys={section.modules} initial={nav.area ?? null} statuses={ov?.modules ?? null} onNavigate={navigate}
            dashboard={{ title: section.label, icon: section.icon, subtitle: section.description, onRefresh: () => setFresh(n => n + 1) }}
            detailActions={(key, id) => key === "um-usage-products" ? (
              <GhostButton isDark={isDark} label="Configure, validate & activate" icon="sparkles" onClick={() => open({ section: "setup", productId: id })} />
            ) : null} />
        )}
      </div>
    </div>
  );
}
