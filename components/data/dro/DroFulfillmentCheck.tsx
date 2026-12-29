"use client";

import { tokens, GhostButton, ErrorPanel } from "@/components/data/quotes/shared";
import { Panel, StatusPill, LoadingRow, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import type { ActualFulfillment, Readiness, Verification, resubmitDecision } from "@/lib/dro/fulfillmentCheck";
import type { DroSubmitResult } from "@/lib/dro/orchestration";

export type ReadinessResponse = { readiness: Readiness; request: ActualFulfillment["request"]; resubmit: ReturnType<typeof resubmitDecision>; actual: ActualFulfillment };
export type VerifiedResponse = {
  mode: "verified"; readiness: Readiness; actual: ActualFulfillment; verification: Verification;
  stages: { id: "decompose" | "orchestrate"; result: (DroSubmitResult & { apiVersion: string; action: string }) | null; skipped: string | null; requestAfter: ActualFulfillment["request"] }[];
};

/** Read-only check of one order: what each line will do in DRO and what would make fulfillment incomplete. */
export function useOrderReadiness(orderId: string | null) {
  return useBillingData<ReadinessResponse>("Check DRO readiness", orderId && orderId.startsWith("801") ? `/api/dro/readiness?orderId=${orderId}` : null);
}

export function ReadinessPanel({ isDark, check }: { isDark: boolean; check: ReturnType<typeof useOrderReadiness> }) {
  const t = tokens(isDark);
  const d = check.data;
  return (
    <Panel isDark={isDark} title="Fulfillment readiness (read from Salesforce)" icon="shield">
      {check.error && <ErrorPanel isDark={isDark} error={check.error} />}
      {check.loading && !d && <LoadingRow isDark={isDark} label="Checking decomposition rules, fulfillment products and scenarios…" />}
      {d && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {d.readiness.lines.length === 0 && <Notice isDark={isDark} tone="error">The order has no order products.</Notice>}
          {d.readiness.ready
            ? <Notice isDark={isDark} tone="ok">Every order line produces fulfillment work: {d.readiness.decomposes ? <>decomposition creates <b>{d.readiness.expectedFulfillmentLines.length}</b> fulfillment line(s), then </> : null}scenarios with steps match{d.readiness.warnings ? ` (${d.readiness.warnings} warning${d.readiness.warnings > 1 ? "s" : ""})` : ""}.</Notice>
            : <Notice isDark={isDark} tone="error"><b>{d.readiness.errors} problem{d.readiness.errors > 1 ? "s" : ""}</b> would make this order fulfil incompletely — Salesforce would still report success with an empty or partial plan. Fix them before submitting.</Notice>}
          {d.resubmit.action !== "submit" && <Notice isDark={isDark} tone={d.resubmit.action === "refuse" ? "warn" : "info"}>{d.resubmit.reason}</Notice>}
          {d.readiness.lines.map(l => (
            <div key={l.orderItemId} style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: "8px 10px", fontSize: 12.5, color: t.body }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <b style={{ color: t.heading }}>{l.productName ?? l.productId}</b>
                <StatusPill isDark={isDark} status={l.action ?? "No action"} />
                <span style={{ color: t.dim }}>{l.path === "decompose" ? `decomposes into ${l.rules.length} fulfillment product${l.rules.length > 1 ? "s" : ""}` : "orchestrated directly (no decomposition rules)"}</span>
              </div>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {l.targets.map(tg => (
                  <li key={tg.productId}>
                    {tg.productName ?? tg.productId} → {tg.scenarios.length ? tg.scenarios.map(sc => `${sc.name ?? sc.id} (${sc.groupName ?? "no group"}, ${sc.stepCount} step${sc.stepCount === 1 ? "" : "s"})`).join("; ") : <span style={{ color: t.error }}>no scenario</span>}
                  </li>
                ))}
              </ul>
              {l.findings.map((f, i) => <div key={i} style={{ marginTop: 4, color: f.severity === "error" ? t.error : t.warn }}>{f.severity === "error" ? "✖" : "⚠"} {f.message}</div>)}
            </div>
          ))}
          {(d.actual.request || d.actual.fulfillmentLines.length > 0) && (
            <div style={{ fontSize: 12, color: t.dim }}>
              Already in Salesforce: request {d.actual.request?.name ?? "—"} ({d.actual.request?.status ?? "—"}, decomposition {d.actual.request?.decompositionStatus ?? "—"}),
              {" "}{d.actual.fulfillmentLines.length} fulfillment line(s){d.actual.stepCount !== null ? `, ${d.actual.stepCount} plan step(s)` : ""}.
            </div>
          )}
          <div><GhostButton isDark={isDark} label={check.loading ? "Checking…" : "Re-check"} icon="refresh" disabled={check.loading} onClick={check.reload} /></div>
        </div>
      )}
    </Panel>
  );
}

/** The verified submit's outcome: each Salesforce call, then the read-back checks. Success only when every check passed. */
export function VerificationView({ isDark, res, onOpenPlan }: { isDark: boolean; res: VerifiedResponse; onOpenPlan?: (planId: string) => void }) {
  const t = tokens(isDark);
  const v = res.verification;
  const planId = res.actual.request?.planId ?? null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <Notice isDark={isDark} tone={v.outcome === "complete" ? "ok" : "error"}>
        {v.outcome === "complete" && <><b>Verified:</b> Salesforce created everything this order needs.</>}
        {v.outcome === "incomplete" && <><b>Incomplete:</b> missing {v.missing.join(", ")}. Salesforce&apos;s own status may still say success — the read-back says otherwise.</>}
        {v.outcome === "failed" && <><b>Failed:</b> {res.stages.map(s => s.result?.errors.join(" ")).filter(Boolean).join(" ") || "Salesforce rejected the request."}</>}
      </Notice>
      <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12.5, color: t.body }}>
        {res.stages.map(s => (
          <div key={s.id}>
            <b>{s.id === "decompose" ? "1 · Decompose" : "2 · Orchestrate"}</b>{" — "}
            {s.skipped ? <span style={{ color: t.dim }}>skipped: {s.skipped}</span>
              : <>{s.result?.action} returned <b>{s.result?.submitStatus ?? `HTTP ${s.result?.httpStatus}`}</b>{s.result?.errorCode ? ` (${s.result.errorCode})` : ""}{s.requestAfter ? ` → request ${s.requestAfter.name ?? ""}: decomposition ${s.requestAfter.decompositionStatus ?? "—"}, plan ${s.requestAfter.planCompositionStatus ?? "—"}` : ""}</>}
          </div>
        ))}
        {v.checks.map(c => <div key={c.id} style={{ color: c.ok ? t.body : t.error }}>{c.ok ? "✓" : "✖"} {c.label}: {c.detail}</div>)}
        {res.actual.fulfillmentLines.length > 0 && (
          <div style={{ color: t.dim }}>Fulfillment lines: {res.actual.fulfillmentLines.map(l => `${l.productName ?? l.productId} (${l.fulfillmentOrderNumber ?? l.fulfillmentOrderId})`).join(" · ")}</div>
        )}
      </div>
      {planId && onOpenPlan && <div><GhostButton isDark={isDark} label="Track the plan" icon="activity" onClick={() => onOpenPlan(planId)} /></div>}
    </div>
  );
}
