"use client";

import { useEffect, useState } from "react";
import { Table, Note, api } from "../attribute-combination/ui";
import { RecordSection, RecordPrimaryButton, RecordOutlineButton, recordFormColors, recordInputStyle } from "@/components/forms/RecordForm";
import { BusyLine, CheckRow, ProcedureBadge } from "../attribute-combination/recordBits";
import type { RoutingStatus } from "@/lib/pricing-rules/formula-pricing/server/quoteRouting";
import type { CombinedPlan } from "@/lib/pricing-rules/formula-pricing/server/combinedProcedure";

const URL = "/api/pricing-rules/formula-pricing/routing";

/**
 * "Use on quotes": makes the saved formulas price REAL quotes. Builds a combined procedure (the org's default pricing
 * procedure + the formulas), routes quotes to it with a Salesforce Procedure Plan by the Quote "Pricing Procedure" field,
 * and sets up the org settings it needs. Every step reads its state from the org.
 */
export default function QuoteRoutingSection({ isDark, index, formulasDirty }: { isDark: boolean; index: number; formulasDirty: boolean }) {
  const c = recordFormColors(isDark);
  const [st, setSt] = useState<RoutingStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [label, setLabel] = useState("Combined Pricing");
  const [preview, setPreview] = useState<Omit<CombinedPlan, "xml"> | null>(null);
  const [confirmPlan, setConfirmPlan] = useState(false);
  const [confirmExclude, setConfirmExclude] = useState(false);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const load = () => run("Reading the quote pricing setup from Salesforce", async () => setSt(await api<RoutingStatus>(URL)));
  useEffect(() => {
    let off = false;
    api<RoutingStatus>(URL).then(s => { if (!off) setSt(s); }).catch(e => { if (!off) setError(e instanceof Error ? e.message : String(e)); });
    return () => { off = true; };
  }, []);

  const post = async <T,>(body: Record<string, unknown>) => api<T>(URL, { body });
  const activeCombined = st?.combined.filter(x => x.active) ?? [];
  const row = (ok: boolean | null, title: string, detail: React.ReactNode, action?: React.ReactNode) => (
    <div className="flex gap-3 items-start py-2" style={{ borderBottom: `1px solid ${isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.10)"}` }}>
      <span style={{ fontSize: 14, width: 18, color: ok ? "#10B981" : ok === false ? "#F59E0B" : c.dim }}>{ok ? "✓" : ok === false ? "!" : "…"}</span>
      <div className="flex-1 text-[12.5px]" style={{ color: c.text }}><b>{title}</b><div style={{ color: c.dim, marginTop: 2 }}>{detail}</div></div>
      {action}
    </div>
  );

  return (
    <RecordSection isDark={isDark} icon="git-branch" label="Use on quotes (saved Salesforce prices)" columns={0} index={index}
      right={st ? <ProcedureBadge tone={st.ready ? "ok" : "warn"} label={st.ready ? "Ready" : "Setup needed"} /> : null}
      description={<>Salesforce prices quotes with the org&apos;s default pricing procedure. To make the formulas price real quotes, this builds a <b>combined procedure</b> (your org&apos;s current default procedure, unchanged, plus the formulas) and a <b>Procedure Plan</b> that sends a quote to it when the quote&apos;s <b>Pricing Procedure</b> is set. Every other quote keeps the default procedure.</>}>
      <div className="flex flex-col gap-2">
        {!st ? <BusyLine isDark={isDark} label={busy ?? "Loading…"} /> : (
          <>
            {row(st.settings.orchestration === true, "1. Procedure Plan Orchestration for Pricing (org setting)",
              st.settings.orchestration === null ? "Couldn't be read from Salesforce (it needs Modify Metadata access). Check Setup → Revenue Settings." : st.settings.orchestration ? "On." : "Off. A Salesforce admin turns it on in Setup → Revenue Settings → Procedure Plan Orchestration for Pricing, then click Re-check.",
              <RecordOutlineButton isDark={isDark} label="Re-check" icon="refresh" disabled={!!busy} onClick={load} />)}
            {row(st.selector.ready, "2. Quote “Pricing Procedure” field",
              st.selector.ready ? `Quote.${st.selector.field.apiName} exists, you have access, and ${st.selector.contextDefinition} passes it to pricing (${st.selector.context.mapped.join(", ")}).`
                : `Creates Quote.${st.selector.field.apiName}, a permission set for it (assigned to you), and adds it to ${st.selector.contextDefinition}. Each change is validated in Salesforce first.`,
              !st.selector.ready && <RecordPrimaryButton isDark={isDark} label="Set up" icon="zap" disabled={!!busy} busy={busy === "Setting up the quote field"} busyLabel="Setting up…"
                onClick={() => run("Setting up the quote field", async () => { const r = await post<{ ok: boolean; status: RoutingStatus; reports: { step: string; checkOnly: boolean; success: boolean; problems: string[] }[] }>({ action: "setup-selector" }); setSt(r.status); setLog(r.reports.map(x => `${x.step}${x.checkOnly ? " (validation)" : ""}: ${x.success ? "OK" : x.problems.join("; ")}`)); })} />)}
            {row(activeCombined.some(x => x.upToDate) ? true : false, "3. Formula pricing procedure (default + formulas, one per org)",
              <>
                {st.combined.length ? st.combined.map(x => <div key={x.apiName}>{x.label} ({x.apiName}) v{x.versionNumber} — {x.active ? "active" : "not active"}{x.defaultChanged ? "; the default procedure changed since it was built — rebuild it" : ""}{x.formulasChanged ? "; the formulas changed since it was built — Preview and create it again" : ""}</div>) : "None yet."}
                <div className="flex gap-2 items-center mt-2 flex-wrap">
                  {/* The name is chosen once, when the org has no formula procedure yet; afterwards every change is a new version of it. */}
                  {!st.combined.length && <input value={label} onChange={e => setLabel(e.target.value)} style={{ ...recordInputStyle(isDark), maxWidth: 260 }} aria-label="Procedure name (first time only)" />}
                  <RecordOutlineButton isDark={isDark} label={st.combined.length ? "Preview next version" : "Preview"} icon="eye" disabled={!!busy || formulasDirty} onClick={() => run("Reading the default procedure", async () => setPreview(await post({ action: "preview-combined", ...(st.combined.length ? {} : { label }) })))} />
                </div>
                {formulasDirty && <div style={{ color: "#F59E0B" }}>Save the formulas first.</div>}
                {preview && (
                  <div className="mt-2 flex flex-col gap-2">
                    <div>Copies <b>{preview.default.apiName}</b> v{preview.default.activeVersion.number} ({preview.build.copiedSteps} steps, unchanged) and adds {preview.build.addedSteps.filter(a => !a.parent).length} formula groups after step {preview.build.insertAfter?.sequence} ({preview.build.insertAfter?.elements.join(", ")}), before the subscription and total steps. {preview.existing ? `New version ${preview.versionNumber} of ${preview.apiName}${preview.previousActive ? ` (replaces active v${preview.previousActive.number})` : ""}.` : `Creates ${preview.apiName} version ${preview.versionNumber}.`}</div>
                    <Table isDark={isDark} head={["Step", "Formula"]} rows={preview.build.addedSteps.filter(a => a.formula).map(a => [a.label, <code key={a.name}>{a.formula}</code>])} />
                    {preview.problems.map(p => <Note key={p} isDark={isDark} tone="error">{p}</Note>)}
                    <div><RecordPrimaryButton isDark={isDark} label={preview.existing ? "Validate & activate new version" : "Create procedure"} icon="check" disabled={!!busy || preview.problems.length > 0} busy={busy === "Creating the combined procedure"} busyLabel="Creating in Salesforce…"
                      onClick={() => run("Creating the combined procedure", async () => { const r = await post<{ status: RoutingStatus; active: boolean; verification: { ok: boolean; problems: string[] }; defaultUnchanged: boolean; plan: { apiName: string; versionNumber: number } }>({ action: "build-combined", confirm: true, ...(st.combined.length ? {} : { label }) }); setSt(r.status); setPreview(null); setLog([`${r.plan.apiName} v${r.plan.versionNumber}: ${r.active ? "active" : "NOT active"}; checked against the default: ${r.verification.ok ? "identical steps + formulas" : r.verification.problems.join("; ")}; default procedure unchanged: ${r.defaultUnchanged ? "yes" : "NO"}.`]); })} /></div>
                  </div>
                )}
              </>)}
            {row(!!st.plan.version?.active && st.planProblems.length === 0, "4. Quote pricing plan",
              <>
                {st.plan.ours && st.plan.options.length ? <Table isDark={isDark} head={["Priority", "Pricing procedure", "When"]} rows={st.plan.options.map(o => [o.priority, o.procedure, o.criteria.map(x => `${x.operator === "IsNull" ? "Pricing Procedure is blank" : `Pricing Procedure ${x.operator === "Equals" ? "=" : "≠"} ${x.value}`}`).join(o.criteria.length > 1 ? (o.criteriaLogic?.startsWith("1 OR") ? " or " : " and ") : "")])} /> : "No plan yet."}
                {st.plan.ours && <div>Version {st.plan.version?.active ? "active" : "inactive"}.</div>}
                {st.planProblems.filter(p => p !== "No quote pricing plan yet.").map(p => <div key={p} style={{ color: "#F59E0B" }}>{p}</div>)}
                {st.plan.otherQuotePlans.length > 0 && <div style={{ color: "#F59E0B" }}>This org already has a Quote plan ({st.plan.otherQuotePlans.join(", ")}); an admin adds the routing there.</div>}
                {activeCombined.length > 0 && (st.planProblems.length > 0 || !st.plan.version?.active) && (
                  <div className="mt-2 flex flex-col gap-2">
                    <CheckRow isDark={isDark} checked={confirmPlan} onChange={setConfirmPlan}>I understand the plan decides which pricing procedure prices each quote (formula quotes → combined procedure, all others → {st.defaultProcedure.apiName}).</CheckRow>
                    <div><RecordPrimaryButton isDark={isDark} label={st.plan.ours ? "Update plan" : "Create plan"} icon="check" disabled={!!busy || !confirmPlan} busy={busy === "Applying the plan"} busyLabel="Applying…"
                      onClick={() => run("Applying the plan", async () => { const r = await post<{ status: RoutingStatus; steps: string[]; problems: string[] }>({ action: "apply-plan", confirm: true }); setSt(r.status); setLog([...r.steps, ...r.problems.map(p => `Problem: ${p}`)]); setConfirmPlan(false); })} /></div>
                  </div>
                )}
              </>)}
            {row(st.settings.excludeDefault === true, "5. Exclude Default and Sales Transaction Type Pricing Procedures (org setting)",
              <>
                {st.settings.excludeDefault === null ? "Couldn't be read from Salesforce." : st.settings.excludeDefault ? "On: only the plan's procedures price quotes." : "Off: Salesforce runs the default procedure again after the plan, which overwrites formula prices."}
                {!st.settings.excludeDefault && st.plan.version?.active && st.planProblems.length === 0 && (
                  <div className="mt-2 flex flex-col gap-2">
                    <CheckRow isDark={isDark} checked={confirmExclude} onChange={setConfirmExclude}>I&apos;m an admin and understand this changes how every quote in the org is priced: the plan above decides the procedure. (Undo: turn it off in Setup → Revenue Settings.)</CheckRow>
                    <div><RecordPrimaryButton isDark={isDark} label="Turn on" icon="zap" disabled={!!busy || !confirmExclude} busy={busy === "Changing the org setting"} busyLabel="Changing…"
                      onClick={() => run("Changing the org setting", async () => { const r = await post<{ status: RoutingStatus; changed: boolean }>({ action: "exclude-default", value: true, confirm: true }); setSt(r.status); setConfirmExclude(false); setLog([`Exclude Default: ${r.status.settings.excludeDefault ? "on" : "off"}.`]); })} /></div>
                  </div>
                )}
              </>)}
          </>
        )}

        <BusyLine isDark={isDark} label={busy} />
        {error && <Note isDark={isDark} tone="error">{error}</Note>}
        {log.length > 0 && <Note isDark={isDark} tone="info">{log.map(l => <div key={l}>{l}</div>)}</Note>}
      </div>
    </RecordSection>
  );
}
