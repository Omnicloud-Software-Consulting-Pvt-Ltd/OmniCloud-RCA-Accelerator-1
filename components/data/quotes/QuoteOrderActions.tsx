"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, Spinner } from "@/components/data/quotes/shared";
import { quoteApiGet, quoteApiPost, toErrorPanelData } from "@/lib/quotes/client/apiClient";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import type { QuoteOrder, QuoteOrderStatus } from "@/lib/quotes/server/createOrder";

/**
 * Create Order from a quote (Salesforce's createOrderFromQuote: the order gets the quote's account, price book, dates and
 * every quote line as an order product). Shows:
 *  · no order yet        → "Create Order";
 *  · order exists        → "Order 00000123 (Draft)" (opens it in Salesforce);
 *  · quote changed since → also "Create New Order", which orders the current quote lines.
 * Writes only after the inline confirmation.
 */
export default function QuoteOrderActions({ isDark, quoteId, quoteLabel, lineCount, status, onChanged, compact }: {
  isDark: boolean;
  quoteId: string;
  quoteLabel: string;
  lineCount: number | null;
  /** undefined = still loading. */
  status: QuoteOrderStatus | undefined;
  onChanged: (s: QuoteOrderStatus) => void;
  compact?: boolean;
}) {
  const t = tokens(isDark);
  const notify = useSalesforceSuccess();
  const [confirm, setConfirm] = useState<"first" | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const sfBase = loadSession()?.instanceUrl;
  const latest: QuoteOrder | undefined = status?.orders[0];

  async function create(newOrder: boolean) {
    setConfirm(null); setBusy(true); setMsg(null);
    try {
      const r = await quoteApiPost<{ success: boolean; created?: boolean; message?: string; order?: QuoteOrder | null; instanceUrl?: string }>(
        newOrder ? "Create new order from quote" : "Create order from quote", `/api/quotes/${quoteId}/create-order`, { confirmed: true, newOrder },
      );
      setMsg({ ok: true, text: r.message ?? "Order created." });
      const base = r.instanceUrl ?? sfBase;
      if (r.created && r.order && base) notify({ title: "Order Created", message: r.message ?? "", records: [toCreatedSalesforceRecord(base, "Order", r.order.id, r.order.orderNumber ?? r.order.id)] });
      const s = await quoteApiGet<{ orders: QuoteOrder[]; changedSinceOrder: boolean; changeReason: string | null }>("Orders from quote", `/api/quotes/${quoteId}/create-order`);
      onChanged({ orders: s.orders ?? [], changedSinceOrder: !!s.changedSinceOrder, reason: s.changeReason ?? null });
    } catch (e) {
      const d = toErrorPanelData(e, "Salesforce couldn't create the order");
      setMsg({ ok: false, text: `${d.message ?? d.title}${d.code === "PRICING_DATA_STALE" ? " Open the quote to refresh pricing data, then try again." : ""}` });
    } finally { setBusy(false); }
  }

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div onClick={stop} onKeyDown={stop} style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: compact ? "flex-end" : "flex-start" }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: compact ? "flex-end" : "flex-start", alignItems: "center" }}>
        {status === undefined ? <span style={{ fontSize: 11, color: t.dim, display: "flex", gap: 5, alignItems: "center" }}><Spinner isDark={isDark} size={10} /> Checking orders…</span>
          : busy ? <span style={{ fontSize: 11.5, color: t.body, display: "flex", gap: 5, alignItems: "center" }}><Spinner isDark={isDark} size={11} /> Creating order in Salesforce…</span>
          : (<>
            {latest && <GhostButton label={`Order ${latest.orderNumber ?? latest.id} (${latest.status ?? "?"})`} icon="external-link" isDark={isDark} disabled={!sfBase} onClick={() => sfBase && window.open(`${sfBase}/lightning/r/Order/${latest.id}/view`, "_blank", "noopener")} />}
            {!latest && <PrimaryButton label="Create Order" icon="package" isDark={isDark} disabled={lineCount === 0} onClick={() => setConfirm("first")} />}
            {latest && status.changedSinceOrder && <PrimaryButton label="Create New Order" icon="package" isDark={isDark} onClick={() => setConfirm("new")} />}
          </>)}
      </div>
      {latest && status?.changedSinceOrder && !confirm && !busy && <div style={{ fontSize: 11, color: t.warn, maxWidth: 360, textAlign: compact ? "right" : "left" }}>Quote changed since the order: {status.reason}</div>}
      {lineCount === 0 && !latest && <div style={{ fontSize: 11, color: t.dim }}>Add line items before creating an order.</div>}
      {confirm && (
        <div role="dialog" aria-label="Create order" style={{ padding: "10px 12px", borderRadius: 10, border: `1px solid ${t.accent}55`, background: t.surface, display: "flex", flexDirection: "column", gap: 8, maxWidth: 420, textAlign: "left" }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading }}>{confirm === "new" ? `Create a NEW order from ${quoteLabel}?` : `Create an order from ${quoteLabel}?`}</div>
          <div style={{ fontSize: 12, color: t.body }}>
            Salesforce reprices the quote if needed, then creates a Draft order with the quote&apos;s details and {lineCount ?? "its"} line item(s) as order products.
            {confirm === "new" && latest ? ` Order ${latest.orderNumber ?? latest.id} stays as it is.` : ""}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <PrimaryButton label={confirm === "new" ? "Create new order" : "Create order"} icon="check" isDark={isDark} onClick={() => void create(confirm === "new")} />
            <GhostButton label="Cancel" isDark={isDark} onClick={() => setConfirm(null)} />
          </div>
        </div>
      )}
      {msg && <div style={{ fontSize: 11.5, color: msg.ok ? t.body : t.error, maxWidth: 420, textAlign: compact ? "right" : "left" }}>{msg.text}</div>}
    </div>
  );
}
