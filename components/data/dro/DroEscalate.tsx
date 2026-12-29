"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, ErrorPanel, inputStyle } from "@/components/data/quotes/shared";
import { Modal, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import type { EscalationResult, EscalationTarget } from "@/lib/dro/server/escalation";
import { JsonPreviewSection, recordFormColors } from "@/components/forms/RecordForm";

/**
 * ESCALATE a step in jeopardy (or failed): reassign it to a queue / user and/or notify (Chatter post @mentioning the assignee on the
 * order). Salesforce's jeopardy rules only flag late steps — they have no notify / reassign action, so the app provides it.
 */
export default function EscalateControls({ isDark, stepId, stepName, assignedTo, onDone }: { isDark: boolean; stepId: string; stepName: string | null; assignedTo: string | null; onDone: () => void }) {
  const t = tokens(isDark);
  const kit = recordFormColors(isDark);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [notify, setNotify] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [res, setRes] = useState<EscalationResult | null>(null);
  const targets = useBillingData<{ targets: EscalationTarget[] }>("Read queues and users", open ? `/api/dro/steps/${stepId}/escalate` : null);

  async function run() {
    setBusy(true); setError(null);
    try {
      const r = await quoteApiPost<EscalationResult>(`Escalate ${stepName ?? "step"}`, `/api/dro/steps/${stepId}/escalate`, { reassignTo: target || null, notify, note: note || null, confirm: true });
      setRes(r); setOpen(false); onDone();
    } catch (e) { setError(toErrorPanelData(e, "Escalation failed")); }
    finally { setBusy(false); }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div><GhostButton isDark={isDark} label="Escalate…" icon="alert" onClick={() => { setRes(null); setOpen(true); }} /></div>
      {error && <ErrorPanel isDark={isDark} error={error} />}
      {res && <Notice isDark={isDark} tone="ok">
        Escalated (read back from Salesforce): assigned to <b>{res.after?.assignedTo ?? "—"}</b> (was {res.before.assignedTo ?? "—"}){res.taskReassigned ? ", task reassigned" : ""}
        {res.notified ? <> · notified {res.notified.mentioned.length ? res.notified.mentioned.join(", ") : "(no one to mention)"} on the {res.notified.postedOn}</> : null}
        {res.notes.length ? <> · {res.notes.join(" ")}</> : null}
      </Notice>}
      {open && (
        <Modal isDark={isDark} tone="warn" title={`Escalate "${stepName ?? stepId}"`}
          actions={<><GhostButton label="Cancel" isDark={isDark} onClick={() => setOpen(false)} /><PrimaryButton isDark={isDark} label={busy ? "Escalating…" : "Escalate in Salesforce"} icon="send" onClick={() => void run()} /></>}>
          <div style={{ fontSize: 12.5, color: t.body }}>Currently assigned to <b>{assignedTo ?? "nobody"}</b>. Salesforce&apos;s jeopardy rules only flag late steps; this reassigns and / or notifies.</div>
          <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11, fontWeight: 500, color: kit.label }}>Reassign to (queue or user — leave empty to only notify)
            <input aria-label="Reassign to" list={`esc-${stepId}`} value={target} onChange={e => setTarget(e.target.value)} placeholder="e.g. DRO Fulfilment Queue" style={inputStyle(t)} />
            <datalist id={`esc-${stepId}`}>{(targets.data?.targets ?? []).map(x => <option key={x.id} value={x.name}>{x.kind === "queue" ? "Queue" : "User"}</option>)}</datalist>
          </label>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, color: t.body }}>
            <input type="checkbox" aria-label="Notify" checked={notify} onChange={e => setNotify(e.target.checked)} /> Notify — Chatter post on the order @mentioning the {target ? "new assignee (or the queue's members)" : "current assignee"}
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11, fontWeight: 500, color: kit.label }}>Note (optional)
            <input aria-label="Escalation note" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Customer waiting since Monday" style={inputStyle(t)} />
          </label>
          <JsonPreviewSection isDark={isDark} data={{ request: `POST /api/dro/steps/${stepId}/escalate`, body: { reassignTo: target || null, notify, note: note || null, confirm: true } }} />
        </Modal>
      )}
    </div>
  );
}
