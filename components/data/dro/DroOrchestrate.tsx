"use client";

import { useEffect, useRef, useState } from "react";
import { tokens, inputStyle, PrimaryButton, GhostButton, ErrorPanel, CodeBlock } from "@/components/data/quotes/shared";
import { Panel, Modal, StatusPill, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { FULFILLMENT_ADAPTERS, FULFILLMENT_PRIORITIES, INTAKE_TYPES, PRIORITY_LIMIT_ACTIONS, type DroSubmitResult } from "@/lib/dro/orchestration";
import type { DroOrderRow, DroOverview, DroRequestInfo } from "@/lib/dro/types";
import { fmtDate } from "./droUi";
import { ReadinessPanel, VerificationView, useOrderReadiness, type VerifiedResponse } from "./DroFulfillmentCheck";

type RawResponse = { result: DroSubmitResult & { apiVersion: string; action: string }; order: DroOrderRow | null };
export type SubmitResponse = RawResponse & Partial<VerifiedResponse>;
type UiMode = "verified" | "decompose";

/** Pop-up for a Submit to orchestration result: Salesforce's own status; records only with real Ids. */
export function announceSubmit(note: ReturnType<typeof useRecordNotify>, r: SubmitResponse, orderId: string, orderNumber: string | null) {
  const label = `Order ${orderNumber ?? orderId}`;
  const refs = [
    { sobject: "Order", id: orderId, name: label },
    { sobject: "SalesTransactionFulfillReq", id: r.order?.request?.id ?? null, name: r.order?.request?.name ? `Fulfillment request ${r.order.request.name}` : "Fulfillment request" },
    { sobject: "FulfillmentPlan", id: r.result.fulfillmentPlanId ?? r.order?.request?.planId ?? null, name: "Fulfillment plan" },
  ];
  if (r.mode === "verified" && r.verification) {
    const v = r.verification;
    const planRef = { sobject: "FulfillmentPlan", id: r.actual?.request?.planId ?? null, name: "Fulfillment plan" };
    const reqRef = { sobject: "SalesTransactionFulfillReq", id: r.actual?.request?.id ?? null, name: r.actual?.request?.name ? `Fulfillment request ${r.actual.request.name}` : "Fulfillment request" };
    if (v.outcome === "complete") note.success("Order Fulfillment Verified", `${label}: ${r.actual?.fulfillmentLines.length ?? 0} fulfillment line(s) and a plan with ${r.actual?.stepCount ?? 0} step(s) read back from Salesforce.`, [refs[0], reqRef, planRef], "Dynamic Revenue Orchestrator");
    else note.error(v.outcome === "failed" ? "DRO Submission Failed" : "Fulfillment Incomplete", `${label}: ${v.outcome === "failed" ? (r.result.errors.join(" ") || r.result.submitStatus || "Salesforce rejected it") : `missing ${v.missing.join(", ")}`}`, [refs[0], reqRef, planRef], "Dynamic Revenue Orchestrator");
    return;
  }
  const decomposeOnly = /decompose/i.test(r.result.action ?? "");
  if (r.result.success) note.success(decomposeOnly ? "Order Decomposed" : "Order Sent to DRO", decomposeOnly
    ? `${label}: Salesforce returned ${r.result.submitStatus}. Fulfillment orders and lines are created from your decomposition rules — now run Decompose + orchestrate to build and run the plan.`
    : `${label}: Salesforce returned ${r.result.submitStatus}. Check the plan — Salesforce reports success even when a plan has no steps.`, decomposeOnly ? refs.slice(0, 2) : refs, "Dynamic Revenue Orchestrator");
  else note.error("Not Accepted by DRO", `${label}: ${r.result.errors.join(" ") || r.result.submitStatus || "Salesforce returned no details"}`, refs.slice(0, 1), "Dynamic Revenue Orchestrator");
}

export function RequestStatus({ isDark, request }: { isDark: boolean; request: DroRequestInfo | null }) {
  const t = tokens(isDark);
  if (!request) return <span style={{ fontSize: 12, color: t.dim }}>Not submitted to DRO</span>;
  const item = (label: string, v: string | null) => v ? <span style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 11, color: t.dim }}>{label} <StatusPill isDark={isDark} status={v} /></span> : null;
  return (
    <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {item("Request", request.status)}{item("Decomposition", request.decompositionStatus)}{item("Plan built", request.planCompositionStatus)}{item("Assetization", request.assetizationStatus)}
      {request.planExecutionStatus && <span style={{ fontSize: 11, color: t.dim }}>Execution: {request.planExecutionStatus}</span>}
    </span>
  );
}

