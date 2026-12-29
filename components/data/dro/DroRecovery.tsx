"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, ErrorPanel, inputStyle } from "@/components/data/quotes/shared";
import { Modal } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { RECOVERY, type RecoveryAction } from "@/lib/dro/orchestration";
import { JsonPreviewSection, recordFormColors } from "@/components/forms/RecordForm";

type RecoverResponse = { action: RecoveryAction; before: string | null; requested: string; after: string | null; executionMessage: string | null; flowBefore?: string | null; flowAfter?: string | null };

/**
 * Operator recovery for one fulfillment step: the actions allowed for its current state (retry, skip, mark complete, hold, resume),
 * each behind a confirmation that says what will happen. After the update the step's state is READ BACK from Salesforce and shown —
 * DRO may already have moved it on (e.g. a retried callout running again or failing again).
 */
export default function RecoveryControls({ isDark, stepId, stepName, actions, onDone, stepType, flowDefinitionName }: { isDark: boolean; stepId: string; stepName: string | null; actions: RecoveryAction[]; onDone: () => void; stepType?: string | null; flowDefinitionName?: string | null }) {
  const t = tokens(isDark);
  const [pending, setPending] = useState<RecoveryAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [res, setRes] = useState<RecoverResponse | null>(null);
  const note = useRecordNotify();
  const [flow, setFlow] = useState(flowDefinitionName ?? "");
  const canFixFlow = stepType === "AutoTask";

  async function run(action: RecoveryAction) {
    setBusy(true); setPending(null); setError(null); setRes(null);
    try {
      const r = await quoteApiPost<RecoverResponse>(`${RECOVERY[action].label} step`, `/api/dro/steps/${stepId}/recover`, { action, confirm: true, ...(action === "retry" && canFixFlow && flow.trim() && flow.trim() !== (flowDefinitionName ?? "") ? { flowDefinitionName: flow.trim() } : {}) });
      setRes(r); onDone();
      const refs = [{ sobject: "FulfillmentStep", id: stepId, name: stepName ?? "Fulfillment step" }];
      if (r.after === r.requested) note.success(`Step ${RECOVERY[action].label.toLowerCase()} — done`, `${stepName ?? "The step"} is now ${r.after} in Salesforce (was ${r.before}).`, refs, "Dynamic Revenue Orchestrator");
      else note.warning(`Step ${RECOVERY[action].label.toLowerCase()} — check`, `${stepName ?? "The step"} was set to ${r.requested}; Salesforce now shows ${r.after ?? "unknown"}.`, refs, "Dynamic Revenue Orchestrator");
    }
    catch (e) { setError(toErrorPanelData(e, `${RECOVERY[action].label} failed`)); note.error(`${RECOVERY[action].label} failed`, `${stepName ?? "The step"}: ${e instanceof Error ? e.message : String(e)}`, [], "Dynamic Revenue Orchestrator"); }
    finally { setBusy(false); }
  }

  if (!actions.length) return <span style={{ fontSize: 11.5, color: t.dim }}>No operator action for this state.</span>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {actions.map(a => <GhostButton key={a} isDark={isDark} label={RECOVERY[a].label} icon={a === "retry" || a === "resume" ? "refresh" : a === "complete" ? "check" : a === "skip" ? "arrow-right" : "clock"} danger={a === "skip" || a === "complete"} disabled={busy} onClick={() => setPending(a)} />)}
      </div>
      {error && <ErrorPanel isDark={isDark} error={error} />}
      {res && (res.after === res.requested
        ? <Notice isDark={isDark} tone="ok">Salesforce now shows the step as <b>{res.after}</b> (was {res.before}).{res.flowBefore !== res.flowAfter ? ` Flow changed from ${res.flowBefore ?? "none"} to ${res.flowAfter}.` : ""}</Notice>
        : <Notice isDark={isDark} tone="warn">Set to {res.requested}; Salesforce now shows <b>{res.after ?? "unknown"}</b> (was {res.before}) — DRO has already acted on it.{res.executionMessage ? ` Message: ${res.executionMessage}` : ""}</Notice>)}
      {pending && (
        <Modal isDark={isDark} title={`${RECOVERY[pending].label}: ${stepName ?? "step"}?`} tone="warn" actions={<><GhostButton isDark={isDark} label="Cancel" onClick={() => setPending(null)} /><PrimaryButton isDark={isDark} label={RECOVERY[pending].label} onClick={() => run(pending)} /></>}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5, color: t.body }}>
            <span>{RECOVERY[pending].description}</span>
            <span style={{ color: t.warn }}>{RECOVERY[pending].confirm}</span>
            {pending === "retry" && canFixFlow && (
              <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11, fontWeight: 500, color: recordFormColors(isDark).label }}>Flow the step runs (API name) — correct it here if the failure was the flow
                <input aria-label="Flow to run on retry" value={flow} onChange={e => setFlow(e.target.value)} style={inputStyle(t)} />
              </label>
            )}
            <span style={{ color: t.dim }}>Sets the step&apos;s State to {RECOVERY[pending].to} in Salesforce{pending === "retry" && canFixFlow && flow.trim() !== (flowDefinitionName ?? "") ? ` and its flow to ${flow.trim()} (checked to be active first)` : ""}.</span>
            <JsonPreviewSection isDark={isDark} data={{ request: `POST /api/dro/steps/${stepId}/recover`, body: { action: pending, confirm: true, ...(pending === "retry" && canFixFlow && flow.trim() && flow.trim() !== (flowDefinitionName ?? "") ? { flowDefinitionName: flow.trim() } : {}) } }} />
          </div>
        </Modal>
      )}
    </div>
  );
}
