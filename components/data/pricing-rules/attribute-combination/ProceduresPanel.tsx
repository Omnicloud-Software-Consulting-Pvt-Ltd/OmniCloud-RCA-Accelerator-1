"use client";

import { useEffect, useState } from "react";
import { tokens, Section, PrimaryButton, GhostButton, Spinner, EmptyState } from "../shared";
import { StatusBadge, Table, Note, api, adjustmentLabel, conditionLabel, selectStyle } from "./ui";
import { ExpressionSetView, LookupTablesView, ValidationView, ChangeSummaryView, Simulator } from "./views";
import NativePublishPanel from "./NativePublishPanel";
import SalesforceProcedurePanel from "./SalesforceProcedurePanel";
import type { ProcedureSummary } from "@/lib/pricing-rules/attribute-combination/server/service";
import { CALCULATION_MODE_LABELS, type AttributeComboProcedure, type ValidationReport } from "@/lib/pricing-rules/attribute-combination/types";
import { useAbpcApi } from "./apiBase";


export default function ProceduresPanel({ isDark, selectedId, onSelect }: { isDark: boolean; selectedId: string | null; onSelect: (id: string | null) => void }) {
  const { base: BASE } = useAbpcApi();
  const t = tokens(isDark);
  const [list, setList] = useState<ProcedureSummary[] | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [proc, setProc] = useState<AttributeComboProcedure | null>(null);
  const [applications, setApplications] = useState(0);
  const [version, setVersion] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ message: string } | null>(null);
  const [activationIssues, setActivationIssues] = useState<ValidationReport | null>(null);

  // State is only set from async callbacks (react-hooks/set-state-in-effect); a nonce bump reloads.
  const [listNonce, setListNonce] = useState(0);
  const refreshList = () => setListNonce(n => n + 1);
  useEffect(() => {
    let cancelled = false;
    api<{ procedures: ProcedureSummary[]; storage: { warning: string | null } }>(`${BASE}/procedures`)
      .then(r => { if (!cancelled) { setList(r.procedures); setStorageWarning(r.storage.warning); } })
      .catch(e => { if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setList([]); } });
    return () => { cancelled = true; };
  }, [listNonce, BASE]);
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    api<{ procedure: AttributeComboProcedure; applications: number }>(`${BASE}/procedures/${selectedId}`)
      .then(r => { if (!cancelled) { setProc(r.procedure); setApplications(r.applications); setVersion(r.procedure.latestVersion); setConfirm(null); setActivationIssues(null); } })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [selectedId, BASE]);
  const loading = !!selectedId && proc?.id !== selectedId;

  const activate = async (replaceActive: boolean) => {
    if (!proc || version === null) return;
    setBusy("Activating"); setError(null); setConfirm(null); setActivationIssues(null);
    try {
      const r = await api<{ activated: boolean; needsConfirmation: boolean; message?: string; validation: ValidationReport; procedure?: AttributeComboProcedure }>(`${BASE}/procedures/${proc.id}/activate`, { body: { version, replaceActive } });
      if (r.needsConfirmation) setConfirm({ message: r.message ?? "" });
      else if (!r.activated) { setError(r.message ?? "Activation failed."); setActivationIssues(r.validation); }
      else { setProc(r.procedure!); refreshList(); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const deactivate = async () => {
    if (!proc) return;
    setBusy("Deactivating"); setError(null);
    try { const r = await api<{ procedure: AttributeComboProcedure }>(`${BASE}/procedures/${proc.id}/deactivate`, { body: {} }); setProc(r.procedure); refreshList(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };

  const v = proc?.versions.find(x => x.version === version) ?? null;
  const attrOptions = v ? [...new Map(v.rules.flatMap(r => r.conditions).filter(c => c.kind === "attribute").map(c => [c.kind === "attribute" ? c.attributeName : "", c] as const)).keys()].map(name => ({
    name, values: [...new Set(v.rules.flatMap(r => r.conditions).flatMap(c => (c.kind === "attribute" && c.attributeName === name ? c.values : [])))],
  })) : [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 16 }}>
      {storageWarning && <Note isDark={isDark} tone="warn">{storageWarning}</Note>}
      {error && <Note isDark={isDark} tone="error">{error}</Note>}
      {activationIssues && <ValidationView v={activationIssues} isDark={isDark} />}
      <Section title="Saved procedures" icon="list" isDark={isDark} right={<GhostButton label="Refresh" icon="refresh" isDark={isDark} onClick={refreshList} />}>
        {list === null ? <Spinner isDark={isDark} /> : list.length === 0 ? <EmptyState isDark={isDark} icon="layers" title="No procedures yet" hint="Create one from the Configure tab." /> : (
          <Table isDark={isDark} head={["Procedure", "Product", "Status", "Versions", "Rules", "Updated", ""]} rows={list.map(p => [
            <b key="n" style={{ color: t.heading }}>{p.name}</b>, p.productName, <StatusBadge key="s" status={p.status} isDark={isDark} label={p.status === "Active" ? `Active (v${p.activeVersion})` : p.status} />,
            `v${p.latestVersion}`, String(p.rules.length), new Date(p.updatedAt).toLocaleString(),
            <GhostButton key="o" label={selectedId === p.id ? "Opened" : "Open"} isDark={isDark} onClick={() => onSelect(p.id)} />,
          ])} />
        )}
      </Section>

      {(busy || loading) && <div style={{ fontSize: 12, color: t.dim, display: "flex", gap: 6, alignItems: "center" }}><Spinner isDark={isDark} size={13} /> {busy ?? "Loading"}…</div>}

      {proc && v && proc.id === selectedId && (
        <>
          <Section title={proc.name} icon="zap" isDark={isDark} right={<StatusBadge status={proc.status} isDark={isDark} label={proc.status === "Active" ? `Active (v${proc.activeVersion})` : proc.status} />}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: t.body }}>
                <span>Product: <b>{proc.productName}</b> ({proc.productCode ?? proc.productId})</span>
                <span>Created {new Date(proc.createdAt).toLocaleString()}{proc.createdBy ? ` by ${proc.createdBy}` : ""}</span>
                <span>Quote line applications: {applications}</span>
              </div>
              {proc.description && <div style={{ fontSize: 12.5, color: t.dim }}>{proc.description}</div>}
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <label style={{ fontSize: 12, color: t.body, display: "flex", gap: 6, alignItems: "center" }}>Version
                  <select value={version ?? ""} onChange={e => setVersion(Number(e.target.value))} style={selectStyle(isDark)}>
                    {[...proc.versions].reverse().map(x => <option key={x.version} value={x.version}>v{x.version}{x.version === proc.activeVersion && proc.status === "Active" ? " (active)" : ""} · {new Date(x.createdAt).toLocaleDateString()}</option>)}
                  </select>
                </label>
                {!(proc.status === "Active" && proc.activeVersion === version) && <PrimaryButton label={`Activate v${version}`} icon="zap" isDark={isDark} disabled={!!busy} onClick={() => activate(false)} />}
                {proc.status === "Active" && <GhostButton label="Deactivate" icon="x" danger isDark={isDark} disabled={!!busy} onClick={deactivate} />}
                {proc.status === "Active" && <a href="/data?module=quotes" style={{ fontSize: 12.5, color: t.accent, alignSelf: "center" }}>Price it on a quote (Quotes) →</a>}
              </div>
              {confirm && <Note isDark={isDark} tone="warn">{confirm.message}<div style={{ marginTop: 6 }}><PrimaryButton label="Deactivate it and activate this one" isDark={isDark} onClick={() => activate(true)} /></div></Note>}
              <div style={{ fontSize: 12, color: t.dim }}>Calculation: {CALCULATION_MODE_LABELS[v.calculationMode]}</div>
              <Table isDark={isDark} head={["Seq", "Conditions", "Adjustment", "Source text"]} rows={v.rules.map(r => [String(r.sequence), r.conditions.map(conditionLabel).join(` ${r.logic} `), adjustmentLabel(r.adjustment), r.sourceText ?? "—"])} />
            </div>
          </Section>
          {(proc.status === "Active" || proc.native) && (
            <Section title="Show in Salesforce Calculation Details" icon="zap" isDark={isDark} right={<StatusBadge status={proc.native ? (proc.native.version === proc.activeVersion ? "Active" : "Requires Attention") : "Pending"} label={proc.native ? `Published v${proc.native.version}` : "Not published"} isDark={isDark} />}>
              <NativePublishPanel isDark={isDark} proc={proc} onChanged={p => { setProc(p); refreshList(); }} />
            </Section>
          )}
          {(proc.status === "Active" || proc.salesforceProcedure) && (
            <Section title="Salesforce Pricing Procedure" icon="layers" isDark={isDark} right={<StatusBadge status={proc.salesforceProcedure?.active ? "Active" : proc.salesforceProcedure ? "Generated" : "Pending"} label={proc.salesforceProcedure ? `v${proc.salesforceProcedure.versionNumber}${proc.salesforceProcedure.active ? " active" : ""}` : "Not created"} isDark={isDark} />}>
              <SalesforceProcedurePanel isDark={isDark} proc={proc} onChanged={p => { setProc(p); refreshList(); }} />
            </Section>
          )}
          <Section title="Expression Set" icon="code" isDark={isDark} defaultOpen={false} right={<StatusBadge status={v.expressionSet.validationStatus} isDark={isDark} />}>
            <ExpressionSetView es={v.expressionSet} isDark={isDark} procedureName={proc.name} />
          </Section>
          <Section title={`Lookup Tables (${v.lookupTables.length})`} icon="table" isDark={isDark} defaultOpen={false}>
            <LookupTablesView tables={v.lookupTables} isDark={isDark} />
          </Section>
          <Section title="Validation and changes in this version" icon="check-circle" isDark={isDark} defaultOpen={false}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <ValidationView v={v.validation} isDark={isDark} />
              <ChangeSummaryView s={v.changeSummary} isDark={isDark} />
            </div>
          </Section>
          <Section title="Try this version" icon="activity" isDark={isDark} defaultOpen={false}>
            <Simulator isDark={isDark} procedureId={proc.id} version={v.version} attributes={attrOptions} basePrice={null} />
          </Section>
          <Section title={`Audit trail (${proc.audit.length})`} icon="clock" isDark={isDark} defaultOpen={false}>
            <Table isDark={isDark} head={["When", "Who", "Action", "Detail"]} rows={[...proc.audit].reverse().map(a => [new Date(a.at).toLocaleString(), a.by ?? "—", a.action, a.detail])} />
          </Section>
        </>
      )}
    </div>
  );
}