/**
 * SUBMIT TO ORCHESTRATION — pick an order, choose decompose-only or decompose + orchestrate and the intake options, confirm, and the
 * app calls Salesforce's decomposeSalesTransaction / orchestrateSalesTransaction action with your session. Salesforce's response and
 * the order's fulfillment request (read back) are shown as-is; success is never assumed.
 */
export default function DroOrchestrate({ isDark, overview, onOpenPlan }: { isDark: boolean; overview: DroOverview | null; onOpenPlan: (planId: string) => void }) {
  const t = tokens(isDark);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const orders = useBillingData<{ orders: DroOrderRow[] }>("Read orders", `/api/dro/orders${search ? `?q=${encodeURIComponent(search)}` : ""}`);
  const [picked, setPicked] = useState<DroOrderRow | null>(null);
  const [mode, setMode] = useState<UiMode>("verified");
  const [adapter, setAdapter] = useState<string>("StandardOrder");
  const [priority, setPriority] = useState<string>("");
  const [intake, setIntake] = useState<string>("");
  const [limitAction, setLimitAction] = useState<string>("");
  const [allowOverride, setAllowOverride] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [res, setRes] = useState<SubmitResponse | null>(null);
  const note = useRecordNotify();

  // The picked order as last read: the list row (re-read after every submit/refresh) is never older than the pick itself.
  const shown = (picked && orders.data?.orders.find(o => o.id === picked.id)) || picked;
  // Salesforce processes a SUBMITTED request asynchronously — re-read the order a few times until its plan appears.
  const polls = useRef(0);
  const reload = orders.reload;
  const waitingForPlan = res?.mode !== "verified" && !!res?.result.success && !shown?.request?.planId && !orders.loading;
  const check = useOrderReadiness(picked?.id ?? null);
  const blocked = mode === "verified" && !!check.data && (!check.data.readiness.ready || check.data.resubmit.action === "refuse");
  useEffect(() => {
    if (!waitingForPlan || polls.current >= 6) return;
    const id = setTimeout(() => { polls.current += 1; reload(); }, 4000);
    return () => clearTimeout(id);
  }, [waitingForPlan, reload, orders.data]);

  const actionState = !overview ? "unknown" : mode === "decompose" ? overview.actions.decompose
    : overview.actions.orchestrate === "unavailable" || overview.actions.decompose === "unavailable" ? "unavailable" : "available";
  const already = mode === "decompose" && shown?.request && !/^(Rejected|Superseded)$/i.test(shown.request.status ?? "");

  async function submit() {
    if (!picked) return;
    setBusy(true); setConfirm(false); setError(null); setRes(null); polls.current = 0;
    try {
      const r = await quoteApiPost<SubmitResponse>("Submit to orchestration", "/api/dro/orchestrate", {
        salesTransactionId: picked.id, mode, confirm: true, fulfillmentAdapter: adapter,
        fulfillmentPriority: priority || null, intakeRequestType: intake || null, priorityLimitAction: limitAction || null, allowOverrideOfPointOfNoReturn: allowOverride || null,
      });
      setRes(r);
      if (r.order) setPicked(r.order);
      orders.reload();
      check.reload();
      announceSubmit(note, r, picked.id, picked.orderNumber);
    } catch (e) { setError(toErrorPanelData(e, "Submitting to orchestration failed")); note.error("Not submitted to DRO", `Order ${picked.orderNumber ?? picked.id}: ${e instanceof Error ? e.message : String(e)}`, [], "Dynamic Revenue Orchestrator"); }
    finally { setBusy(false); }
  }

  const sel = (label: string, value: string, set: (v: string) => void, values: readonly string[], empty: string | null) => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5, color: t.dim }}>{label}
      <select aria-label={label} value={value} onChange={e => set(e.target.value)} style={{ ...inputStyle(t), padding: "6px 8px" }}>
        {empty !== null && <option value="">{empty}</option>}
        {values.map(v => <option key={v} value={v}>{v}</option>)}
      </select>
    </label>
  );

  return (
    <div className="space-y-3" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 18px 28px" }}>
      <Notice isDark={isDark} tone="info">An order goes through DRO in two parts: <b>decomposition</b> (commercial lines → fulfillment orders and lines, using your decomposition rules) and <b>orchestration</b> (a fulfillment plan of steps from the scenarios that match each line&apos;s product and action). Salesforce&apos;s orchestrate action alone never decomposes and still reports success with an empty plan, so <b>Decompose + orchestrate</b> here first checks every line, runs decomposition when a line has rules, then orchestration, and reads back the fulfillment lines and plan steps before reporting success.</Notice>
      <Panel isDark={isDark} title="1 · Pick an order" icon="shopping-cart">
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input aria-label="Search orders" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Enter") setSearch(q.trim()); }} placeholder="Order number or account name" style={{ ...inputStyle(t), flex: 1 }} />
          <GhostButton isDark={isDark} label="Search" icon="search" onClick={() => setSearch(q.trim())} />
        </div>
        {orders.error && <ErrorPanel isDark={isDark} error={orders.error} />}
        {orders.loading && !orders.data && <LoadingRow isDark={isDark} label="Reading orders…" />}
        {orders.data && (orders.data.orders.length === 0 ? <div style={{ fontSize: 12.5, color: t.dim }}>No orders found.</div> : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 300, overflowY: "auto" }}>
            {orders.data.orders.map(o => (
              <button key={o.id} onClick={() => { setPicked(o); setRes(null); setError(null); }} style={{ display: "grid", gridTemplateColumns: "minmax(90px,120px) minmax(120px,1fr) minmax(80px,110px) 2fr", gap: 10, alignItems: "center", textAlign: "left", padding: "7px 10px", borderRadius: 10, cursor: "pointer", fontSize: 12.5,
                border: `1px solid ${picked?.id === o.id ? t.accent : t.border}`, background: picked?.id === o.id ? `${t.accent}12` : t.surface, color: t.body }}>
                <b style={{ color: t.heading }}>{o.orderNumber ?? o.id}</b>
                <span>{o.account ?? "—"}</span>
                <StatusPill isDark={isDark} status={o.status} />
                <RequestStatus isDark={isDark} request={o.request} />
              </button>
            ))}
          </div>
        ))}
      </Panel>

      {picked && (
        <Panel isDark={isDark} title={`2 · Submit order ${picked.orderNumber ?? picked.id}`} icon="send">
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12.5, color: t.body, alignItems: "center" }}>
              <span>Status <StatusPill isDark={isDark} status={shown!.status} /></span>
              <span>Activated {fmtDate(shown!.activatedDate)}</span>
              <RequestStatus isDark={isDark} request={shown!.request} />
              {shown!.request?.planId && <GhostButton isDark={isDark} label="Track plan" icon="activity" onClick={() => onOpenPlan(shown!.request!.planId!)} />}
              <GhostButton isDark={isDark} label={orders.loading ? "Reading…" : "Refresh status"} icon="refresh" disabled={orders.loading} onClick={reload} />
            </div>
            {shown!.status && !/activ/i.test(shown!.status) && <Notice isDark={isDark} tone="warn">This order is <b>{shown!.status}</b>. DRO normally orchestrates activated orders; Salesforce decides and will say if it rejects it.</Notice>}
            {already && !res && <Notice isDark={isDark} tone="warn">This order already has a fulfillment request ({shown!.request!.status}). Submitting again creates a new request that may supersede it.</Notice>}
            <div role="radiogroup" aria-label="What to run" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {([["verified", "Decompose + orchestrate", "Checks readiness, decomposes (when a line has rules), orchestrates, then verifies the fulfillment lines and plan steps in Salesforce."], ["decompose", "Decompose only", "Builds fulfillment orders and lines only — no plan is executed. Use it to check your decomposition rules."]] as const).map(([m, label, desc]) => (
                <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)} style={{ flex: "1 1 240px", textAlign: "left", padding: 10, borderRadius: 10, cursor: "pointer", border: `1px solid ${mode === m ? t.accent : t.border}`, background: mode === m ? `${t.accent}12` : t.surface, color: t.body }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading }}>{label}</div><div style={{ fontSize: 11.5, color: t.dim }}>{desc}</div>
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {sel("Fulfillment adapter", adapter, setAdapter, FULFILLMENT_ADAPTERS, null)}
              {sel("Priority", priority, setPriority, FULFILLMENT_PRIORITIES, "Salesforce default")}
              {sel("Intake", intake, setIntake, INTAKE_TYPES, "Salesforce default")}
              {sel("At priority limit", limitAction, setLimitAction, PRIORITY_LIMIT_ACTIONS, "Salesforce default")}
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: t.body, alignSelf: "flex-end" }}><input type="checkbox" checked={allowOverride} onChange={e => setAllowOverride(e.target.checked)} /> Allow override of point of no return</label>
            </div>
            {actionState === "unavailable" && <Notice isDark={isDark} tone="error">This org doesn&apos;t expose the Orchestrate / Decompose Sales Transaction actions — Dynamic Revenue Orchestrator may not be enabled.</Notice>}
            {mode === "verified" && <ReadinessPanel isDark={isDark} check={check} />}
            <div><PrimaryButton isDark={isDark} label={busy ? (mode === "verified" ? "Submitting and verifying… (up to 3 min)" : "Submitting…") : mode === "verified" ? "Submit to orchestration" : "Run decomposition"} icon="send" disabled={busy || actionState === "unavailable" || blocked || (mode === "verified" && check.loading)} onClick={() => setConfirm(true)} /></div>
            {error && <ErrorPanel isDark={isDark} error={error} />}
            {res?.mode === "verified" && res.verification && <><VerificationView isDark={isDark} res={res as VerifiedResponse} onOpenPlan={onOpenPlan} /><CodeBlock isDark={isDark} data={{ stages: res.stages?.map(st => ({ stage: st.id, skipped: st.skipped, action: st.result?.action, apiVersion: st.result?.apiVersion, response: st.result?.raw })) }} label="Salesforce responses" /></>}
            {res && res.mode !== "verified" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {res.result.success
                  ? <Notice isDark={isDark} tone="ok">Salesforce returned <b>{res.result.submitStatus}</b>{res.result.requestId ? ` (request ${res.result.requestId})` : ""}{res.result.resolvedPriority ? ` · priority ${res.result.resolvedPriority}` : ""}. {res.result.fulfillmentPlanId ? "A fulfillment plan was composed." : (shown?.request?.planId ? "Salesforce has composed the fulfillment plan — use Track plan." : "Processing continues asynchronously in Salesforce — this page re-reads the order until the plan appears.")}</Notice>
                  : <Notice isDark={isDark} tone="error">Salesforce returned {res.result.submitStatus ?? `HTTP ${res.result.httpStatus}`}{res.result.errorCode ? ` (${res.result.errorCode})` : ""}: {res.result.errors.join(" · ") || "no further detail."}</Notice>}
                {res.result.fulfillmentPlanId && <div><PrimaryButton isDark={isDark} label="Track the plan" icon="activity" onClick={() => onOpenPlan(res.result.fulfillmentPlanId!)} /></div>}
                <CodeBlock isDark={isDark} data={{ action: res.result.action, apiVersion: res.result.apiVersion, response: res.result.raw }} label="Salesforce response" />
              </div>
            )}
          </div>
        </Panel>
      )}

      {confirm && picked && (
        <Modal isDark={isDark} title={mode === "verified" ? "Submit this order to orchestration?" : "Run decomposition for this order?"} tone="warn" actions={<><GhostButton isDark={isDark} label="Cancel" onClick={() => setConfirm(false)} /><PrimaryButton isDark={isDark} label="Submit" icon="send" onClick={submit} /></>}>
          <div style={{ fontSize: 12.5, color: t.body }}>Order <b>{picked.orderNumber}</b> ({picked.account ?? "no account"}). {mode === "verified" ? `${check.data?.readiness.decomposes ? "Salesforce decomposes the order first, then" : "Salesforce"} builds the fulfillment plan and starts running its steps — callouts go to your external systems. The app then reads everything back to verify it.` : "DRO will create fulfillment orders and lines; no steps run."}</div>
        </Modal>
      )}
    </div>
  );
}
