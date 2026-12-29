"use client";

import { tokens, ErrorPanel } from "@/components/data/quotes/shared";
import { useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import type { FulfillmentOrderValue } from "@/lib/dro/server/fulfillmentOrderValue";

const money = (v: number | null | undefined, cur: string | null) => (v === null || v === undefined ? "—" : `${cur ? `${cur} ` : ""}${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/**
 * Why a DRO fulfillment order shows 0 totals: its lines are Technical products decomposition creates without a price, and Salesforce
 * sums the totals from the lines. The commercial value (what billing and tax use) is on the source order — shown here, read live.
 */
export default function DroFulfillmentOrderValue({ isDark, id }: { isDark: boolean; id: string }) {
  const t = tokens(isDark);
  const v = useBillingData<FulfillmentOrderValue>("Read fulfillment order value", `/api/dro/fulfillment-orders/${id}`);
  if (v.error) return <ErrorPanel isDark={isDark} error={v.error} />;
  const d = v.data;
  if (!d) return null;
  const cur = d.fulfillmentOrder.currency;
  return (
    <div data-testid="dro-fo-value" style={{ flexBasis: "100%", maxWidth: 900 }}>
      <Notice isDark={isDark} tone="info">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span>
            <b>{d.fulfillmentOrder.number ?? "This fulfillment order"}</b> total {money(d.fulfillmentOrder.totalAmount, cur)} (products {money(d.fulfillmentOrder.productAmount, cur)}, tax {money(d.fulfillmentOrder.taxAmount, cur)}) — Salesforce sums these from its lines.
          </span>
          {d.unpriced && <span>Its line{d.lines.length > 1 ? "s are" : " is"} {d.lines.map(l => `${l.product ?? "product"} × ${l.quantity ?? "?"}`).join(", ")} — Technical (fulfillment) product{d.lines.length > 1 ? "s" : ""} that DRO decomposition creates <b>without a price</b>, so 0 is expected. Fulfillment orders track delivery work; they are not priced or billed.</span>}
          {d.order && (
            <span style={{ color: t.body }}>
              Commercial value: <b>Order {d.order.number}</b> total <b>{money(d.order.totalAmount, cur)}</b> — {d.order.lines.map(l => `${l.product ?? "product"} × ${l.quantity ?? "?"} @ ${money(l.unitPrice, cur)}`).join("; ")}. Billing, invoices and tax are calculated from this order.
            </span>
          )}
        </div>
      </Notice>
    </div>
  );
}
