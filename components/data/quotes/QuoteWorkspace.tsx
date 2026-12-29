"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  Section, Ic, tokens, formatCurrency, PrimaryButton, GhostButton, inputStyle,
  PageShell, Tabs, EmptyState, Spinner, ErrorPanel, Pill,
} from "@/components/data/quotes/shared";
import LineItemsEditor from "@/components/data/quotes/LineItemsEditor";
import PreviewPanel from "@/components/data/quotes/PreviewPanel";
import HarImportTool from "@/components/data/quotes/HarImportTool";
import BundleParityCheck from "@/components/data/quotes/BundleParityCheck";
import LineItemFailureView from "@/components/data/quotes/LineItemFailureView";
import QuoteOverview from "@/components/data/quotes/QuoteOverview";
import QuotePricingProcedurePicker from "@/components/data/quotes/QuotePricingProcedurePicker";
import CloneRecordButton from "@/components/data/quotes/CloneRecordButton";
import { quoteApiGet, quoteApiPost, quoteApiPatch, quoteApiDelete, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { replayServerSteps } from "@/lib/quotes/client/executionLog";
import { updateResponseSummary } from "@/lib/quotes/client/responseSummary";
import type { ExistingQuoteLineItem, LineItemCreationResult, LineItemFailureDetail, QuoteDetail, QuoteLineItemDraft } from "@/lib/quotes/types";
import type { QuoteOrder } from "@/lib/quotes/server/createOrder";
import type { QuotePricingInsight } from "@/lib/quotes/server/linePricingInsight";
import LinePricingNote from "@/components/data/quotes/LinePricingNote";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";
import { displayLineTotal, flattenDraftTree, sumDraftTreeTotal } from "@/lib/quotes/pricing/calc";
import { salesforceRecordUrl } from "@/lib/salesforce/client/recordLink";

type Tab = "overview" | "lines" | "bundle-tree" | "diagnostics";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "overview", label: "Overview", icon: "file-text" },
  { id: "lines", label: "Line Items", icon: "list" },
  { id: "bundle-tree", label: "Bundle Tree", icon: "layers" },
  { id: "diagnostics", label: "Session Diagnostics", icon: "activity" },
];

