"use client";

import { useState, type ReactNode } from "react";
import { Ic } from "@/components/data/dashboardShell";
import { tokens, inputStyle, GhostButton, PrimaryButton, Spinner, ErrorPanel, CodeBlock } from "@/components/data/quotes/shared";
import { Panel, StatusPill, Modal, useBillingData } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/ramp/rampUi";
import BillingCreateWorkspace from "@/components/data/billing/BillingCreateWorkspace";
import UsageLookupTables from "./UsageLookupTables";
import UsageRecipes from "./UsageRecipes";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { quoteApiPatch, quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { getBillingModule } from "@/lib/billing/registry";
import type { BillingNavTarget } from "@/lib/billing/client";
import type { BillingReferenceValue } from "@/lib/billing/types";
import type { UsageActivationResult, UsageValidationIssue, UsageValidationResult } from "@/lib/usage/businessApi";
import { SETUP_STEPS, issuesByStep, usageModuleForSobject } from "@/lib/usage/setupSteps";
import type { UsageOverview, UsageProductConfig, UsageReadinessCheck, UsageRef, UsageSetupStep } from "@/lib/usage/types";
import { USAGE_MODEL_TYPES } from "@/lib/usage/modules";
import { JsonPreviewSection, RecordFormBody, RecordFormFooter, RecordFormHeader, RecordFormShell, RecordSection } from "@/components/forms/RecordForm";
import { RecordPreviewScreen, RecordSuccessScreen } from "@/components/forms/RecordReview";

type StepId = (typeof SETUP_STEPS)[number]["id"];
type ConfigResponse = { config: UsageProductConfig; readiness: UsageReadinessCheck[] };
type Creating = { moduleKey: string; prefill?: Record<string, BillingReferenceValue>; prompt?: string; nonce: number };

const POLICY_MODULES = ["um-aggregation-policies", "um-overage-policies", "um-rating-frequency-policies", "um-grant-refresh-policies", "um-grant-rollover-policies", "um-grant-binding-policies"];

const refName = (r: UsageRef | null | undefined) => (r ? r.name ?? r.id : "—");
/** A Salesforce datetime shown as the viewer's LOCAL date (an IST midnight is 18:30 UTC the day before — slicing the ISO string showed the wrong day). */
const localDate = (v: string | null | undefined) => { if (!v) return "—"; const d = new Date(v); return Number.isNaN(d.getTime()) ? v.slice(0, 10) : d.toLocaleDateString("en-CA"); };
const sfUrl = (instanceUrl: string | null, sobject: string, id: string) => (instanceUrl ? `${instanceUrl}/lightning/r/${sobject}/${id}/view` : null);

/**
 * CONFIGURE USAGE PRODUCT — the guided workflow (like Salesforce's own guided setup): pick or create the product, set its usage
 * model, then create / associate every related record in dependency order (each create is the shared AI-or-manual form with the
 * parent pre-selected), review the whole configuration as Salesforce returns it, run Salesforce's Usage Product Validation API
 * (errors shown against the exact records) and — after explicit confirmation — the Usage Product Activation API.
 */
export default function UsageGuidedSetup({ isDark, overview, initialProductId, onNavigate }: {
  isDark: boolean;
  overview: UsageOverview | null;
  initialProductId?: string | null;
  onNavigate: (target: BillingNavTarget) => void;
}) {
  const t = tokens(isDark);
  const [productId, setProductId] = useState<string | null>(initialProductId ?? null);
  const [step, setStep] = useState<StepId>(initialProductId ? "review" : "product");
  const [creating, setCreating] = useState<Creating | null>(null);
  const cfg = useBillingData<ConfigResponse>("Read usage product configuration", productId ? `/api/usage/products/${productId}/config` : null);
  const [validation, setValidation] = useState<UsageValidationResult | null>(null);
  const [activation, setActivation] = useState<UsageActivationResult | null>(null);
  const [busy, setBusy] = useState<null | "validate" | "activate" | "model">(null);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [confirmActivate, setConfirmActivate] = useState(false);
  const [modelDraft, setModelDraft] = useState<string>("");
  const [confirmModel, setConfirmModel] = useState(false);
  const [activating, setActivating] = useState<{ moduleKey: string; id: string; label: string } | null>(null);
  /** The Record Created-style screen after an activation (product or one record). */
  const [done, setDone] = useState<{ kind: "product" | "record"; title: string; recordId: string; recordName: string | null; salesforceUrl: string | null; message: string } | null>(null);
  const note = useRecordNotify();

  const config = cfg.data?.config ?? null;
  const readiness = cfg.data?.readiness ?? [];
  const instanceUrl = overview?.instanceUrl ?? null;
  const product: BillingReferenceValue | null = config ? { id: config.product.id, name: config.product.name, sobject: "Product2", moduleKey: null } : null;
  const byStep = validation ? issuesByStep(validation.issues) : new Map<UsageSetupStep, UsageValidationIssue[]>();
  const available = (key: string) => overview?.modules.find(m => m.moduleKey === key)?.available ?? true;

  const resetResults = () => { setValidation(null); setActivation(null); setError(null); };
  const create = (moduleKey: string, prefill?: Record<string, BillingReferenceValue>, prompt?: string) => setCreating({ moduleKey, prefill, prompt, nonce: Date.now() });

  async function validate() {
    if (!productId) return;
    setBusy("validate"); setError(null); setActivation(null);
    try {
      const r = await quoteApiPost<{ validation: UsageValidationResult }>("Validate usage product", `/api/usage/products/${productId}/validate`);
      setValidation(r.validation);
    } catch (e) { setError(toErrorPanelData(e, "Salesforce validation failed")); }
    finally { setBusy(null); }
  }

  // Activate in Salesforce → Preview Record → Activate → "Usage Product Activated" (errors stay on the preview).
  async function activate() {
    if (!productId) return;
    setBusy("activate"); setError(null);
    try {
      const r = await quoteApiPost<{ success: boolean; stage: string; validation: UsageValidationResult; activation: UsageActivationResult | null }>("Activate usage product", `/api/usage/products/${productId}/activate`, { confirm: true });
      setValidation(r.validation);
      setActivation(r.activation);
      cfg.reload();
      const p = [{ sobject: "Product2", id: productId, name: config?.product.name ?? "Usage product" }];
      if (r.success && r.activation?.success) {
        note.success("Usage Product Activated", `${config?.product.name ?? "The product"} passed Salesforce validation and was activated.`, p, "Usage Management");
        setConfirmActivate(false);
        setDone({
          kind: "product", title: "Usage Product Activated", recordId: productId, recordName: config?.product.name ?? null, salesforceUrl: config?.product.salesforceUrl ?? null,
          message: r.activation.activatedProductIds.length
            ? `Salesforce activated the usage product (${r.activation.activatedProductIds.join(", ")}). Statuses are re-read from Salesforce.`
            : "Salesforce accepted the request but activated nothing — its related usage records were already Active, so the product is ready as it is.",
        });
      } else {
        const msg = r.activation?.errors.map(x => `${x.code ? `${x.code}: ` : ""}${x.message}`).join(" · ") || `Salesforce stopped at ${r.stage}.`;
        setError({ title: "Salesforce did not activate the product", message: msg } as ErrorPanelDataLike);
        note.error("Usage Product Not Activated", r.activation?.errors.map(x => x.message).join(" ") || `Salesforce stopped at ${r.stage}.`, p, "Usage Management");
      }
    } catch (e) { setError(toErrorPanelData(e, "Salesforce activation failed")); note.error("Usage Product Not Activated", e instanceof Error ? e.message : String(e), [], "Usage Management"); }
    finally { setBusy(null); }
  }

  // Draft → Active on one record (product usage resource / rate card entry / grant) — Salesforce validation needs them Active.
  async function setActive() {
    if (!activating) return;
    const a = activating; setBusy("model"); setError(null);
    try {
      const r = await quoteApiPost<{ success: boolean; error?: string; possibleCause?: string }>("Set record Active", "/api/usage/records/activate", { moduleKey: a.moduleKey, id: a.id, confirm: true });
      if (!r.success) setError({ title: `${a.label} wasn't activated`, message: r.error ?? "Salesforce didn't confirm the change.", possibleCause: r.possibleCause } as ErrorPanelDataLike);
      const sobject = getBillingModule(a.moduleKey)?.candidates[0] ?? "";
      const ref = [{ sobject, id: a.id, name: a.label }];
      if (r.success) {
        note.success("Record Activated", `${a.label} is now Active in Salesforce.`, ref, "Usage Management");
        setActivating(null);
        resetResults();
        setDone({ kind: "record", title: `${getBillingModule(a.moduleKey)?.singular ?? "Record"} Activated`, recordId: a.id, recordName: a.label, salesforceUrl: sobject ? sfUrl(instanceUrl, sobject, a.id) : null, message: `${a.label} is now Active in Salesforce.` });
      }
      else note.error(`${a.label} Not Activated`, r.error ?? "Salesforce didn't confirm the change.", ref, "Usage Management");
      cfg.reload();
    } catch (e) { setError(toErrorPanelData(e, "Couldn't set the record Active")); }
    finally { setBusy(null); }
  }

  async function saveModel() {
    if (!productId || !modelDraft) return;
    setConfirmModel(false); setBusy("model"); setError(null);
    try {
      const r = await quoteApiPatch<{ success: boolean; error?: string }>("Set usage model type", `/api/usage/products/${productId}/model`, { usageModelType: modelDraft, confirm: true });
      if (!r.success) setError({ title: "Usage model type not saved", message: r.error ?? "Salesforce didn't confirm the change." } as ErrorPanelDataLike);
      if (r.success) note.success("Usage Model Type Saved", `${config?.product.name ?? "The product"} now uses the ${modelDraft} usage model.`, [{ sobject: "Product2", id: productId, name: config?.product.name ?? "Usage product" }], "Usage Management");
      else note.error("Usage Model Type Not Saved", r.error ?? "Salesforce didn't confirm the change.", [], "Usage Management");
      resetResults(); cfg.reload();
    } catch (e) { setError(toErrorPanelData(e, "Couldn't set the usage model type")); }
    finally { setBusy(null); }
  }

  // ── The inline create panel (shared AI + manual form) replaces the step content while open. ──
  if (creating) {
    const def = getBillingModule(creating.moduleKey);
    return (
      <div className="flex flex-col h-full overflow-hidden">
        <div style={{ padding: "8px 18px", display: "flex", alignItems: "center", gap: 8, borderBottom: `1px solid ${t.border}` }}>
          <GhostButton isDark={isDark} label="Back to Configure Usage Product" icon="arrow-left" onClick={() => setCreating(null)} />
          <span style={{ fontSize: 12, color: t.dim }}>{product ? `Product: ${product.name}` : "New usage product"} · creating {def?.singular}</span>
        </div>
        <div key={creating.nonce} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <BillingCreateWorkspace isDark={isDark} moduleKey={creating.moduleKey} initialReferences={creating.prefill} initialPrompt={creating.prompt}
            onCancel={() => setCreating(null)}
            onOpenRecord={(key, id) => onNavigate({ billing: { moduleKey: key, view: "detail", id } })}
            onOpenHistory={() => onNavigate({ billing: { moduleKey: creating.moduleKey, view: "history" } })}
            onSwitchModule={(key, prompt) => create(key, creating.prefill, prompt)}
            onCreated={res => {
              resetResults();
              if (creating.moduleKey === "um-usage-products" && res?.root?.id) { setProductId(res.root.id); setStep("model"); }
              else cfg.reload();
            }} />
        </div>
      </div>
    );
  }

  /* ── Record Created-style screen after an activation ── */
  if (done) {
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel={done.kind === "product" ? "Usage Product" : "Record"}
        title={done.title}
        recordId={done.recordId}
        recordName={done.recordName}
        salesforceUrl={done.salesforceUrl}
        message={done.message}
        onReturn={() => setDone(null)}
        returnLabel="Back to Configure Usage Product"
      >
        {done.kind === "product" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {activation && <CodeBlock isDark={isDark} data={activation.raw} label="Salesforce response" />}
            {config && <ReviewSummary isDark={isDark} config={config} compact />}
          </div>
        )}
      </RecordSuccessScreen>
    );
  }

  /* ── Preview Record: Usage Product Activation ── */
  if (confirmActivate && config) {
    const grants = config.resources.reduce((n, r) => n + r.grants.length, 0);
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Usage Product Activation"
        recordName={config.product.name}
        icon="zap"
        color="#00C875"
        fields={[
          { label: "Product", value: `${config.product.name}${config.product.code ? ` · ${config.product.code}` : ""}` },
          { label: "Usage model", value: config.product.usageModelLabel ?? "not set" },
          { label: "Usage resource associations", value: String(config.resources.length) },
          { label: "Grants", value: String(grants) },
          { label: "Rate card entries", value: String(config.rateCardEntries.length) },
          { label: "Selling models", value: config.sellingModels.map(s => s.name).filter(Boolean).join(", ") || "—" },
        ]}
        checks={[
          { ok: !!validation?.success, text: validation?.success ? "Salesforce Usage Product Validation passed." : "Run Validate first — Salesforce validation must pass." },
          ...readiness.filter(c => c.status !== "ok").map(c => ({ ok: false, icon: c.status === "error" ? "x" : "info", text: `${c.label}: ${c.detail}` })),
          { ok: false, icon: "alert", text: "Calls Salesforce's Usage Product Activation API. Salesforce validates the product again first; Active records can't go back to Draft." },
        ]}
        checksTitle="PRE-ACTIVATION CHECKS"
        saving={busy === "activate"}
        savingLabel="Activating…"
        createLabel="Activate in Salesforce"
        disabled={!validation?.success || overview?.businessApis.activate === "unavailable"}
        error={error ? <><strong>{error.title}:</strong> {error.message}</> : undefined}
        onBack={() => { if (!busy) { setConfirmActivate(false); setError(null); } }}
        onCreate={() => { void activate(); }}
      >
        <ReviewSummary isDark={isDark} config={config} compact />
        {error && <ErrorPanel isDark={isDark} error={error} />}
      </RecordPreviewScreen>
    );
  }

  /* ── Preview Record: set one record Active ── */
  if (activating) {
    const adef = getBillingModule(activating.moduleKey);
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel={adef?.singular ?? "Record"}
        recordName={activating.label}
        icon={adef?.icon ?? "check"}
        color="#00C875"
        fields={[
          { label: "Record", value: activating.label },
          { label: "Object", value: adef?.candidates[0] ?? activating.moduleKey },
          { label: "Status", value: <><span style={{ textDecoration: "line-through", opacity: 0.6 }}>Draft</span> → <strong>Active</strong></> },
          { label: "Salesforce Id", value: activating.id },
        ]}
        checks={[
          { ok: true, icon: "info", text: "Salesforce's validation needs usage resource associations and rate card entries Active." },
          { ok: false, icon: "alert", text: "An Active record can't go back to Draft (only to Inactive)." },
        ]}
        checksTitle="PRE-SAVE CHECKS"
        saving={busy === "model"}
        savingLabel="Saving…"
        createLabel="Set Active"
        error={error ? <><strong>{error.title}:</strong> {error.message}</> : undefined}
        onBack={() => { if (!busy) { setActivating(null); setError(null); } }}
        onCreate={() => { void setActive(); }}
      >
        {error && <ErrorPanel isDark={isDark} error={error} />}
      </RecordPreviewScreen>
    );
  }

  const stepIndex = SETUP_STEPS.findIndex(s => s.id === step);
  const next = SETUP_STEPS[stepIndex + 1]?.id;

  // Each block is a Record Form section card (components/forms/RecordForm.tsx) — same look as every create/edit form.
  let sectionIndex = 0;
  const section = (title: string, body: ReactNode, actions?: ReactNode) => (
    <RecordSection key={title} isDark={isDark} index={sectionIndex++} columns={0} icon={SECTION_ICON[step] ?? "layers"} label={title} right={actions ? <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{actions}</div> : undefined}>{body}</RecordSection>
  );
  const empty = (text: string) => <div style={{ fontSize: 12.5, color: t.dim }}>{text}</div>;
  const recordLink = (sobject: string, id: string, label: string) => {
    const key = usageModuleForSobject(sobject);
    return (
      <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        {key ? <button onClick={() => onNavigate({ billing: { moduleKey: key, view: "detail", id } })} style={{ background: "transparent", border: "none", padding: 0, color: t.accent, fontWeight: 700, cursor: "pointer", fontSize: 12.5 }}>{label}</button> : <b style={{ color: t.heading }}>{label}</b>}
        {sfUrl(instanceUrl, sobject, id) && <a href={sfUrl(instanceUrl, sobject, id)!} target="_blank" rel="noopener noreferrer" title="Open in Salesforce" style={{ color: t.dim, display: "inline-flex" }}><Ic n="external-link" s={12} /></a>}
      </span>
    );
  };
  // Draft rows: confirm-and-activate here, or open the record's edit page.
  const rowActions = (moduleKey: string, id: string, status: string | null, label: string) => (
    <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
      {status === "Draft" && <GhostButton isDark={isDark} label="Set Active" icon="check" disabled={!!busy} onClick={() => { setError(null); setActivating({ moduleKey, id, label }); }} />}
      <GhostButton isDark={isDark} label="Edit" icon="edit" onClick={() => onNavigate({ billing: { moduleKey, view: "edit", id } })} />
    </span>
  );
  const table = (head: string[], rows: ReactNode[][]) => (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
        <thead><tr>{head.map(h => <th key={h} style={{ textAlign: "left", padding: "6px 8px", color: t.dim, fontWeight: 700, borderBottom: `1px solid ${t.border}`, whiteSpace: "nowrap" }}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={{ padding: "6px 8px", color: t.body, borderBottom: `1px solid ${t.border}55`, verticalAlign: "top" }}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
  const stepIssues = (s: UsageSetupStep) => {
    const list = byStep.get(s);
    return list?.length ? <IssueBlock isDark={isDark} issues={list} instanceUrl={instanceUrl} onNavigate={onNavigate} /> : null;
  };
  const needProduct = !config && <Notice isDark={isDark} tone="info">Select or create the product first (step 1).</Notice>;

  const body = (() => {
    switch (step) {
      case "product": return (
        <>
          {config && section("Selected product", <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
            <div>{recordLink("Product2", config.product.id, config.product.name)} {config.product.code && <span style={{ color: t.dim }}>· {config.product.code}</span>}</div>
            <div style={{ color: t.dim }}>Usage model: <b style={{ color: t.heading }}>{config.product.usageModelLabel ?? "not set"}</b> · {config.product.isActive ? "Active" : "Inactive"}</div>
          </div>, <GhostButton isDark={isDark} label="Change product" icon="refresh" onClick={() => { setProductId(null); resetResults(); }} />)}
          {!config && section("Select an existing product", <ProductSearch isDark={isDark} onPick={id => { setProductId(id); resetResults(); setStep("model"); }} />)}
          {section("Or create a new usage product", <div style={{ fontSize: 12.5, color: t.body }}>Describe it to the AI or fill the form — the product, its selling model, usage resource associations, grant and policy are created together. Create its units, usage resource and policies first (sidebar 1–3); the examples below give every prompt in order.</div>,
            <PrimaryButton isDark={isDark} label="Create usage product" icon="plus" onClick={() => create("um-usage-products")} />)}
          <UsageRecipes isDark={isDark} defaultOpen={!config} />
          {stepIssues("product")}
        </>
      );
      case "model": return needProduct || (
        <>
          {section("Usage Model Type", <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12.5, color: t.body }}>Current: <b style={{ color: t.heading }}>{config!.product.usageModelLabel ?? "not set"}</b></div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
              {(overview?.usageModelTypes ?? USAGE_MODEL_TYPES).map(o => {
                const sel = (modelDraft || config!.product.usageModelType) === o.value;
                return (
                  <button key={o.value} onClick={() => setModelDraft(o.value)} style={{ textAlign: "left", padding: 10, borderRadius: 10, cursor: "pointer", border: `1px solid ${sel ? t.accent : t.border}`, background: sel ? `${t.accent}14` : t.surface, color: t.body }}>
                    <div style={{ fontWeight: 800, color: t.heading, fontSize: 13 }}>{o.label}</div>
                    <div style={{ fontSize: 11.5, color: t.dim, marginTop: 3 }}>{USAGE_MODEL_TYPES.find(x => x.value === o.value)?.description ?? o.value}</div>
                  </button>
                );
              })}
            </div>
          </div>, modelDraft && modelDraft !== config!.product.usageModelType ? <PrimaryButton isDark={isDark} label={busy === "model" ? "Saving…" : "Save to Salesforce"} icon="check" disabled={!!busy} onClick={() => setConfirmModel(true)} /> : undefined)}
          <Notice isDark={isDark} tone="info">This app supports Anchor usage products only — a subscription with included usage (a Grant) and overage rated on a rate card.</Notice>
        </>
      );
      case "selling-models": return needProduct || (
        <>
          {section("Product selling models", config!.sellingModels.length ? table(["Selling model", "Type", "Default"], config!.sellingModels.map(s => [recordLink("ProductSellingModelOption", s.id, s.name ?? s.modelId ?? s.id), s.type ?? "—", s.isDefault ? "Yes" : "—"])) : empty("No selling model yet."),
            available("um-product-selling-model-options") ? <PrimaryButton isDark={isDark} label="Add selling model" icon="plus" onClick={() => create("um-product-selling-model-options", { Product2Id: product! })} /> : undefined)}
          {section("Price book entries", config!.pricebookEntries.length ? table(["Price book", "Selling model", "Unit price", "Active"], config!.pricebookEntries.map(p => [recordLink("PricebookEntry", p.id, p.pricebook ?? p.id), p.modelName ?? "—", p.unitPrice ?? "—", p.isActive ? "Yes" : "No"])) : empty("No price book entry yet."),
            <GhostButton isDark={isDark} label="Add price book entry" icon="plus" onClick={() => create("um-pricebook-entries", { Product2Id: product! })} />)}
          {stepIssues("selling-models")}
        </>
      );
      case "resources": return (
        <>
          {config && section("Usage resources on this product", config.resources.length ? table(["Usage resource", "Code", "Category", "Status", "Unit class", "Default unit", ""], config.resources.filter(r => r.resource).map(r => [recordLink("UsageResource", r.resource!.id, r.resource!.name ?? r.resource!.id), r.resource!.code ?? "—", r.resource!.category ?? "—", <StatusPill key="s" isDark={isDark} status={r.resource!.status} />, refName(r.resource!.unitClass), refName(r.resource!.defaultUnit), rowActions("um-usage-resources", r.resource!.id, r.resource!.status, r.resource!.name ?? "Usage resource")])) : empty("None associated yet — associate them in Product Usage Resources."))}
          {section("Create a usage resource", <div style={{ fontSize: 12.5, color: t.body }}>Only needed when the resource doesn&apos;t exist yet. Existing resources are picked when you associate them with the product (next steps).</div>,
            <PrimaryButton isDark={isDark} label="Create usage resource" icon="plus" onClick={() => create("um-usage-resources")} />)}
          {stepIssues("resources")}
        </>
      );
      case "units": return (
        <>
          {section("Units of measure", <div style={{ fontSize: 12.5, color: t.body }}>Usage resources are measured in a unit inside a unit class (e.g. API Usage: Calls). Grants need the unit class; rate card entries need the rate unit.</div>,
            <><PrimaryButton isDark={isDark} label="Create unit class" icon="plus" onClick={() => create("um-unit-of-measure-classes")} /><GhostButton isDark={isDark} label="Create unit" icon="plus" onClick={() => create("um-units-of-measure")} /></>)}
          {stepIssues("units")}
        </>
      );
      case "associations": return needProduct || (
        <>
          {section("Product usage resources", config!.resources.length ? table(["Usage resource", "Status", "Effective start", "Optional", ""], config!.resources.map(r => [recordLink("ProductUsageResource", r.purId, r.resource?.name ?? r.purName ?? r.purId), <StatusPill key="s" isDark={isDark} status={r.status} />, localDate(r.effectiveStart), r.isOptional ? "Yes" : "—", rowActions("um-product-usage-resources", r.purId, r.status, r.purName ?? r.resource?.name ?? "Product usage resource")])) : empty("No usage resource is associated with the product yet."),
            <PrimaryButton isDark={isDark} label="Associate usage resource" icon="link" onClick={() => create("um-product-usage-resources", { ProductId: product! })} />)}
          {stepIssues("associations")}
        </>
      );
      case "grants": return needProduct || (
        <>
          {config!.resources.length === 0 && <Notice isDark={isDark} tone="info">Grants belong to a product usage resource — associate a usage resource first.</Notice>}
          {config!.resources.map(r => section(`Grants · ${r.resource?.name ?? r.purName ?? r.purId}`,
            r.grants.length ? table(["Grant", "Type", "Quantity", "Unit", "Drawdown", "Validity", "Refresh", "Rollover", "Status", ""], r.grants.map(g => [recordLink("ProductUsageGrant", g.id, g.label ?? g.name ?? g.id), g.type ?? "—", g.quantity ?? "—", refName(g.unit ?? g.unitClass), g.drawdownOrder ?? "—", g.validityUnit ? `${g.validityTerm ?? ""} ${g.validityUnit}` : "—", refName(g.renewalPolicy), refName(g.rolloverPolicy), <StatusPill key="s" isDark={isDark} status={g.status} />, rowActions("um-product-usage-grants", g.id, g.status, g.label ?? g.name ?? "Grant")])) : empty("No grant — every unit consumed is rated."),
            <GhostButton isDark={isDark} label="Add grant" icon="plus" onClick={() => create("um-product-usage-grants", { ProductUsageResourceId: { id: r.purId, name: r.purName ?? r.resource?.name ?? r.purId, sobject: "ProductUsageResource", moduleKey: "um-product-usage-resources" } })} />))}
          {stepIssues("grants")}
        </>
      );
      case "policies": return needProduct || (
        <>
          {config!.resources.map(r => section(`Policies · ${r.resource?.name ?? r.purName ?? r.purId}`,
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {r.policies.length ? table(["Product-level policy", "Aggregation", "Overage", "Rating frequency", "Selling model"], r.policies.map(p => [recordLink("ProductUsageResourcePolicy", p.id, p.name ?? p.id), refName(p.aggregation), refName(p.overage), refName(p.ratingFrequency), refName(p.sellingModel)])) : empty("No product-level policy.")}
              {r.resourcePolicies.length > 0 && table(["Resource-level policy (all products)", "Aggregation", "Overage", "Rating frequency"], r.resourcePolicies.map(p => [recordLink("UsageResourcePolicy", p.id, p.name ?? p.id), refName(p.aggregation), refName(p.overage), refName(p.ratingFrequency)]))}
            </div>,
            <>
              {available("um-product-usage-resource-policies") && <GhostButton isDark={isDark} label="Add product policy" icon="plus" onClick={() => create("um-product-usage-resource-policies", { ProductUsageResourceId: { id: r.purId, name: r.purName ?? r.resource?.name ?? r.purId, sobject: "ProductUsageResource", moduleKey: "um-product-usage-resources" } })} />}
              {r.resource && available("um-usage-resource-policies") && <GhostButton isDark={isDark} label="Add resource policy" icon="plus" onClick={() => create("um-usage-resource-policies", { UsageResourceId: { id: r.resource!.id, name: r.resource!.name ?? r.resource!.id, sobject: "UsageResource", moduleKey: "um-usage-resources" } })} />}
            </>))}
          {config!.bindingPolicies.length > 0 && section("Grant binding", table(["Policy", "Binding", "Target"], config!.bindingPolicies.map(b => [recordLink("UsagePrdGrantBindingPolicy", b.id, b.name ?? b.id), b.bindingType ?? "—", b.targetType ?? "—"])))}
          {section("Create a policy record", <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {POLICY_MODULES.filter(available).map(k => <GhostButton key={k} isDark={isDark} label={getBillingModule(k)!.singular} icon="plus" onClick={() => create(k, k === "um-grant-binding-policies" ? { Product2Id: product! } : undefined)} />)}
          </div>)}
          <Notice isDark={isDark} tone="info">Not every policy applies to every usage model — Salesforce&apos;s validation (Validate step) reports policies a model requires or rejects.</Notice>
          {stepIssues("policies")}
        </>
      );
      case "rates": return needProduct || (
        <>
          {section("Rate card entries", config!.rateCardEntries.length ? table(["Entry", "Rate card", "Card type", "Usage resource", "Selling model", "Rate", "Unit", "Tiers", "Status", ""], config!.rateCardEntries.map(e => [recordLink("RateCardEntry", e.id, e.name ?? e.id), e.rateCard ? recordLink("RateCard", e.rateCard.id, e.rateCard.name ?? e.rateCard.id) : "—", e.rateCard?.type ?? "—", refName(e.resource), refName(e.sellingModel), e.rate ?? "—", refName(e.unit), e.tiers || "—", <StatusPill key="s" isDark={isDark} status={e.status} />, rowActions("um-rate-card-entries", e.id, e.status, e.name ?? "Rate card entry")])) : empty("No rate card entry for this product or its usage resources."),
            <>
              <PrimaryButton isDark={isDark} label="Create rate card" icon="plus" onClick={() => create("um-rate-cards")} />
              <GhostButton isDark={isDark} label="Add rate card entry" icon="plus" onClick={() => create("um-rate-card-entries", { ProductId: product! })} />
            </>)}
          {config!.priceBookRateCards.length > 0 && section("Price book rate cards", table(["Price book", "Rate card"], config!.priceBookRateCards.map(p => [refName(p.pricebook), refName(p.rateCard)])))}
          <GhostButton isDark={isDark} label="Attach a rate card to a price book" icon="book-open" onClick={() => create("um-price-book-rate-cards")} />
          {stepIssues("rates")}
        </>
      );
      case "review": return needProduct || (
        <>
          <ReviewSummary isDark={isDark} config={config!} />
          {section("App completeness checks", <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {readiness.map(c => (
              <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 12.5 }}>
                <span style={{ fontWeight: 800, color: c.status === "ok" ? "#00C875" : c.status === "error" ? t.error : c.status === "warning" ? t.warn : t.accent, minWidth: 16 }}>{c.status === "ok" ? "✓" : c.status === "error" ? "✗" : c.status === "warning" ? "!" : "i"}</span>
                <span style={{ color: t.heading, fontWeight: 700, minWidth: 170 }}>{c.label}</span>
                <span style={{ color: t.body, flex: 1 }}>{c.detail}</span>
                {c.status !== "ok" && <button onClick={() => setStep(c.step)} style={{ background: "transparent", border: "none", color: t.accent, cursor: "pointer", fontSize: 12, fontWeight: 700 }}>Fix →</button>}
              </div>
            ))}
            <div style={{ fontSize: 11.5, color: t.dim, marginTop: 4 }}>These are the app&apos;s own checks on what Salesforce returned. Only Salesforce&apos;s validation (next step) decides whether the product can be activated.</div>
          </div>)}
          {config!.unavailable.length > 0 && <Notice isDark={isDark} tone="warn">Not in this org: {config!.unavailable.join(", ")}.</Notice>}
          {stepIssues("review")}
        </>
      );
      case "validate": return needProduct || (
        <>
          {section("Salesforce Usage Product Validation", <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12.5, color: t.body }}>Runs Salesforce&apos;s Usage Product Validation API on <b>{config!.product.name}</b>. Validation doesn&apos;t change any record.</div>
            {overview?.businessApis.validate === "unavailable" && <Notice isDark={isDark} tone="warn">This org doesn&apos;t expose the Usage Product Validation API.</Notice>}
            {validation && <ValidationResultView isDark={isDark} result={validation} instanceUrl={instanceUrl} onNavigate={onNavigate} onFix={setStep} />}
          </div>, <PrimaryButton isDark={isDark} label={busy === "validate" ? "Validating…" : validation ? "Validate again" : "Validate in Salesforce"} icon="check-circle" disabled={!!busy} onClick={validate} />)}
        </>
      );
      case "activate": return needProduct || (
        <>
          {section("Salesforce Usage Product Activation", <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12.5, color: t.body }}>Activates <b>{config!.product.name}</b> and its related usage records through Salesforce&apos;s Usage Product Activation API. Salesforce validates the product again first; activation runs only if that validation passes.</div>
            {!validation && <Notice isDark={isDark} tone="info">Run Validate first to see what Salesforce reports.</Notice>}
            {validation && !validation.success && <Notice isDark={isDark} tone="error">Salesforce validation reported errors — fix them before activating.</Notice>}
            {activation && (activation.success
              ? activation.activatedProductIds.length
                ? <Notice isDark={isDark} tone="ok">Salesforce activated the usage product ({activation.activatedProductIds.join(", ")}). Statuses below are re-read from Salesforce.</Notice>
                : <Notice isDark={isDark} tone="info">Salesforce accepted the request but activated nothing. Its related usage records were already Active, so the product is ready as it is. Statuses below are re-read from Salesforce.</Notice>
              : <Notice isDark={isDark} tone="error">Salesforce did not activate the product. {activation.errors.map(e => `${e.code ? `${e.code}: ` : ""}${e.message}`).join(" · ") || `HTTP ${activation.httpStatus}`}</Notice>)}
            {activation && <CodeBlock isDark={isDark} data={activation.raw} label="Salesforce response" />}
            {config && <ReviewSummary isDark={isDark} config={config} compact />}
          </div>, <PrimaryButton isDark={isDark} label={busy === "activate" ? "Activating…" : "Activate in Salesforce"} icon="zap" disabled={!!busy || !validation?.success || overview?.businessApis.activate === "unavailable"} onClick={() => { setError(null); setConfirmActivate(true); }} />)}
          <UsageLookupTables isDark={isDark} />
        </>
      );
      default: return null;
    }
  })();

  const prev = SETUP_STEPS[stepIndex - 1]?.id;
  const okChecks = readiness.filter(c => c.status === "ok").length;
  return (
    <RecordFormShell
      header={<RecordFormHeader isDark={isDark} icon="activity" color="#00C875" title={config ? `Configure Usage Product — ${config.product.name}` : "Configure Usage Product"}
        subtitle={`${stepIndex + 1}. ${SETUP_STEPS[stepIndex].label} — ${SETUP_STEPS[stepIndex].hint}`}
        progress={readiness.length ? { filled: okChecks, total: readiness.length } : null} />}
      footer={<RecordFormFooter isDark={isDark}
        left={prev ? <GhostButton isDark={isDark} label="Previous step" icon="arrow-left" onClick={() => setStep(prev)} /> : undefined}>
        {productId && <GhostButton isDark={isDark} label={cfg.loading ? "Refreshing…" : "Refresh from Salesforce"} icon="refresh" onClick={() => { resetResults(); cfg.reload(); }} />}
        {next && <PrimaryButton isDark={isDark} label="Next step" icon="arrow-right" disabled={!config && step !== "product"} onClick={() => setStep(next)} />}
      </RecordFormFooter>}>
    <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
      <nav aria-label="Setup steps" style={{ width: 230, flexShrink: 0, borderRight: `1px solid ${t.border}`, overflowY: "auto", padding: "12px 8px" }}>
        {SETUP_STEPS.map((s, i) => {
          const active = s.id === step;
          const issueCount = s.id !== "validate" && s.id !== "activate" ? byStep.get(s.id)?.filter(x => x.severity === "error").length ?? 0 : 0;
          return (
            <button key={s.id} onClick={() => setStep(s.id)} style={{ display: "flex", gap: 8, alignItems: "flex-start", width: "100%", textAlign: "left", padding: "7px 9px", borderRadius: 9, border: "none", cursor: "pointer", background: active ? `${t.accent}16` : "transparent", color: active ? t.accent : t.body, marginBottom: 2 }}>
              <span style={{ width: 20, height: 20, borderRadius: 999, fontSize: 11, fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", border: `1px solid ${active ? t.accent : t.border}`, flexShrink: 0 }}>{i + 1}</span>
              <span style={{ fontSize: 12.5, fontWeight: 700, flex: 1 }}>{s.label}{issueCount > 0 && <span style={{ color: t.error, marginLeft: 6 }}>● {issueCount}</span>}</span>
            </button>
          );
        })}
      </nav>
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <RecordFormBody>
        {cfg.loading && !config && <div style={{ display: "flex", gap: 8, alignItems: "center", color: t.dim, fontSize: 12.5 }}><Spinner isDark={isDark} size={13} /> Reading the product&apos;s configuration from Salesforce…</div>}
        {cfg.error && <ErrorPanel isDark={isDark} error={cfg.error} />}
        {error && <ErrorPanel isDark={isDark} error={error} />}
        {body}
        {productId && <JsonPreviewSection isDark={isDark} data={{
          productId,
          setUsageModelType: { request: `PATCH /api/usage/products/${productId}/model`, body: { usageModelType: modelDraft || config?.product.usageModelType || null, confirm: true } },
          validate: { request: `POST /api/usage/products/${productId}/validate` },
          activate: { request: `POST /api/usage/products/${productId}/activate`, body: { confirm: true } },
        }} />}
      </RecordFormBody>
      </div>
    </div>
      {confirmModel && config && (
        <Modal isDark={isDark} title="Change the usage model type?" tone="warn" actions={<>
          <GhostButton isDark={isDark} label="Cancel" icon="x" onClick={() => setConfirmModel(false)} />
          <PrimaryButton isDark={isDark} label="Save to Salesforce" icon="check" onClick={saveModel} />
        </>}>
          <div>Sets <b>{config.product.name}</b>&apos;s Usage Model Type to <b>{(overview?.usageModelTypes ?? USAGE_MODEL_TYPES).find(o => o.value === modelDraft)?.label ?? modelDraft}</b> in Salesforce.</div>
        </Modal>
      )}
    </RecordFormShell>
  );
}

const SECTION_ICON: Partial<Record<StepId, string>> = { product: "package", model: "sliders", "selling-models": "dollar-sign", resources: "database", units: "table", associations: "link", grants: "star", policies: "shield", rates: "list", review: "eye", validate: "check-circle", activate: "zap" };

function ProductSearch({ isDark, onPick }: { isDark: boolean; onPick: (id: string) => void }) {
  const t = tokens(isDark);
  const [term, setTerm] = useState("");
  const [rows, setRows] = useState<{ id: string; name: string; code?: string | null }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  async function search() {
    setBusy(true); setError(null);
    try { setRows((await quoteApiPost<{ matches: { id: string; name: string; code?: string | null }[] }>("Search products", "/api/billing/reference/search", { objectType: "Product2", term })).matches); }
    catch (e) { setError(toErrorPanelData(e, "Product search failed")); }
    finally { setBusy(false); }
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <input aria-label="Search products" value={term} onChange={e => setTerm(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void search(); }} placeholder="Product name or code" style={{ ...inputStyle(t), flex: 1 }} />
        <PrimaryButton isDark={isDark} label={busy ? "Searching…" : "Search Salesforce"} icon="search" disabled={busy} onClick={search} />
      </div>
      {error && <ErrorPanel isDark={isDark} error={error} />}
      {rows && (rows.length ? rows.map(r => (
        <button key={r.id} onClick={() => onPick(r.id)} style={{ textAlign: "left", padding: "8px 10px", borderRadius: 9, border: `1px solid ${t.border}`, background: t.surface, color: t.heading, cursor: "pointer", fontSize: 12.5, fontWeight: 700 }}>
          {r.name} {r.code && <span style={{ color: t.dim, fontWeight: 500 }}>· {r.code}</span>}
        </button>
      )) : <div style={{ fontSize: 12.5, color: t.dim }}>No products match.</div>)}
    </div>
  );
}

function ReviewSummary({ isDark, config, compact }: { isDark: boolean; config: UsageProductConfig; compact?: boolean }) {
  const t = tokens(isDark);
  const line = (label: string, value: ReactNode) => <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: 10, fontSize: 12.5 }}><span style={{ color: t.dim, fontWeight: 600 }}>{label}</span><span style={{ color: t.heading }}>{value}</span></div>;
  return (
    <Panel isDark={isDark} title={compact ? "Current configuration" : "Complete configuration (from Salesforce)"}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {line("Product", <>{config.product.name}{config.product.code ? ` · ${config.product.code}` : ""} · {config.product.isActive ? "Active" : "Inactive"} · <a href={config.product.salesforceUrl} target="_blank" rel="noopener noreferrer" style={{ color: t.accent }}>Salesforce</a></>)}
        {line("Usage model", config.product.usageModelLabel ?? "not set")}
        {line("Selling models", config.sellingModels.map(s => s.name).filter(Boolean).join(", ") || "—")}
        {config.resources.map(r => <div key={r.purId}>{line(`Resource · ${r.resource?.name ?? r.purName}`, <span>
          <StatusPill isDark={isDark} status={r.status} /> {r.grants.length} grant(s){r.grants.length ? ` (${r.grants.map(g => `${g.quantity ?? "?"} ${g.unit?.name ?? ""} ${g.type ?? ""}`.trim()).join("; ")})` : ""} · {r.policies.length + r.resourcePolicies.length} policy record(s)
        </span>)}</div>)}
        {line("Rate card entries", config.rateCardEntries.length ? config.rateCardEntries.map(e => `${e.resource?.name ?? e.product?.name ?? e.name}: ${e.rate ?? "?"} / ${e.unit?.name ?? "unit"} [${e.status ?? "—"}]`).join("; ") : "—")}
      </div>
    </Panel>
  );
}

