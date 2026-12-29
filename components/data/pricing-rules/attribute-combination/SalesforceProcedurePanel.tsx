"use client";

import { useState } from "react";
import { tokens, GhostButton, Spinner } from "../shared";
import { Table, Note, api } from "./ui";
import { RecordPreviewScreen, RecordSuccessScreen, type ReviewCheck } from "@/components/forms/RecordReview";
import type { ProcedurePreview } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";
import type { AttributeComboProcedure } from "@/lib/pricing-rules/attribute-combination/types";
import type { Feature } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { useAbpcApi } from "./apiBase";


/**
 * This procedure's OWN Salesforce pricing procedure: steps chosen from the scenario (the org's default procedure is
 * only the reference for each step's configuration), created and activated in Salesforce, and testable on a quote.
 * "Review steps" opens the shared Preview Record screen; Create Record deploys; the Record Created screen follows.
 */
export default function SalesforceProcedurePanel({ isDark, proc, onChanged }: { isDark: boolean; proc: AttributeComboProcedure; onChanged: (p: AttributeComboProcedure) => void }) {
  const { base: BASE, shared } = useAbpcApi();
  const t = tokens(isDark);
  const [preview, setPreview] = useState<ProcedurePreview | null>(null);
  const [kinds, setKinds] = useState<Feature[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Result of the last deploy — shown on the Record Created screen. */
  const [created, setCreated] = useState<{ text: string; url: string | null } | null>(null);
  const sp = proc.salesforceProcedure ?? null;

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const load = (k: Feature[] | null) => run("Building the steps from the scenario", async () => {
    const p = await api<ProcedurePreview>(`${BASE}/procedures/${proc.id}/salesforce-procedure`, { body: k ? { features: k } : {} });
    setPreview(p); setKinds(p.features.filter(o => o.selected).map(o => o.feature)); setCreated(null);
  });
  const toggle = (k: Feature) => { const next = kinds?.includes(k) ? kinds.filter(x => x !== k) : [...(kinds ?? []), k]; void load(next); };
  const deploy = () => run("Creating the pricing procedure in Salesforce (this can take a minute)", async () => {
    const r = await api<{ procedure: AttributeComboProcedure; url: string | null; warnings: string[] }>(`${BASE}/procedures/${proc.id}/salesforce-procedure/deploy`, { body: shared ? { confirm: true, newVersion: !!sp } : { features: kinds, confirm: true } });
    onChanged(r.procedure); setPreview(null);
    const info = r.procedure.salesforceProcedure!;
    setCreated({ text: `Created ${info.label} v${info.versionNumber} in Salesforce${info.active ? " and activated it" : " (not active yet)"}. ${r.warnings.join(" ")}`, url: r.url });
  });

  /* ── Record Created ── */
  if (created && sp) {
    return (
      <div style={{ minHeight: 420, display: "flex", flexDirection: "column" }}>
        <RecordSuccessScreen
          isDark={isDark}
          objectLabel="Pricing Procedure"
          recordId={sp.expressionSetId}
          recordName={`${sp.label} v${sp.versionNumber}${sp.active ? " (active)" : ""}`}
          message={created.text}
          salesforceUrl={created.url}
          onReturn={() => setCreated(null)}
          returnLabel="Back to Procedure"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12, color: t.dim }}>Steps: {sp.steps.filter(s => Number.isInteger(s.sequence)).map(s => s.label).join(" → ")}</div>
          </div>
        </RecordSuccessScreen>
      </div>
    );
  }

  /* ── Preview Record ── */
  if (preview) {
    const checks: ReviewCheck[] = [
      ...preview.errors.map(n => ({ ok: false, text: n })),
      ...preview.notes.map(n => ({ ok: false, text: n })),
      ...(preview.errors.length ? [] : [{ ok: true, text: `${preview.steps.length} step(s) designed from the scenario.` }]),
      { ok: true, icon: "info", text: shared
        ? `${sp ? "Creates a new version of the reusable procedure (every product using it gets the new version)" : "Creates (first time) or reuses the reusable pricing procedure"} and activates it. The org's default pricing procedure isn't changed.`
        : `Creates ${sp ? "a new version of " : ""}this pricing procedure in Salesforce and activates it. The org's default pricing procedure isn't changed.` },
    ];
    return (
      <div style={{ minHeight: 520, display: "flex", flexDirection: "column" }}>
        <RecordPreviewScreen
          isDark={isDark}
          objectLabel="Pricing Procedure"
          recordName={preview.label}
          icon="layers"
          color="#00D4FF"
          fields={[
            { label: "Procedure Name", value: preview.label },
            { label: "API Name", value: preview.apiName },
            { label: "Version", value: String(preview.versionNumber) },
            { label: "Product", value: proc.productName },
            { label: "From App Procedure", value: `${proc.name}${proc.activeVersion ? ` (v${proc.activeVersion} active)` : ""}` },
            { label: "Steps", value: String(preview.steps.length) },
            { label: "Reference", value: preview.reference.label ?? preview.reference.apiName, span: 2 },
          ]}
          checks={checks}
          saving={busy === "Creating the pricing procedure in Salesforce (this can take a minute)"}
          error={error}
          disabled={preview.errors.length > 0 || !!busy}
          createLabel={sp ? "Create New Version" : "Create Record"}
          onBack={() => setPreview(null)}
          onCancel={() => setPreview(null)}
          onCreate={() => void deploy()}
          note="This is the preview of your pricing procedure — create it in Salesforce?"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {!shared && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ fontSize: 12.5, color: t.heading, fontWeight: 700 }}>What the scenario asks for</div>
                {preview.features.map(o => (
                  <label key={o.feature} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, color: t.body }}>
                    <input type="checkbox" checked={!!kinds?.includes(o.feature)} disabled={!!busy} onChange={() => toggle(o.feature)} />
                    <span><b>{o.title}</b>: {o.description}{o.reason ? <span style={{ color: t.dim }}> From the scenario: {o.reason}</span> : <span style={{ color: t.dim }}> Not asked for in the scenario.</span>}</span>
                  </label>
                ))}
              </div>
            )}
            {busy && busy !== "Creating the pricing procedure in Salesforce (this can take a minute)" && <div style={{ fontSize: 12, color: t.dim, display: "flex", gap: 6, alignItems: "center" }}><Spinner isDark={isDark} size={13} /> {busy}…</div>}
            <div style={{ fontSize: 12.5, color: t.heading, fontWeight: 700 }}>Designed steps</div>
            <Table isDark={isDark} head={["Seq", "Step", "Salesforce element", "Why"]} rows={preview.steps.map(s => [s.sequence, s.label, s.element, s.why])} />
            {preview.constants.length > 0 && <Table isDark={isDark} head={["Constant", "Value", "Used for"]} rows={preview.constants.map(c => [c.name, c.value, c.description])} />}
            <div style={{ fontSize: 11.5, color: t.dim }}>
              Each step is designed here. From the org&apos;s default procedure only Salesforce&apos;s element settings are read (lookup table and schedule Ids, element parameters).
              {preview.reference.url && <> Reference: <a href={preview.reference.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent }}>{preview.reference.label ?? preview.reference.apiName} ↗</a></>}
            </div>
          </div>
        </RecordPreviewScreen>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 12.5, color: t.body }}>
        {shared
          ? <>Every product in this card uses ONE Salesforce pricing procedure, the <b>Reusable Attribute Based Pricing Procedure</b>. It has no product filter: its attribute step applies each line&apos;s own product&apos;s attribute adjustments. It is created once and reused; the org&apos;s default procedure isn&apos;t changed.</>
          : <>Designs a pricing procedure of this procedure&apos;s own from the scenario (prompt, rules, product and its selling models) and creates it in Salesforce. Nothing is copied from the org&apos;s default procedure, and the default isn&apos;t changed.</>}
      </div>
      {sp && (
        <Note isDark={isDark} tone="ok">
          {sp.label} v{sp.versionNumber} ({sp.active ? "active" : "not active"}), created {new Date(sp.deployedAt).toLocaleString()} from procedure v{sp.fromVersion}.
          {sp.expressionSetId && " The link is in the Salesforce links table above."}
          <div style={{ marginTop: 4 }}>Steps: {sp.steps.filter(s => Number.isInteger(s.sequence)).map(s => s.label).join(" → ")}</div>
          <div style={{ marginTop: 4 }}>Salesforce&apos;s standard quote repricing still uses the org&apos;s default pricing procedure; test this one on a quote below.</div>
        </Note>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <GhostButton label={sp ? "Review steps for a new version" : "Review steps"} icon="list" isDark={isDark} disabled={!!busy} onClick={() => load(null)} />
      </div>
      {busy && <div style={{ fontSize: 12, color: t.dim, display: "flex", gap: 6, alignItems: "center" }}><Spinner isDark={isDark} size={13} /> {busy}…</div>}
      {error && <Note isDark={isDark} tone="error">{error}</Note>}
    </div>
  );
}