export default function QuoteWorkspace({
  isDark,
  quoteId,
  onBack,
  initialTab,
  onTabChange,
  onOpenQuote,
}: {
  isDark: boolean;
  quoteId: string;
  onBack: () => void;
  /** Opens another quote (e.g. the copy just created by Clone). */
  onOpenQuote?: (quoteId: string) => void;
  initialTab?: string;
  /** Bubbles tab changes up to QuotesModule (and from there to the page's URL) so a refresh reopens the same tab. */
  onTabChange?: (tab: Tab) => void;
}) {
  const t = tokens(isDark);
  const [tab, setTabState] = useState<Tab>(() => (TABS.some(t => t.id === initialTab) ? (initialTab as Tab) : "overview"));
  const [detail, setDetail] = useState<QuoteDetail | null>(null);
  /** The quote's currency (quote → org default → org locale, resolved by Salesforce) for every price on this screen. */
  const [currency, setCurrency] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    quoteApiGet<{ currency: string | null }>("Resolve currency", `/api/quotes/currency?quoteId=${quoteId}`).then(r => { if (!off) setCurrency(r.currency); }).catch(() => { if (!off) setCurrency(null); });
    return () => { off = true; };
  }, [quoteId]);
  const [lineItems, setLineItems] = useState<ExistingQuoteLineItem[]>([]);
  /** What priced each saved line (price vs list, and the pricing rules for its product). */
  const [insight, setInsight] = useState<QuotePricingInsight | null>(null);
  const [hierarchySupported, setHierarchySupported] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addingMore, setAddingMore] = useState(false);
  const [pendingRoots, setPendingRoots] = useState<QuoteLineItemDraft[]>([]);
  const [pendingValid, setPendingValid] = useState(false);
  // §Race-condition fix (Antivirus-class failure): true while any product's
  // /products/configure call is still in flight — blocks "Save" so a line
  // can never be submitted before its Selling Model/Billing Frequency
  // resolution has actually completed.
  const [pendingConfiguring, setPendingConfiguring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  /** "Add More Products" save flow: Preview Record → Save → "Quote Lines Added". */
  const [addReview, setAddReview] = useState<"preview" | "success" | null>(null);
  const [addResult, setAddResult] = useState<LineItemCreationResult | null>(null);
  const [pricing, setPricing] = useState<{ busy: boolean; message: string | null; ok: boolean | null }>({ busy: false, message: null, ok: null });
  // Orders Salesforce already created from this quote (null = not read yet) and the Create Order confirmation/result.
  const [orders, setOrders] = useState<QuoteOrder[] | null>(null);
  /** The quote changed after its latest order (then "Create New Order" is offered), with the reason. */
  const [orderChange, setOrderChange] = useState<{ changed: boolean; reason: string | null }>({ changed: false, reason: null });
  /** Whether the confirmation is for a NEW order on a quote that already has one. */
  const [newOrderMode, setNewOrderMode] = useState(false);
  const [ordering, setOrdering] = useState<{ confirm: boolean; busy: boolean; message: string | null; ok: boolean | null }>({ confirm: false, busy: false, message: null, ok: null });
  const notifySalesforceSuccess = useSalesforceSuccess();
  const [refreshingPricing, setRefreshingPricing] = useState<null | "confirm" | "busy">(null);

  function setTab(next: Tab) {
    setTabState(next);
    onTabChange?.(next);
  }

  // Reasserts the resolved initial tab once on mount so the URL reflects it
  // even though QuotesModule clears its own qtab param on every view change.
  useEffect(() => {
    onTabChange?.(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refresh() {
    const [detailRes, linesRes] = await Promise.all([
      quoteApiGet<{ quote: QuoteDetail }>("Load quote", `/api/quotes/${quoteId}`),
      quoteApiGet<{ lineItems: ExistingQuoteLineItem[]; hierarchySupported: boolean; pricingInsight?: QuotePricingInsight | null }>("List line items", `/api/quotes/${quoteId}/line-items`),
    ]);
    setDetail(detailRes.quote);
    setLineItems(linesRes.lineItems);
    setInsight(linesRes.pricingInsight ?? null);
    setHierarchySupported(linesRes.hierarchySupported);
  }

  async function loadOrders() {
    const r = await quoteApiGet<{ orders: QuoteOrder[]; changedSinceOrder?: boolean; changeReason?: string | null }>("Orders from quote", `/api/quotes/${quoteId}/create-order`);
    setOrders(r.orders ?? []);
    setOrderChange({ changed: !!r.changedSinceOrder, reason: r.changeReason ?? null });
  }

  useEffect(() => {
    refresh().catch(err => setError(toErrorPanelData(err, "Could not load this quote")));
    loadOrders().catch(() => setOrders([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteId]);

  // Salesforce createOrderFromQuote (the route reprices the quote first and adopts an existing order instead of creating a second).
  async function createOrder() {
    setOrdering({ confirm: false, busy: true, message: null, ok: null }); setError(null);
    try {
      const r = await quoteApiPost<{ success: boolean; created?: boolean; message?: string; order?: QuoteOrder | null; instanceUrl?: string }>("Create order from quote", `/api/quotes/${quoteId}/create-order`, { confirmed: true, newOrder: newOrderMode });
      setOrdering({ confirm: false, busy: false, ok: true, message: r.message ?? "Order created." });
      const instanceUrl = r.instanceUrl ?? loadSession()?.instanceUrl;
      if (r.created && r.order && instanceUrl) {
        notifySalesforceSuccess({ title: "Order Created", message: r.message ?? "", records: [toCreatedSalesforceRecord(instanceUrl, "Order", r.order.id, r.order.orderNumber ?? r.order.id)] });
      }
      await Promise.all([loadOrders(), refresh()]);
    } catch (e) {
      setOrdering({ confirm: false, busy: false, ok: false, message: null });
      setError(toErrorPanelData(e, "Salesforce couldn't create the order"));
    }
  }
  // Org-wide sync of the Price Book Entry decision tables Salesforce prices from — offered only after PRICING_DATA_STALE, on confirm.
  async function refreshPricingData() {
    setRefreshingPricing("busy"); setError(null);
    try {
      const r = await quoteApiPost<{ success: boolean; message?: string }>("Refresh pricing data", `/api/quotes/${quoteId}/create-order`, { confirmed: true, step: "refresh-pricing-data" });
      setRefreshingPricing(null);
      setOrdering({ confirm: false, busy: false, ok: true, message: r.message ?? "Pricing data refreshed." });
    } catch (e) {
      setRefreshingPricing(null);
      setError(toErrorPanelData(e, "Salesforce didn't refresh the pricing data"));
    }
  }
  const existingOrder = orders?.[0] ?? null;
  const sfBase = loadSession()?.instanceUrl;

  async function handleUpdateLine(id: string, patch: { quantity?: number; discountPercent?: number; unitPrice?: number }) {
    try {
      await quoteApiPatch(`Update line item ${id}`, `/api/quotes/line-items/${id}`, { ...patch, quoteId });
      await refresh();
    } catch (err) {
      setError(toErrorPanelData(err, "Could not update this line item"));
    }
  }

  /** Increment/decrement an already-persisted line item's quantity from the product catalog's "Added" controls — a decrement to 0 deletes the line item outright (Salesforce QuoteLineItem requires a positive quantity), which also reverts the catalog row back to "Add". */
  async function handleAdjustExistingQuantity(lineItemId: string, currentQuantity: number, delta: number) {
    const newQuantity = currentQuantity + delta;
    setError(null);
    try {
      if (newQuantity <= 0) {
        await quoteApiDelete("Delete line item", "/api/quotes/line-items", { ids: [lineItemId] });
      } else {
        await quoteApiPatch(`Update line item ${lineItemId}`, `/api/quotes/line-items/${lineItemId}`, { quantity: newQuantity, quoteId });
      }
      await refresh();
    } catch (err) {
      setError(toErrorPanelData(err, "Could not update this line item's quantity"));
    }
  }

  async function handleDeleteSelected() {
    if (selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      await quoteApiDelete("Delete line items", "/api/quotes/line-items", { ids: [...selected] });
      setSelected(new Set());
      await refresh();
    } catch (err) {
      setError(toErrorPanelData(err, "Could not delete the selected line items"));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNewLines() {
    if (!detail?.pricebookId || pendingRoots.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      // A 422 response causes quoteApiPost to throw (non-2xx) — the success
      // path below only ever runs for a genuine 2xx create.
      const res = await quoteApiPost<LineItemCreationResult & { success: true; formulaRouting?: { message: string | null } | null }>(
        "Add line items", `/api/quotes/${quoteId}/line-items`, { pricebookId: detail.pricebookId, draftRoots: pendingRoots },
      );
      replayServerSteps("Add Line Items", res.steps);
      updateResponseSummary({ lineItems: { count: res.createdCount, ids: res.createdIds }, bundleResult: res, repricing: res.repricing });
      setAddResult(res);
      setAddReview("success");
      setAddingMore(false);
      setPendingRoots([]);
      const notes = [res.formulaRouting?.message ? `Formula pricing: ${res.formulaRouting.message}` : null, res.attributePricing?.ran ? `Attribute-based pricing: ${res.attributePricing.message}` : null].filter((m): m is string => !!m);
      if (notes.length) setPricing({ busy: false, message: notes.join(" "), ok: !notes.some(m => /couldn't|isn't set up|doesn't route|don't apply/i.test(m)) });
      await refresh();
    } catch (err) {
      const data = toErrorPanelData(err, "Could not add these line items");
      setError(data);
      const rawResult = data.raw as LineItemCreationResult | undefined;
      if (rawResult?.steps) replayServerSteps("Add Line Items", rawResult.steps);
      if (rawResult) updateResponseSummary({ bundleResult: rawResult });
    } finally {
      setBusy(false);
    }
  }

  // Salesforce "Reprice All" for this quote, SAVED on the quote (Place Sales Transaction, pricingPref Force) — the same step Create
  // Order runs first. Reported only from what Salesforce returns and the quote re-read afterwards.
  async function priceInSalesforce() {
    setPricing({ busy: true, message: null, ok: null }); setError(null);
    try {
      const r = await quoteApiPost<{ success: boolean; message?: string; error?: string }>("Price quote in Salesforce", `/api/quotes/${quoteId}/create-order`, { confirmed: true, step: "prepare", force: true });
      setPricing({ busy: false, ok: r.success !== false, message: r.message ?? r.error ?? null });
      await refresh();
    } catch (e) {
      setPricing({ busy: false, ok: false, message: null });
      setError(toErrorPanelData(e, "Salesforce couldn't price the quote"));
    }
  }

  const header = (
    <div style={{ padding: "16px 20px 0", flexShrink: 0, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 16, fontWeight: 700, color: t.heading }}>
          <Ic n="file-text" s={17} /> {detail?.name ?? "Loading…"}
        </div>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <PrimaryButton label={pricing.busy ? "Pricing in Salesforce…" : "Price in Salesforce"} icon="refresh" isDark={isDark} disabled={pricing.busy || ordering.busy || !detail} onClick={priceInSalesforce} />
          {existingOrder
            ? <>
                <GhostButton label={`Order ${existingOrder.orderNumber ?? existingOrder.id} (${existingOrder.status ?? "?"})`} icon="external-link" isDark={isDark} disabled={!sfBase} onClick={() => sfBase && window.open(`${sfBase}/lightning/r/Order/${existingOrder.id}/view`, "_blank", "noopener")} />
                {orderChange.changed && <PrimaryButton label={ordering.busy ? "Creating order…" : "Create New Order"} icon="package" isDark={isDark} disabled={ordering.busy || pricing.busy || !detail || lineItems.length === 0} onClick={() => { setNewOrderMode(true); setOrdering(o => ({ ...o, confirm: true, message: null })); }} />}
              </>
            : <PrimaryButton label={ordering.busy ? "Creating order…" : "Create Order"} icon="package" isDark={isDark} disabled={ordering.busy || pricing.busy || !detail || orders === null || lineItems.length === 0} onClick={() => { setNewOrderMode(false); setOrdering(o => ({ ...o, confirm: true, message: null })); }} />}
          <CloneRecordButton isDark={isDark} kind="quote" id={quoteId} label={detail?.name ? `quote "${detail.name}"` : "this quote"} onOpen={onOpenQuote} align="end" />
          <GhostButton label="Back to History" icon="arrow-left" isDark={isDark} onClick={onBack} />
        </div>
      </div>
      <div style={{ borderBottom: `1px solid ${t.border}`, paddingBottom: 10 }}>
        <Tabs isDark={isDark} tabs={TABS} active={tab} onChange={id => setTab(id as Tab)} />
      </div>
    </div>
  );

  if (!detail) {
    return (
      <PageShell header={header}>
        <div style={{ padding: 20 }}>
          {error ? <ErrorPanel isDark={isDark} error={error} /> : (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: t.dim }}><Spinner isDark={isDark} /> Loading quote…</div>
          )}
        </div>
      </PageShell>
    );
  }

  if (addReview === "preview") {
    const flat = flattenDraftTree(pendingRoots);
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Quote Lines"
        recordName={`New lines for ${detail.name ?? quoteId}`}
        icon="file-text"
        color="#1E90FF"
        fields={reviewFields([
          ["Quote", `${detail.name ?? ""} (${quoteId})`.trim()],
          ["Existing Line Items", lineItems.length],
          ["New Line Items", flat.length],
          ["New Lines Total (pricing & discounts applied)", formatCurrency(sumDraftTreeTotal(pendingRoots), currency)],
        ])}
        checks={[
          { ok: true, icon: "info", text: "Adds the lines below to this existing Quote in Salesforce and reprices it." },
          { ok: flat.length > 0, text: `${flat.length} new line item${flat.length === 1 ? "" : "s"} staged, including bundle components.` },
        ]}
        saving={busy}
        error={error ? error.message || error.title : undefined}
        onBack={() => setAddReview(null)}
        onCreate={handleSaveNewLines}
        onCancel={() => { setAddReview(null); setAddingMore(false); setPendingRoots([]); }}
        createLabel="Save New Line Items"
        savingLabel="Saving…"
      >
        <Section title={`New Line Items & Bundle Hierarchy (${flat.length})`} icon="layers" isDark={isDark}>
          <PendingLineTree isDark={isDark} currency={currency} roots={pendingRoots} />
        </Section>
        {error?.failureDetail ? (
          <Section title="Why did this fail?" icon="alert" isDark={isDark}><LineItemFailureView isDark={isDark} detail={error.failureDetail as LineItemFailureDetail} /></Section>
        ) : error ? <ErrorPanel isDark={isDark} error={error} /> : null}
      </RecordPreviewScreen>
    );
  }

  if (addReview === "success" && addResult) {
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Quote Lines"
        title="Quote Lines Added"
        recordId={quoteId}
        recordName={detail.name ?? null}
        message={`${addResult.createdCount} line item${addResult.createdCount === 1 ? "" : "s"} added in Salesforce.`}
        salesforceUrl={salesforceRecordUrl(quoteId)}
        onCreateAnother={() => { setAddReview(null); setAddResult(null); setAddingMore(true); }}
        createAnotherLabel="+ Add More Products"
        onReturn={() => { setAddReview(null); setAddResult(null); }}
        returnLabel="Back to Line Items"
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {pricing.message && (
            <div style={{ padding: "8px 12px", borderRadius: 10, fontSize: 12.5, border: `1px solid ${pricing.ok ? t.accent : t.error}55`, color: t.body }}>{pricing.message}</div>
          )}
          <Section title="Prices Salesforce saved for the new lines" icon="list" isDark={isDark}>
            <ExistingLineItemTree isDark={isDark} currency={currency} items={filterTree(lineItems, new Set(addResult.createdIds))} insight={insight} readOnly />
          </Section>
          {addResult.issues.length > 0 && (
            <div style={{ padding: 10, borderRadius: 10, border: `1px solid ${t.warn}50`, fontSize: 12 }}>
              {addResult.issues.map((issue, i) => <div key={i} style={{ color: t.body }}>• {issue}</div>)}
            </div>
          )}
        </div>
      </RecordSuccessScreen>
    );
  }

  return (
    <PageShell header={header}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14, padding: 20 }}>
        {error && (
          error.failureDetail
            ? <Section title="Why did this fail?" icon="alert" isDark={isDark}><LineItemFailureView isDark={isDark} detail={error.failureDetail as LineItemFailureDetail} /></Section>
            : <ErrorPanel isDark={isDark} error={error} />
        )}

        {pricing.message && (
          <div style={{ padding: "8px 12px", borderRadius: 10, fontSize: 12.5, border: `1px solid ${pricing.ok ? t.accent : t.error}55`, color: t.body }}>{pricing.message}</div>
        )}
        {error?.code === "PRICING_DATA_STALE" && (
          <div role="dialog" aria-label="Refresh pricing data" style={{ padding: "12px 14px", borderRadius: 10, border: `1px solid ${t.accent}55`, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12.5, color: t.body }}>
              {refreshingPricing === "confirm"
                ? "Refresh the Price Book Entry decision tables in Salesforce? This re-syncs the whole org's list-price data (the same as Setup → Decision Tables → Refresh) and can take a minute; it doesn't change any price."
                : "Salesforce prices quotes from its Price Book Entry decision tables, and they were last refreshed before this product's price was saved."}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {refreshingPricing === "confirm"
                ? <><PrimaryButton label="Refresh pricing data" icon="check" isDark={isDark} onClick={refreshPricingData} /><GhostButton label="Cancel" isDark={isDark} onClick={() => setRefreshingPricing(null)} /></>
                : <PrimaryButton label={refreshingPricing === "busy" ? "Refreshing in Salesforce…" : "Refresh pricing data…"} icon="refresh" isDark={isDark} disabled={refreshingPricing === "busy"} onClick={() => setRefreshingPricing("confirm")} />}
            </div>
          </div>
        )}
        {existingOrder && orderChange.changed && !ordering.confirm && (
          <div style={{ padding: "8px 12px", borderRadius: 10, fontSize: 12.5, border: `1px solid ${t.warn}55`, color: t.body }}>
            This quote changed after order {existingOrder.orderNumber ?? existingOrder.id} was created: {orderChange.reason} Use &ldquo;Create New Order&rdquo; to order the current lines.
          </div>
        )}
        {ordering.confirm && (
          <div role="dialog" aria-label="Create order from this quote" style={{ padding: "12px 14px", borderRadius: 10, border: `1px solid ${t.accent}55`, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>{newOrderMode ? "Create a NEW order from this quote in Salesforce?" : "Create an order from this quote in Salesforce?"}</div>
            <div style={{ fontSize: 12.5, color: t.body }}>Salesforce reprices the quote if needed, then runs createOrderFromQuote. It writes a Draft order with the quote&apos;s details and {lineItems.length} order product(s); activate it from Revenue Cloud Billing → Order setup.{newOrderMode && existingOrder ? ` Order ${existingOrder.orderNumber ?? existingOrder.id} stays as it is.` : ""}</div>
            <div style={{ display: "flex", gap: 8 }}>
              <PrimaryButton label="Create order" icon="check" isDark={isDark} onClick={createOrder} />
              <GhostButton label="Cancel" isDark={isDark} onClick={() => setOrdering(o => ({ ...o, confirm: false }))} />
            </div>
          </div>
        )}
        {ordering.message && (
          <div style={{ padding: "8px 12px", borderRadius: 10, fontSize: 12.5, border: `1px solid ${ordering.ok ? t.accent : t.error}55`, color: t.body }}>{ordering.message}</div>
        )}
        {tab === "overview" && <QuotePricingProcedurePicker isDark={isDark} quoteId={quoteId} onSaved={() => { void refresh(); }} />}
        {tab === "overview" && <QuoteOverview isDark={isDark} detail={detail} />}

        {tab === "lines" && (
          <>
            <Section title="Existing Line Items" icon="list" isDark={isDark}>
              <ExistingLineItemTree isDark={isDark} currency={currency} items={lineItems} insight={insight} selected={selected} onToggleSelect={id => setSelected(s => {
                const n = new Set(s);
                if (n.has(id)) n.delete(id); else n.add(id);
                return n;
              })} onUpdate={handleUpdateLine} />
              {selected.size > 0 && (
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
                  <GhostButton label={busy ? "Deleting…" : `Delete Selected (${selected.size})`} icon="trash" isDark={isDark} danger onClick={handleDeleteSelected} />
                </div>
              )}
            </Section>

            <Section title="Add More Products" icon="plus" isDark={isDark} defaultOpen={addingMore}>
              {!addingMore ? (
                <PrimaryButton label="Add More Products" icon="plus" isDark={isDark} onClick={() => setAddingMore(true)} />
              ) : detail.pricebookId ? (
                <>
                  <LineItemsEditor
                    isDark={isDark}
                    pricebookId={detail.pricebookId}
                    initialRoots={pendingRoots}
                    onChange={(roots, valid, isConfiguring) => { setPendingRoots(roots); setPendingValid(valid); setPendingConfiguring(isConfiguring); }}
                    existingLineItems={lineItems}
                    onAdjustExistingQuantity={handleAdjustExistingQuantity}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
                    <GhostButton label="Cancel" isDark={isDark} onClick={() => { setAddingMore(false); setPendingRoots([]); }} />
                    <PrimaryButton
                      label={pendingConfiguring ? "Resolving product configuration…" : "Preview & Save"}
                      icon="eye" isDark={isDark}
                      disabled={!pendingValid || pendingRoots.length === 0 || busy || pendingConfiguring}
                      onClick={() => { setError(null); setAddReview("preview"); }}
                    />
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 12.5, color: t.dim }}>This quote has no resolvable Price Book — cannot add line items.</div>
              )}
            </Section>
          </>
        )}

        {tab === "bundle-tree" && (
          <Section title="Bundle Hierarchy (read-only)" icon="layers" isDark={isDark}>
            {!hierarchySupported && (
              <div style={{ fontSize: 12, color: t.dim, marginBottom: 10, display: "flex", gap: 6 }}>
                <Ic n="info" s={13} /> This org has no bundle hierarchy mechanism resolvable for QuoteLineItem — the list below is genuinely flat, not a collapsed hierarchy.
              </div>
            )}
            <ExistingLineItemTree isDark={isDark} currency={currency} items={lineItems} insight={insight} readOnly />
          </Section>
        )}

        {tab === "diagnostics" && (
          <>
            <Section title="This Session Only" icon="activity" isDark={isDark} defaultOpen>
              <div style={{ fontSize: 11.5, color: t.dim, marginBottom: 8 }}>
                Logs and responses reflect only actions taken in this browser session — not the quote&apos;s full history.
              </div>
              <PreviewPanel isDark={isDark} requestJson={{ quoteId, lineItemCount: lineItems.length }} />
            </Section>
            <Section title="Bundle Parity Comparison (native Salesforce vs. this app)" icon="layers" isDark={isDark} defaultOpen={false}>
              <BundleParityCheck isDark={isDark} quoteId={quoteId} />
            </Section>
            <Section title="HAR Import (ground-truth verification)" icon="upload" isDark={isDark} defaultOpen={false}>
              <HarImportTool isDark={isDark} />
            </Section>
          </>
        )}
      </div>
    </PageShell>
  );
}

function ExistingLineItemTree({ isDark, items, selected, onToggleSelect, onUpdate, readOnly, currency, insight }: {
  isDark: boolean; items: ExistingQuoteLineItem[]; selected?: Set<string>; currency?: string | null; insight?: QuotePricingInsight | null;
  onToggleSelect?: (id: string) => void;
  onUpdate?: (id: string, patch: { quantity?: number; discountPercent?: number; unitPrice?: number }) => void;
  readOnly?: boolean;
}) {
  const t = tokens(isDark);
  function renderRows(nodes: ExistingQuoteLineItem[], depth: number) {
    return nodes.map(node => (
      <div key={node.id}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", marginLeft: depth * 18, borderBottom: `1px solid ${t.border}` }}>
          {!readOnly && onToggleSelect && (
            <input type="checkbox" checked={selected?.has(node.id) ?? false} onChange={() => onToggleSelect(node.id)} />
          )}
          <span style={{ flex: 1, fontSize: 12.5, color: t.heading, display: "flex", alignItems: "center", gap: 6 }}>
            {node.productName}
            {node.pricingInclusion && <Pill label="Included in bundle" color={t.accentCyan} isDark={isDark} />}
          </span>
          {readOnly ? (
            <>
              <span style={{ fontSize: 11.5, color: t.dim, width: 50 }}>{node.quantity}×</span>
              <span style={{ fontSize: 11.5, color: t.dim, width: 90 }}>{formatCurrency(node.unitPrice, currency)}</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: node.pricingInclusion ? t.dim : t.heading, width: 90 }}>
                {node.pricingInclusion ? "—" : formatCurrency(node.totalPrice, currency)}
              </span>
            </>
          ) : (
            <>
              <input type="number" defaultValue={node.quantity} onBlur={e => onUpdate?.(node.id, { quantity: Number(e.target.value) })} style={{ ...inputStyle(t), width: 56, padding: "4px 6px", fontSize: 11.5 }} />
              <input type="number" defaultValue={node.discount} onBlur={e => onUpdate?.(node.id, { discountPercent: Number(e.target.value) })} style={{ ...inputStyle(t), width: 56, padding: "4px 6px", fontSize: 11.5 }} />
              <span style={{ fontSize: 12, fontWeight: 700, color: node.pricingInclusion ? t.dim : t.heading, width: 90, textAlign: "right" }}>
                {node.pricingInclusion ? "—" : formatCurrency(node.totalPrice, currency)}
              </span>
            </>
          )}
        </div>
        {!node.pricingInclusion && insight?.lines[node.id] && <LinePricingNote isDark={isDark} currency={currency} depth={depth} info={insight.lines[node.id]} procedure={insight.procedure} />}
        {renderRows(node.children, depth + 1)}
      </div>
    ));
  }
  if (items.length === 0) return <EmptyState isDark={isDark} icon="list" title="No line items on this quote yet" />;
  return <div>{renderRows(items, 0)}</div>;
}