function IssueBlock({ isDark, issues, instanceUrl, onNavigate }: { isDark: boolean; issues: UsageValidationIssue[]; instanceUrl: string | null; onNavigate: (t: BillingNavTarget) => void }) {
  const t = tokens(isDark);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {issues.map((i, n) => (
        <div key={n} style={{ padding: "8px 10px", borderRadius: 10, border: `1px solid ${(i.severity === "error" ? t.error : t.warn)}55`, background: `${i.severity === "error" ? t.error : t.warn}0F`, fontSize: 12.5, color: t.body }}>
          <div><b style={{ color: i.severity === "error" ? t.error : t.warn }}>{i.severity === "error" ? "Error" : "Warning"}</b>{i.ruleName ? <span style={{ color: t.dim }}> · {i.ruleName}</span> : null}{i.code ? <span style={{ color: t.dim }}> · {i.code}</span> : null}</div>
          <div style={{ marginTop: 3 }}>{i.message}</div>
          {(i.records.length > 0 || i.objects.length > 0) && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 5 }}>
              {i.records.map((r, k) => {
                const key = usageModuleForSobject(r.sobject);
                return r.id ? (
                  <span key={k} style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
                    {key ? <button onClick={() => onNavigate({ billing: { moduleKey: key, view: "detail", id: r.id! } })} style={{ background: "transparent", border: `1px solid ${t.border}`, borderRadius: 999, padding: "2px 9px", color: t.accent, fontWeight: 700, cursor: "pointer", fontSize: 11.5 }}>{r.sobject} {r.name ?? r.id}</button> : <span>{r.sobject} {r.name ?? r.id}</span>}
                    {instanceUrl && r.sobject && <a href={`${instanceUrl}/lightning/r/${r.sobject}/${r.id}/view`} target="_blank" rel="noopener noreferrer" style={{ color: t.dim, display: "inline-flex" }} title="Open in Salesforce"><Ic n="external-link" s={11} /></a>}
                  </span>
                ) : null;
              })}
              {i.objects.map(o => <span key={o} style={{ fontSize: 11.5, color: t.dim }}>Object: {o}</span>)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ValidationResultView({ isDark, result, instanceUrl, onNavigate, onFix }: { isDark: boolean; result: UsageValidationResult; instanceUrl: string | null; onNavigate: (t: BillingNavTarget) => void; onFix: (s: UsageSetupStep) => void }) {
  const t = tokens(isDark);
  const groups = issuesByStep(result.issues);
  const errors = result.issues.filter(i => i.severity === "error").length;
  const warnings = result.issues.length - errors;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {result.success
        ? <Notice isDark={isDark} tone="ok">Salesforce validation passed{warnings ? ` with ${warnings} warning(s)` : ""}.</Notice>
        : <Notice isDark={isDark} tone="error">Salesforce validation failed: {errors} error(s){warnings ? `, ${warnings} warning(s)` : ""}.</Notice>}
      {[...groups.entries()].map(([step, list]) => (
        <div key={step} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: t.heading }}>{SETUP_STEPS.find(s => s.id === step)?.label ?? step}</span>
            <button onClick={() => onFix(step)} style={{ background: "transparent", border: "none", color: t.accent, cursor: "pointer", fontSize: 12, fontWeight: 700 }}>Go to step →</button>
          </div>
          <IssueBlock isDark={isDark} issues={list} instanceUrl={instanceUrl} onNavigate={onNavigate} />
        </div>
      ))}
      <CodeBlock isDark={isDark} data={result.raw} label="Salesforce response" />
    </div>
  );
}
