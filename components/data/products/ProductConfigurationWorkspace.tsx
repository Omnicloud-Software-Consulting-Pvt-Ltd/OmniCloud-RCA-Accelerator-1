"use client";

import { useEffect, useState } from "react";
import { tokens, ErrorPanel } from "@/components/data/quotes/shared";
import { RecordPreviewScreen, RecordSuccessScreen } from "@/components/forms/RecordReview";
import { JsonPreviewSection, RecordAiPrompt, RecordField, RecordInput, RecordOutlineButton, RecordPrimaryButton, RecordSection, RecordSelect } from "@/components/forms/RecordForm";
import { LoadingRow } from "@/components/data/billing/billingUi";
import { Notice } from "@/components/data/billing/tax/taxUi";
import { quoteApiGet, quoteApiPost, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { toBillingErrorPanel } from "@/lib/billing/client";
import { useNotify } from "@/components/notifications/SalesforceSuccessContext";
import { ProductConfigurationPanel, UpdatePlanView, type UpdatePlanLike } from "@/components/data/products/ProductConfigViews";
import type { ProductConfiguration, RecordRef, RelationKey, RelationRequest } from "@/lib/products/revenueConfig";
import { taxConfigPromptGuides } from "@/lib/ai/promptGuides/taxConfig";

/**
 * Products → Product Configuration: the central configuration view of a Revenue Cloud product. Show it ("Show me the
 * configuration of X"), or change ONLY what is asked ("Update X and assign the OmniCloud India Tax Policy", "Change the Unit of
 * Measure to Each", "Change the price to 2500") — every change is previewed before → after and executed only after confirmation,
 * then re-read from Salesforce.
 */

interface Change { relations?: RelationRequest; ids?: Partial<Record<RelationKey, string>>; unitOfMeasure?: string | null; unitPrice?: string | null; priceBook?: string | null }
type Plan = UpdatePlanLike & { productId: string; before: ProductConfiguration };
interface CommandResponse { success: boolean; command: { kind: string }; productId?: string; configuration?: ProductConfiguration; plan?: Plan; error?: string; candidates?: (RecordRef & { code: string | null })[] }
interface ExecuteResponse { success: boolean; after: ProductConfiguration | null; verification: { label: string; expected: string | null; actual: string | null; passed: boolean }[]; errors: string[]; plan: Plan }

const EXAMPLES = [
  "Show me the configuration of OmniCloud Prompt E2E Quantum Laptop 2026",
  "Update OmniCloud Prompt E2E Quantum Laptop 2026 and assign the OmniCloud India Tax Policy.",
  "Change the Unit of Measure to Each.",
  "Assign Billing Policy OmniCloud Prompt E2E Billing Policy.",
  "Change the price to 2500.",
];

export default function ProductConfigurationWorkspace({ isDark, initialProductId, initialPrompt }: { isDark: boolean; initialProductId?: string | null; initialPrompt?: string | null }) {
  const t = tokens(isDark);
  const [ref, setRef] = useState("");
  const [productId, setProductId] = useState<string | null>(initialProductId ?? null);
  const [config, setConfig] = useState<ProductConfiguration | null>(null);
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [change, setChange] = useState<Change | null>(null);
  const [form, setForm] = useState({ taxPolicy: "", billingPolicy: "", unitOfMeasure: "", unitPrice: "" });
  const [uoms, setUoms] = useState<string[] | null>(null);
  const [candidates, setCandidates] = useState<(RecordRef & { code: string | null })[]>([]);
  const [outcome, setOutcome] = useState<ExecuteResponse | null>(null);
  const notifier = useNotify();
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => { quoteApiGet<{ unitsOfMeasure: { value: string }[] }>("Load units of measure", "/api/sf/products/options").then(r => setUoms(r.unitsOfMeasure.map(u => u.value))).catch(() => setUoms(null)); }, []);
  // Opened from Product History → Configuration: read that product once.
  useEffect(() => {
    if (!initialProductId) return;
    let cancelled = false;
    quoteApiGet<{ configuration: ProductConfiguration }>("Product configuration", `/api/sf/products/${encodeURIComponent(initialProductId)}/configuration`)
      .then(r => { if (!cancelled) { setConfig(r.configuration); setProductId(initialProductId); } })
      .catch(err => { if (!cancelled) setError(toBillingErrorPanel(err, "Could not read the product configuration")); });
    return () => { cancelled = true; };
  }, [initialProductId]);
  async function runCommand(text: string, pid: string | null = productId) {
    setBusy("Interpreting the request…"); setError(null); setNote(null); setPlan(null); setOutcome(null); setCandidates([]);
    try {
      const res = await fetch("/api/sf/products/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: text, productId: pid }) });
      const r = (await res.json()) as CommandResponse & { command?: { kind: string; change?: Change } };
      if (!res.ok || !r.success) { setCandidates(r.candidates ?? []); setNote(r.error ?? "The request failed."); return; }
      if (r.command.kind === "create") { setNote("That's a create request — use Products → Create Product (it supports tax and billing configuration too)."); return; }
      if (r.productId) setProductId(r.productId);
      if (r.configuration) setConfig(r.configuration);
      if (r.plan) { setPlan(r.plan); setConfig(r.plan.before); const c = (r.command as { change?: Change }).change ?? {}; setChange({ relations: c.relations, unitOfMeasure: c.unitOfMeasure ?? null, unitPrice: c.unitPrice ?? null, priceBook: c.priceBook ?? null, ids: {} }); setPreviewing(true); }
    } catch (err) { setError(toBillingErrorPanel(err, "The product request failed")); }
    finally { setBusy(null); }
  }
  async function preview(next: Change) {
    if (!productId) return;
    setBusy("Building the preview…"); setError(null); setOutcome(null);
    try { const r = await quoteApiPost<{ plan: Plan }>("Preview product changes", `/api/sf/products/${encodeURIComponent(productId)}/configuration`, { action: "preview", change: next }); setPlan(r.plan); setChange(next); setConfig(r.plan.before); setPreviewing(true); }
    catch (err) { setError(toBillingErrorPanel(err, "The preview failed")); }
    finally { setBusy(null); }
  }
  async function execute() {
    if (!productId || !change) return;
    setBusy("Applying the changes in Salesforce and re-reading the product…"); setError(null);
    try {
      const res = await fetch(`/api/sf/products/${encodeURIComponent(productId)}/configuration`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "execute", change }) });
      const r = (await res.json()) as ExecuteResponse & { error?: string };
      if (!res.ok && !r.plan) { setNote(r.error ?? "Nothing was changed."); return; }
      setOutcome(r); setPlan(r.plan); if (r.after) setConfig(r.after);
      if (r.success) notifier.success("Product Configuration Updated", `${r.after?.product?.name ?? "The product"} was updated in Salesforce and re-read to verify the change.`, { module: "Products", records: r.after ? [{ objectApiName: "Product2", recordId: r.after.product.id, recordName: r.after.product.name, salesforceUrl: "" }] : [] });
      else if (r.errors.length) notifier.error("Product Configuration Not Fully Applied", r.errors[0], { module: "Products" });
    } catch (err) { setError(toBillingErrorPanel(err, "The update failed")); }
    finally { setBusy(null); }
  }
  const blankForm = { taxPolicy: "", billingPolicy: "", unitOfMeasure: "", unitPrice: "" };
  /** Back to the configuration view of the same product (keeps the re-read configuration). */
  function backToConfiguration() { setPreviewing(false); setOutcome(null); setPlan(null); setChange(null); setNote(null); setError(null); setForm(blankForm); }
  /** Start over with another product. */
  function resetAll() { backToConfiguration(); setRef(""); setPrompt(""); setProductId(null); setConfig(null); setCandidates([]); }
  const pick = (key: RelationKey, id: string) => { if (change) void preview({ ...change, ids: { ...(change.ids ?? {}), [key]: id } }); };
  const canExecute = !!plan && plan.changes.length > 0 && plan.blockers.length === 0 && !outcome;

  const formChange: Change = { relations: { ...(form.taxPolicy ? { taxPolicy: form.taxPolicy } : {}), ...(form.billingPolicy ? { billingPolicy: form.billingPolicy } : {}) }, unitOfMeasure: form.unitOfMeasure || null, unitPrice: form.unitPrice || null, ids: {} };
  const formDirty = !!(form.taxPolicy || form.billingPolicy || form.unitOfMeasure || form.unitPrice);
  const requestPreview = productId
    ? (plan && change
      ? { request: `POST /api/sf/products/${productId}/configuration`, body: { action: "execute", change } }
      : { request: `POST /api/sf/products/${productId}/configuration`, body: { action: "preview", change: formChange } })
    : { request: "POST /api/sf/products/command", body: { prompt: prompt.trim(), productId } };

  if (outcome?.success) {
    const p = outcome.after?.product ?? config?.product ?? null;
    return (
      <RecordSuccessScreen
        isDark={isDark} objectLabel="Product" title="Product Updated"
        recordId={p?.id ?? productId} recordName={p?.name ?? null}
        message="Applied in Salesforce and re-read to verify the change."
        onCreateAnother={resetAll} createAnotherLabel="+ Update Another Product"
        onReturn={backToConfiguration} returnLabel="Back to Configuration"
      >
        <div style={{ display: "grid", gap: 16 }}>
          <UpdatePlanView isDark={isDark} plan={outcome.plan} />
          {config && <ProductConfigurationPanel isDark={isDark} c={config} verification={outcome.verification} title="Configuration after the change (re-read from Salesforce)" />}
        </div>
      </RecordSuccessScreen>
    );
  }
  if (previewing && plan) {
    const failed = outcome && !outcome.success ? `Not fully applied: ${[...outcome.errors, ...outcome.verification.filter(v => !v.passed).map(v => `${v.label}: expected ${v.expected}, Salesforce has ${v.actual ?? "nothing"}`)].join(" · ")}` : null;
    const previewError = error || note || failed ? (
      <div style={{ display: "grid", gap: 6 }}>
        {error && <ErrorPanel isDark={isDark} error={error} />}
        {note && <div>{note}</div>}
        {failed && <div>{failed}</div>}
      </div>
    ) : undefined;
    return (
      <RecordPreviewScreen
        isDark={isDark} objectLabel="Product Update" icon="package" color="#1E90FF"
        recordName={config?.product.name ?? productId ?? "Product"}
        fields={[
          ...(config?.product.code ? [{ label: "Product Code", value: config.product.code }] : []),
          ...plan.changes.map(c => ({ label: c.label, value: <span>{c.from ?? "—"} → <b>{c.to ?? "—"}</b></span>, span: 2 as const })),
        ]}
        checks={[
          ...plan.changes.map(c => ({ ok: true, icon: "edit", text: <span>{c.label} is saved to <code style={{ fontSize: 11 }}>{c.storage}</code></span> })),
          ...plan.warnings.map(w => ({ ok: false, text: w })),
          ...plan.blockers.map(b => ({ ok: false, icon: "x", text: b })),
          { ok: true, icon: "info", text: "Nothing else on the product is changed; the product is re-read from Salesforce afterwards to verify." },
        ]}
        checksTitle="PRE-UPDATE CHECKS"
        saving={!!busy} error={previewError}
        disabled={!!outcome || plan.blockers.length > 0 || plan.changes.length === 0}
        onBack={() => { setPreviewing(false); if (outcome) setOutcome(null); }}
        onCancel={backToConfiguration}
        onCreate={() => void execute()}
        createLabel="Update Record" savingLabel="Updating…"
      >
        <UpdatePlanView isDark={isDark} plan={plan} onPick={outcome ? undefined : pick} />
        {busy && <LoadingRow isDark={isDark} label={busy} />}
      </RecordPreviewScreen>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <RecordAiPrompt
        isDark={isDark} subject="product change (show / update)" prompt={prompt} onPromptChange={setPrompt}
        onGenerate={() => void runCommand(prompt.trim())} generating={!!busy} generateLabel="Run" rows={2}
        placeholder='e.g. "Update OmniCloud Prompt E2E Quantum Laptop 2026 and assign the OmniCloud India Tax Policy."'
        guide={taxConfigPromptGuides.productConfiguration}
        status={<span className="text-[10.5px]" style={{ color: t.dim }}>Show is read-only · an update shows before → after first and runs after you confirm</span>}
      >
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{EXAMPLES.map(x => <button key={x} type="button" onClick={() => setPrompt(x)} className="text-[10.5px] px-2 py-0.5 rounded-md" style={{ border: `1px solid ${t.border}`, background: "transparent", color: t.dim, cursor: "pointer" }}>{x}</button>)}</div>
      </RecordAiPrompt>

      <RecordSection isDark={isDark} icon="package" label="Product" index={0}
        description="Tax and Billing Policies are Product2 fields; treatments, items and the engine are related records resolved through the policy.">
        <RecordField isDark={isDark} label="Product (name, code or Id)" required span={2}>
          <div className="flex gap-2">
            <div className="flex-1"><RecordInput isDark={isDark} value={ref} onChange={setRef} placeholder="e.g. OmniCloud Prompt E2E Quantum Laptop 2026" /></div>
            <RecordOutlineButton isDark={isDark} label="Show configuration" icon="search" disabled={!ref.trim() || !!busy} onClick={() => void runCommand(`Show me the configuration of ${ref.trim()}`, null)} />
          </div>
        </RecordField>
      </RecordSection>

      {busy && <LoadingRow isDark={isDark} label={busy} />}
      {error && <ErrorPanel isDark={isDark} error={error} />}
      {note && <Notice isDark={isDark} tone="warn">{note}</Notice>}
      {candidates.length > 0 && <Notice isDark={isDark} tone="info"><b>Choose the product:</b> {candidates.map(c => <button key={c.id} type="button" onClick={() => { setRef(c.id); void runCommand(prompt.trim() || `Show me the configuration of ${c.id}`, c.id); }} style={{ marginLeft: 6, fontSize: 11.5, padding: "2px 8px", borderRadius: 6, border: `1px solid ${t.border}`, background: "transparent", color: t.body, cursor: "pointer" }}>{c.name} · {c.code ?? "—"} · {c.id}</button>)}</Notice>}
      {productId && config && (
        <RecordSection isDark={isDark} icon="edit" label="Change Configuration" index={1}
          right={<RecordOutlineButton isDark={isDark} label="Preview changes" icon="eye" disabled={!!busy || !formDirty} onClick={() => void preview(formChange)} />}>
          <RecordField isDark={isDark} label="Tax Policy (name)" apiName="TaxPolicyId"><RecordInput isDark={isDark} value={form.taxPolicy} onChange={v => setForm({ ...form, taxPolicy: v })} placeholder={config.tax.policy.record?.name ?? "not assigned"} /></RecordField>
          <RecordField isDark={isDark} label="Billing Policy (name)" apiName="BillingPolicyId"><RecordInput isDark={isDark} value={form.billingPolicy} onChange={v => setForm({ ...form, billingPolicy: v })} placeholder={config.billing.policy.record?.name ?? "not assigned"} /></RecordField>
          <RecordField isDark={isDark} label="Unit of Measure" apiName="QuantityUnitOfMeasure">
            {uoms
              ? <RecordSelect isDark={isDark} value={form.unitOfMeasure} onChange={v => setForm({ ...form, unitOfMeasure: v })} placeholder={`(unchanged — ${config.product.unitOfMeasure.value ?? "none"})`} options={uoms} />
              : <RecordInput isDark={isDark} value={form.unitOfMeasure} onChange={v => setForm({ ...form, unitOfMeasure: v })} placeholder="validated against Salesforce" />}
          </RecordField>
          <RecordField isDark={isDark} label="Unit Price (Standard Price Book)" apiName="UnitPrice"><RecordInput isDark={isDark} type="number" value={form.unitPrice} onChange={v => setForm({ ...form, unitPrice: v })} placeholder={String(config.revenue.pricebookEntries.find(e => e.pricebook.isStandard)?.unitPrice ?? "")} /></RecordField>
        </RecordSection>
      )}
      {plan && <UpdatePlanView isDark={isDark} plan={plan} onPick={outcome ? undefined : pick} />}
      {canExecute && <div className="flex justify-end"><RecordPrimaryButton isDark={isDark} label="Review & apply…" icon="check" disabled={!!busy} onClick={() => { setNote(null); setError(null); setPreviewing(true); }} /></div>}
      {outcome && <Notice isDark={isDark} tone={outcome.success ? "ok" : "error"}>{outcome.success ? "Applied and verified in Salesforce." : `Not fully applied: ${[...outcome.errors, ...outcome.verification.filter(v => !v.passed).map(v => `${v.label}: expected ${v.expected}, Salesforce has ${v.actual ?? "nothing"}`)].join(" · ")}`}</Notice>}
      {config && <ProductConfigurationPanel isDark={isDark} c={config} verification={outcome?.verification} title={outcome ? "Configuration after the change (re-read from Salesforce)" : "Current configuration (read from Salesforce)"} />}
      <JsonPreviewSection isDark={isDark} data={requestPreview} description="Every update is previewed before → after and only executed after you confirm." />
    </div>
  );
}