/** Lines (and their bundle children) whose Id is in `ids`, keeping the hierarchy. */
function filterTree(items: ExistingQuoteLineItem[], ids: Set<string>): ExistingQuoteLineItem[] {
  return items.flatMap(n => ids.has(n.id) ? [{ ...n, children: filterTree(n.children, ids) }] : filterTree(n.children, ids));
}

/** Staged (not yet saved) quote lines shown on the Preview Record screen. */
function PendingLineTree({ isDark, roots, currency }: { isDark: boolean; roots: QuoteLineItemDraft[]; currency?: string | null }) {
  const t = tokens(isDark);
  if (roots.length === 0) return <EmptyState isDark={isDark} icon="layers" title="No line items staged" />;
  function renderRows(nodes: QuoteLineItemDraft[], depth: number): ReactNode[] {
    return nodes.flatMap(node => [
      <div key={node.draftId} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12.5, padding: "7px 0", marginLeft: depth * 18, borderBottom: `1px solid ${t.border}` }}>
        <Ic n={node.isBundleParent ? "layers" : "cube"} s={13} />
        <span style={{ flex: 1, color: t.heading, fontWeight: depth === 0 ? 600 : 400 }}>{node.product.name}</span>
        {node.sellingModelName && <span style={{ color: t.dim, fontSize: 11 }}>{node.sellingModelName}</span>}
        <span style={{ color: t.dim, width: 50 }}>{node.quantity}×</span>
        <span style={{ color: t.dim, width: 60 }}>{node.discountPercent}% off</span>
        <span style={{ fontWeight: 700, color: t.heading, width: 90, textAlign: "right" }}>{formatCurrency(displayLineTotal(node), currency)}</span>
      </div>,
      ...renderRows(node.children, depth + 1),
    ]);
  }
  return <div>{renderRows(roots, 0)}</div>;
}
