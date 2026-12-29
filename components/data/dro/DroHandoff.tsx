"use client";

import { useEffect, useRef, useState } from "react";
import { tokens, PrimaryButton, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, Modal, StatusPill, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import type { DroOrderRow, DroPlanDetail } from "@/lib/dro/types";
import { RequestStatus, announceSubmit, type SubmitResponse } from "./DroOrchestrate";
import { ReadinessPanel, VerificationView, useOrderReadiness, type VerifiedResponse } from "./DroFulfillmentCheck";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { AutoRoutedNotice, fmtDate } from "./droUi";
import { JsonPreviewSection } from "@/components/forms/RecordForm";


/**
 * FULFILLMENT (DRO) for one ACTIVATED order — used where an order is produced outside the DRO pages (Asset Lifecycle amendments,
 * renewals, cancellations). Reads the order's latest fulfillment request, lets the user send it to DRO (decompose + orchestrate, with
 * an explicit confirmation) and shows the plan's steps as Salesforce reports them. Nothing is assumed: every state is read back.
 */
export default function DroHandoff({ isDark, orderId, orderNumber, instanceUrl, actionLabel }: {
  isDark: boolean; orderId: string; orderNumber: string | null; instanceUrl?: string | null; actionLabel?: string;
}) {
  const t = tokens(isDark);
  const order = useBillingData<{ order: DroOrderRow | null }>("Read the order's fulfillment status", `/api/dro/orders?id=${orderId}`);
  const req = order.data?.order?.request ?? null;
  const planId = req?.planId ?? null;
  const plan = useBillingData<DroPlanDetail>("Read the fulfillment plan", planId ? `/api/dro/plans/${planId}` : null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [res, setRes] = useState<SubmitResponse | null>(null);
  const note = useRecordNotify();

  // Salesforce composes the plan asynchronously after SUBMITTED — re-read the order a few times until the plan appears.
  const polls = useRef(0);
  const reloadOrder = order.reload;
  const waiting = res?.mode !== "verified" && !!res?.result.success && !planId && !order.loading;
  useEffect(() => {
    if (!waiting || polls.current >= 8) return;
    const id = setTimeout(() => { polls.current += 1; reloadOrder(); }, 4000);
    return () => clearTimeout(id);
  }, [waiting, reloadOrder, order.data]);

  const active = !!req && !/^(Rejected|Superseded|Failed)$/i.test(req.status ?? "");
  const activated = /activ/i.test(order.data?.order?.status ?? "");
  const check = useOrderReadiness(activated && !active ? orderId : null);
  const blocked = !!check.data && (!check.data.readiness.ready || check.data.resubmit.action === "refuse");

  async function submit() {
    setConfirm(false); setBusy(true); setError(null); setRes(null); polls.current = 0;
    try {
      const r = await quoteApiPost<SubmitResponse>("Send to DRO", "/api/dro/orchestrate", { salesTransactionId: orderId, mode: "verified", confirm: true, fulfillmentAdapter: "StandardOrder" });
      setRes(r);
      order.reload();
      check.reload();
      announceSubmit(note, r, orderId, orderNumber);
    } catch (e) { setError(toErrorPanelData(e, "Sending the order to DRO failed")); note.error("Not submitted to DRO", `Order ${orderNumber ?? orderId}: ${e instanceof Error ? e.message : String(e)}`, [], "Dynamic Revenue Orchestrator"); }
    finally { setBusy(false); }
  }

  const refresh = () => { order.reload(); plan.reload(); };
  const link = (obj: string, id: string) => instanceUrl ? `${instanceUrl.replace(/\/$/, "")}/lightning/r/${obj}/${id}/view` : null;
  const steps = plan.data ? [...plan.data.steps].sort((a, b) => (a.actualStart ?? "~").localeCompare(b.actualStart ?? "~") || (a.name ?? "").localeCompare(b.name ?? "")) : [];

  return (
    <Panel isDark={isDark} title="Fulfillment (Dynamic Revenue Orchestrator)" icon="git-branch"
      right={<GhostButton isDark={isDark} label={order.loading || plan.loading ? "Reading…" : "Refresh"} icon="refresh" disabled={order.loading || plan.loading} onClick={refresh} />}>
      <div data-testid="dro-handoff" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {order.loading && !order.data && <LoadingRow isDark={isDark} label="Reading the order's fulfillment request…" />}
        {order.error && <ErrorPanel error={order.error} isDark={isDark} />}
        {order.data && !order.data.order && <Notice isDark={isDark} tone="warn">Salesforce doesn&apos;t return order {orderNumber ?? orderId}.</Notice>}
        {order.data?.order && (
          <>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", fontSize: 12.5, color: t.body }}>
              <span>Order <b>{order.data.order.orderNumber ?? orderId}</b> <StatusPill isDark={isDark} status={order.data.order.status} /></span>
              <RequestStatus isDark={isDark} request={req} />
              {req && link("SalesTransactionFulfillReq", req.id) && <a href={link("SalesTransactionFulfillReq", req.id)!} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: t.accent }}>Request {req.name ?? req.id} ↗</a>}
              {planId && link("FulfillmentPlan", planId) && <a href={link("FulfillmentPlan", planId)!} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: t.accent }}>Plan {plan.data?.plan.name ?? planId} ↗</a>}
            </div>
            {!activated && <Notice isDark={isDark} tone="info">DRO fulfils activated orders — activate the order first.</Notice>}
            {activated && !active && <ReadinessPanel isDark={isDark} check={check} />}
            {activated && !active && (
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <PrimaryButton isDark={isDark} label={busy ? "Sending and verifying…" : "Send to DRO"} icon="send" disabled={busy || blocked || check.loading} onClick={() => setConfirm(true)} />
                <span style={{ fontSize: 12, color: t.dim }}>Decomposes the order and builds a fulfillment plan from the scenarios that match each line&apos;s product and action{actionLabel ? ` (${actionLabel})` : ""}.</span>
              </div>
            )}
            {res?.mode === "verified" && res.verification && <VerificationView isDark={isDark} res={res as VerifiedResponse} />}
            {res && res.mode !== "verified" && (res.result.success
              ? <Notice isDark={isDark} tone="ok">Salesforce returned <b>{res.result.submitStatus}</b>. {planId ? "The fulfillment plan is below." : "Salesforce is composing the plan — this panel re-reads the order until it appears."}</Notice>
              : <Notice isDark={isDark} tone="error">Salesforce didn&apos;t accept the order: {res.result.errors?.join(" ") || res.result.submitStatus || "no details returned"}.</Notice>)}
            {error && <ErrorPanel error={error} isDark={isDark} />}
            {planId && plan.error && <ErrorPanel error={plan.error} isDark={isDark} />}
            <AutoRoutedNotice isDark={isDark} items={plan.data?.autoRouted} />
            {plan.data && (
              <>
                <div style={{ fontSize: 12.5, color: t.body }}>Plan <b>{plan.data.plan.name}</b> <StatusPill isDark={isDark} status={plan.data.plan.state} /> · {plan.data.progress.percent}% done · {plan.data.steps.length} step{plan.data.steps.length === 1 ? "" : "s"}</div>
                {steps.length === 0
                  ? <Notice isDark={isDark} tone="warn">The plan has no steps — no fulfillment scenario matched this order&apos;s products and action. Add one in Orchestration Plan Builder.</Notice>
                  : (
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                      <thead><tr>{["Step", "Type", "State", "Started", "Completed", "Message"].map(h => <th key={h} style={{ textAlign: "left", padding: "6px 8px", color: t.dim, borderBottom: `1px solid ${t.border}`, fontWeight: 700 }}>{h}</th>)}</tr></thead>
                      <tbody>{steps.map(s => (
                        <tr key={s.id}>
                          <td style={{ padding: "6px 8px", color: t.body }}>{s.name}</td>
                          <td style={{ padding: "6px 8px", color: t.dim }}>{s.stepType}</td>
                          <td style={{ padding: "6px 8px" }}><StatusPill isDark={isDark} status={s.state} /></td>
                          <td style={{ padding: "6px 8px", color: t.dim }}>{fmtDate(s.actualStart)}</td>
                          <td style={{ padding: "6px 8px", color: t.dim }}>{fmtDate(s.actualCompletion)}</td>
                          <td style={{ padding: "6px 8px", color: t.dim }}>{s.executionMessage ?? "—"}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  )}
                {steps.some(s => s.stepType === "ManualTask" && /InProgress/i.test(s.state ?? "")) && <Notice isDark={isDark} tone="info">A manual task is waiting for a person. Complete it in DRO → Plans &amp; Status Tracking (or the task in Salesforce); the plan then continues.</Notice>}
                {plan.data.request?.planExecutionStatus && !/Completed/i.test(plan.data.request.planExecutionStatus) && <span style={{ fontSize: 11.5, color: t.dim }}>Last read {fmtDate(new Date().toISOString())} — use Refresh to re-read.</span>}
              </>
            )}
          </>
        )}
      </div>
      {confirm && (
        <Modal isDark={isDark} tone="accent" title={`Send order ${orderNumber ?? orderId} to DRO?`}
          actions={<><GhostButton isDark={isDark} label="Cancel" onClick={() => setConfirm(false)} /><PrimaryButton isDark={isDark} label="Send to DRO" icon="send" onClick={submit} /></>}>
          <div style={{ fontSize: 12.5, color: t.body }}>Salesforce decomposes this order (when a line has decomposition rules), builds the fulfillment plan and starts running its steps — callouts go to your external systems. The app then reads back the fulfillment lines and plan steps to verify it.</div>
          <JsonPreviewSection isDark={isDark} data={{ request: "POST /api/dro/orchestrate", body: { salesTransactionId: orderId, mode: "verified", confirm: true, fulfillmentAdapter: "StandardOrder" } }} />
        </Modal>
      )}
    </Panel>
  );
}
