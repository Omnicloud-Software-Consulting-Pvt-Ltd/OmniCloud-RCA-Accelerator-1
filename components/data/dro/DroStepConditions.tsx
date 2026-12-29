"use client";

import { useState } from "react";
import { tokens, inputStyle, PrimaryButton, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, Modal, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { conditionProblems, describeCondition, type BlueprintCondition } from "@/lib/dro/blueprint";
import type { StepConditionRow, StepConditionsView } from "@/lib/dro/server/conditions";
import ConditionEditor from "./DroConditionEditor";
import { JsonPreviewSection } from "@/components/forms/RecordForm";

/**
 * STEP CONDITIONS — "run this step only when …" on EXISTING step definitions, in plain terms (the product / the order action, is / is
 * not, and / or). The app resolves product names, writes Salesforce's ExecuteOnConditionData and reads it back (Salesforce compiles it
 * into a rule). A false condition makes DRO skip the step; skipped steps don't block the steps after them.
 */
export default function DroStepConditions({ isDark, initialGroupId, initialStepId }: { isDark: boolean; initialGroupId?: string | null; initialStepId?: string | null }) {
  const t = tokens(isDark);
  const [groupId, setGroupId] = useState<string | null>(initialGroupId ?? null);
  const q = groupId ? `?groupId=${groupId}` : initialStepId ? `?stepId=${initialStepId}` : "";
  const view = useBillingData<StepConditionsView>("Load step conditions", `/api/dro/step-conditions${q}`);
  const v = view.data;
  const gid = groupId ?? v?.groupId ?? null;
  const [editing, setEditing] = useState<{ id: string; condition: BlueprintCondition | null } | null>(null);
  const [confirm, setConfirm] = useState<{ step: StepConditionRow; condition: BlueprintCondition | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [saved, setSaved] = useState<{ step: StepConditionRow; before: string | null; warnings?: string[] } | null>(null);
  const note = useRecordNotify();

  async function save() {
    if (!confirm) return;
    const c = confirm;
    setConfirm(null); setBusy(true); setError(null);
    try {
      const r = await quoteApiPost<{ step: StepConditionRow; before: string | null; warnings?: string[] }>("Save step condition", "/api/dro/step-conditions", { stepId: c.step.id, condition: c.condition, confirm: true });
      setSaved(r); setEditing(null);
      note.success("Step Condition Saved", `${r.step.name}: ${r.step.summary ? `runs only when ${r.step.summary}` : "always runs"} — read back from Salesforce.`, [], "Dynamic Revenue Orchestrator");
      view.reload();
    } catch (e) { setError(toErrorPanelData(e, "Saving the step condition failed")); }
    finally { setBusy(false); }
  }

  const row = { fontSize: 12.5, color: t.body } as const;
  return (
    <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
      <Notice isDark={isDark} tone="info">
        A <b>condition</b> makes a step run only for some order lines — e.g. <i>only when the product is DRO T1 TV Unit</i>, or <i>only when the order action is ADD</i>.
        When the condition is false, Salesforce <b>skips</b>{" "}the step (&ldquo;the associated condition returned False&rdquo;) and the steps after it carry on.
        Use the <b>fulfillment product</b> name for decomposed products. Conditions apply to orders submitted after you save.
      </Notice>
      {view.error && <ErrorPanel isDark={isDark} error={view.error} />}
      {error && <ErrorPanel isDark={isDark} error={error} />}
      <Panel isDark={isDark} title="Step definition group" icon="layers">
        <select aria-label="Step definition group" value={gid ?? ""} onChange={e => { setGroupId(e.target.value || null); setEditing(null); setSaved(null); }} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", minWidth: 280 }}>
          <option value="">Choose a group…</option>
          {(v?.groups ?? []).map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        {gid && v && <div style={{ fontSize: 11.5, color: t.dim, marginTop: 6 }}>Products whose scenarios run this group: {v.products.length ? v.products.join(", ") : "none"}.</div>}
      </Panel>
      {view.loading && !v && <LoadingRow isDark={isDark} label="Reading the group's steps and conditions…" />}
      {saved && <Notice isDark={isDark} tone="ok">Saved <b>{saved.step.name}</b>: {saved.step.summary ? <>runs only when <b>{saved.step.summary}</b></> : "always runs"} (was: {saved.before ?? "always runs"}). {saved.step.summary ? (saved.step.ruleId ? `Salesforce compiled it (rule ${saved.step.ruleId}).` : "Salesforce hasn't shown a compiled rule yet — re-open this page in a moment.") : ""}</Notice>}
      {saved?.warnings?.map((w, i) => <Notice key={i} isDark={isDark} tone="warn">{w}</Notice>)}
      {gid && v && (
        <datalist id="dro-condition-products">{v.products.map(p => <option key={p} value={p} />)}</datalist>
      )}
      {gid && v && (
        <Panel isDark={isDark} title={`Steps (${v.steps.length})`} icon="list">
          {!v.steps.length && <div style={row}>This group has no steps.</div>}
          {v.steps.map(s => {
            const open = editing?.id === s.id;
            const problems = open && editing!.condition ? conditionProblems(editing!.condition) : [];
            return (
              <div key={s.id} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px 0", borderBottom: `1px solid ${t.border}` }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b style={{ ...row, minWidth: 200 }}>{s.name}</b>
                  <span style={{ fontSize: 11.5, color: t.dim }}>{s.stepType}</span>
                  <span style={{ ...row, flex: 1 }}>{s.custom ? <span style={{ color: t.warn }}>Custom condition set in Salesforce{s.summary ? ` (${s.summary})` : ""} — replace or remove it here.</span> : s.summary ? <>Runs only when <b>{s.summary}</b></> : <span style={{ color: t.dim }}>Always runs</span>}</span>
                  {!open && <GhostButton isDark={isDark} label={s.condition || s.custom ? "Edit condition" : "Add condition"} icon="sliders" disabled={busy} onClick={() => { setSaved(null); setEditing({ id: s.id, condition: s.custom ? null : s.condition ?? { logic: "AND", rules: [{ field: "product", operator: "Equals", value: "" }] } }); }} />}
                  {!open && (s.condition || s.custom) && <GhostButton isDark={isDark} label="Remove condition" icon="trash" danger disabled={busy} onClick={() => setConfirm({ step: s, condition: null })} />}
                </div>
                {open && (
                  <div style={{ paddingLeft: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                    <ConditionEditor isDark={isDark} value={editing!.condition} onChange={c => setEditing({ id: s.id, condition: c })} productsListId="dro-condition-products" label={`${s.name} condition`} />
                    {problems.map((p, i) => <span key={i} style={{ fontSize: 11, color: t.error }}>{p}</span>)}
                    <div style={{ display: "flex", gap: 8 }}>
                      <PrimaryButton isDark={isDark} label="Save condition" icon="check" disabled={busy || problems.length > 0} onClick={() => setConfirm({ step: s, condition: editing!.condition })} />
                      <GhostButton isDark={isDark} label="Cancel" onClick={() => setEditing(null)} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </Panel>
      )}
      {confirm && (
        <Modal isDark={isDark} tone="warn" title="Save the step condition?"
          actions={<><GhostButton isDark={isDark} label="Cancel" onClick={() => setConfirm(null)} /><PrimaryButton isDark={isDark} label="Save" icon="check" onClick={save} /></>}>
          <div style={{ fontSize: 12.5, color: t.body }}>
            <b>{confirm.step.name}</b> will {confirm.condition ? <>run only when <b>{describeCondition(confirm.condition)}</b>; otherwise DRO skips it.</> : <>always run (the condition is removed).</>} This changes the step definition in Salesforce for orders submitted from now on.
          </div>
          <JsonPreviewSection isDark={isDark} data={{ request: "POST /api/dro/step-conditions", body: { stepId: confirm.step.id, condition: confirm.condition, confirm: true } }} />
        </Modal>
      )}
    </div>
  );
}
