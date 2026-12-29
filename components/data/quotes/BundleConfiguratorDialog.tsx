"use client";

import { useEffect, useMemo, useState } from "react";
import { Ic, tokens, inputStyle, PrimaryButton, GhostButton, formatCurrency } from "@/components/data/quotes/shared";
import { autoSelectComponents, createRootDraft, buildDraftChildrenFromSelection } from "@/lib/quotes/bundles/autoSelect";
import { flattenDraftTree } from "@/lib/quotes/pricing/calc";
import { quoteApiGet, quoteApiPost } from "@/lib/quotes/client/apiClient";
import type {
  BillingPolicyAssignResult, BillingPolicyOption, BillingPolicyOptionsResult, BillingTreatmentValidation,
  BundleComponent, ProductConfigurationResult, QuoteLineItemDraft,
} from "@/lib/quotes/types";
import { Z } from "@/lib/ui/overlay";
import type { PriceEntryChoice } from "@/lib/quotes/catalog/priceEntries";

/** Flatten a BundleComponent tree (all depths) — used to look up each draft node's originating component for its resolved billing-frequency active options. */
function flattenComponents(components: BundleComponent[]): BundleComponent[] {
  return components.flatMap(c => [c, ...flattenComponents(c.children)]);
}

function needsManualBillingFrequency(node: QuoteLineItemDraft): boolean {
  return (node.sellingModelType === "Evergreen" || node.sellingModelType === "TermDefined") && !node.billingFrequency;
}

/** Recursively apply user-chosen billing-frequency overrides (keyed by the originating relationship row) onto a built draft subtree. */
function applyChildBillingFrequencyOverrides(nodes: QuoteLineItemDraft[], overrides: Record<string, string>): void {
  for (const node of nodes) {
    const override = node.relatedComponentId ? overrides[node.relatedComponentId] : undefined;
    if (override) {
      node.billingFrequency = override;
      node.billingFrequencySource = "manual-entry";
    }
    applyChildBillingFrequencyOverrides(node.children, overrides);
  }
}

/** Recursively apply attribute values chosen for bundle components (keyed by the originating relationship row) onto a built draft subtree. */
function applyChildAttributeValues(nodes: QuoteLineItemDraft[], values: Record<string, Record<string, string>>): void {
  for (const node of nodes) {
    const chosen = node.relatedComponentId ? values[node.relatedComponentId] : undefined;
    if (chosen) node.attributeValues = { ...node.attributeValues, ...chosen };
    applyChildAttributeValues(node.children, values);
  }
}

/** Values carried in from a prompt ("2 Laptops with 16 GB RAM at 5% discount"); the seller still confirms them here. */
export interface ConfiguratorInitialValues {
  attributeValues?: Record<string, string>;
  quantity?: number;
  discountPercent?: number;
  notes?: string[];
}

interface AttributePricePreview {
  /** `shared`: the procedure comes from the Reusable Attribute Based Pricing card (priced by the one shared Salesforce procedure). */
  procedure: { id: string; name: string; version: number; publishedToSalesforce: boolean; shared?: boolean } | null;
  breakdown: { basePrice: number; adjustedUnitPrice: number; components: { label: string; amount: number; applied: boolean; skippedReason: string | null }[]; errors: string[] } | null;
}

export default function BundleConfiguratorDialog({ isDark, configuration, onConfirm, onCancel, initial, currency, onChangePriceEntry }: {
  isDark: boolean;
  configuration: ProductConfigurationResult;
  onConfirm: (draft: QuoteLineItemDraft) => void;
  onCancel: () => void;
  initial?: ConfiguratorInitialValues;
  /** Currency to show prices in (the quote/org currency). */
  currency?: string | null;
  /**
   * The seller picked another of the product's prices (price book entry = selling model). The caller re-runs Configure for
   * that entry (selling model, billing frequency and billing treatment all follow it) and reopens this dialog with the
   * values chosen so far. Without it, the Price field is not shown.
   */
  onChangePriceEntry?: (entry: PriceEntryChoice, current: ConfiguratorInitialValues) => void;
}) {
  const t = tokens(isDark);
  const bundle = configuration.bundle;

  const initialSelected = useMemo(() => {
    if (!bundle) return new Set<string>();
    return new Set(autoSelectComponents(bundle.components, bundle.groups).map(c => c.productId));
  }, [bundle]);

  const [selected, setSelected] = useState<Set<string>>(initialSelected);
  const [attributeValues, setAttributeValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const attr of configuration.attributes) if (attr.defaultValue != null) init[attr.attributeId] = attr.defaultValue;
    // Values named in the prompt override the defaults, but only the product's real options.
    for (const attr of configuration.attributes) {
      const v = initial?.attributeValues?.[attr.attributeId];
      if (v && (!attr.options || attr.options.some(o => o.value === v))) init[attr.attributeId] = v;
    }
    return init;
  });

  // §Attribute-based pricing: preview this product's ACTIVE Attribute Pricing Combination procedure for the chosen
  // values (read-only). The line itself is priced with it after the quote lines are created.
  const [pricePreview, setPricePreview] = useState<(AttributePricePreview & { forValues: string }) | null>(null);
  const valuesKey = JSON.stringify(attributeValues);
  useEffect(() => {
    if (configuration.attributes.length === 0) return;
    const attributesByName: Record<string, string> = {};
    for (const a of configuration.attributes) if (attributeValues[a.attributeId]) attributesByName[a.name] = attributeValues[a.attributeId];
    const key = JSON.stringify(attributeValues);
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/pricing-rules/attribute-combination/preview-line", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
        body: JSON.stringify({ productId: configuration.product.id, listPrice: configuration.product.listPrice, quantity: initial?.quantity ?? 1, attributesById: attributeValues, attributesByName }),
      }).then(r => (r.ok ? r.json() : null))
        .then(j => setPricePreview({ ...((j as AttributePricePreview | null) ?? { procedure: null, breakdown: null }), forValues: key }))
        .catch(err => { if ((err as Error)?.name !== "AbortError") setPricePreview({ procedure: null, breakdown: null, forValues: key }); });
    }, 250);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [attributeValues, configuration.attributes, configuration.product.id, configuration.product.listPrice, initial?.quantity]);
  const [billingFrequency, setBillingFrequency] = useState<string | null>(configuration.billingFrequency?.value ?? null);
  const [childBillingFrequencies, setChildBillingFrequencies] = useState<Record<string, string>>({});
  const [recovering, setRecovering] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  // §Fix Billing Policy / Billing Treatment Recovery: held as the full,
  // re-resolvable result (not just a blocked/unblocked boolean) so a
  // successful policy assignment can update outcome/message/blocks in place
  // without reopening the whole dialog.
  const [billingTreatment, setBillingTreatment] = useState<BillingTreatmentValidation | null>(configuration.billingTreatment);
  const [policyOptions, setPolicyOptions] = useState<BillingPolicyOptionsResult | null>(null);
  const [loadingPolicies, setLoadingPolicies] = useState(false);
  const [selectedPolicyId, setSelectedPolicyId] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [assignMessage, setAssignMessage] = useState<string | null>(null);

  // Bundle components (any depth) without a Billing Policy: the seller assigns one here, like for the product itself.
  const [childTreatments, setChildTreatments] = useState<Record<string, BillingTreatmentValidation>>({});
  const [childPolicy, setChildPolicy] = useState<Record<string, string>>({});
  const [childAssigning, setChildAssigning] = useState<string | null>(null);
  const [childAssignMessage, setChildAssignMessage] = useState<Record<string, string>>({});
  const blockedChildren = useMemo(() => {
    if (!bundle) return [] as BundleComponent[];
    const seen = new Set<string>();
    return flattenDraftTree(buildDraftChildrenFromSelection(bundle.components, selected, "preview"))
      .map(n => (n.relatedComponentId ? flattenComponents(bundle.components).find(c => c.relationshipId === n.relatedComponentId) : undefined))
      .filter((c): c is BundleComponent => !!c && !!(childTreatments[c.productId] ?? c.billingTreatment)?.blocks && !seen.has(c.productId) && !!seen.add(c.productId));
  }, [bundle, selected, childTreatments]);
  async function handleAssignChildPolicy(productId: string) {
    const billingPolicyId = childPolicy[productId];
    if (!billingPolicyId) return;
    setChildAssigning(productId);
    try {
      const res = await quoteApiPost<BillingPolicyAssignResult>("Assign billing policy", "/api/quotes/billing-policy/assign", { productId, billingPolicyId });
      setChildAssignMessage(m => ({ ...m, [productId]: res.message }));
      if (res.billingTreatment) setChildTreatments(v => ({ ...v, [productId]: res.billingTreatment! }));
    } catch (err) {
      setChildAssignMessage(m => ({ ...m, [productId]: err instanceof Error ? err.message : "Failed to assign Billing Policy." }));
    } finally { setChildAssigning(null); }
  }

  useEffect(() => {
    if (!(billingTreatment?.blocks || blockedChildren.length > 0) || policyOptions || loadingPolicies) return;
    setLoadingPolicies(true);
    quoteApiGet<BillingPolicyOptionsResult>("List Billing Policies", "/api/quotes/billing-policy/options")
      .then(setPolicyOptions)
      .catch(() => setPolicyOptions({ policies: [], orgSetupUrl: null }))
      .finally(() => setLoadingPolicies(false));
  }, [billingTreatment, blockedChildren.length, policyOptions, loadingPolicies]);

  const missingRequiredAttrs = configuration.attributes.filter(a => a.required && !attributeValues[a.attributeId]);
  // §Automatic Billing Frequency Resolution: only ever a fallback — this only
  // becomes true when resolveBillingFrequency() genuinely couldn't determine
  // a value (empty activeOptions is a separate, rarer "no picklist at all" case).
  const needsBillingFrequency = !!configuration.sellingModel.chosen?.requiresBillingFrequency && !billingFrequency;
  const billingFrequencyOptions = configuration.billingFrequency?.activeOptions ?? [];

  // Bundle children whose own auto-resolution also failed — resolved against
  // the SAME final draft tree buildDraftChildrenFromSelection() will produce,
  // so this can never disagree with what's actually about to be submitted.
  const componentByRelationshipId = useMemo(() => {
    const map = new Map<string, BundleComponent>();
    if (bundle) for (const c of flattenComponents(bundle.components)) map.set(c.relationshipId, c);
    return map;
  }, [bundle]);
  const previewChildren = useMemo(
    () => (bundle ? buildDraftChildrenFromSelection(bundle.components, selected, "preview") : []),
    [bundle, selected],
  );
  const childNodesNeedingBillingFrequency = useMemo(
    () => flattenDraftTree(previewChildren).filter(needsManualBillingFrequency),
    [previewChildren],
  );
  const missingChildBillingFrequencies = childNodesNeedingBillingFrequency.filter(
    n => !n.relatedComponentId || !childBillingFrequencies[n.relatedComponentId],
  );

  // Bundle components (any depth) that have attributes: the seller sets them here, like the bundle's own attributes.
  const [childAttributeValues, setChildAttributeValues] = useState<Record<string, Record<string, string>>>({});
  const childNodesWithAttributes = useMemo(
    () => flattenDraftTree(previewChildren)
      .map(node => ({ node, component: node.relatedComponentId ? componentByRelationshipId.get(node.relatedComponentId) : undefined }))
      .filter((x): x is { node: QuoteLineItemDraft; component: BundleComponent } => !!x.component && x.component.attributes.length > 0),
    [previewChildren, componentByRelationshipId],
  );
  const childAttributeValue = (node: QuoteLineItemDraft, attributeId: string) =>
    (node.relatedComponentId ? childAttributeValues[node.relatedComponentId]?.[attributeId] : undefined) ?? node.attributeValues[attributeId] ?? "";
  const missingChildAttributes = childNodesWithAttributes.filter(({ node, component }) =>
    component.attributes.some(a => a.required && !childAttributeValue(node, a.attributeId)));
  function setChildAttribute(node: QuoteLineItemDraft, attributeId: string, value: string) {
    const key = node.relatedComponentId;
    if (!key) return;
    setChildAttributeValues(v => ({ ...v, [key]: { ...(v[key] ?? {}), [attributeId]: value } }));
  }

  /** The preview matches the values on screen (it lags ~250 ms behind a change). */
  const previewCurrent = !!pricePreview && pricePreview.forValues === valuesKey;
  const previewPending = configuration.attributes.length > 0 && !previewCurrent;
  const canConfirm = !previewPending && missingRequiredAttrs.length === 0 && !needsBillingFrequency && !billingTreatment?.blocks && missingChildBillingFrequencies.length === 0 && missingChildAttributes.length === 0 && blockedChildren.length === 0;

  const categorized = useMemo(() => {
    const map = new Map<string, typeof configuration.attributes>();
    for (const attr of configuration.attributes) {
      const key = attr.category ?? "General";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(attr);
    }
    return [...map.entries()];
  }, [configuration.attributes]);

  const byGroup = useMemo(() => {
    if (!bundle) return [];
    const map = new Map<string, typeof bundle.components>();
    for (const c of bundle.components) {
      if (!c.groupId) continue;
      if (!map.has(c.groupId)) map.set(c.groupId, []);
      map.get(c.groupId)!.push(c);
    }
    return bundle.groups.map(g => ({ group: g, candidates: map.get(g.id) ?? [] })).filter(g => g.candidates.length > 0);
  }, [bundle]);

  // Components with no ProductComponentGroupId are a fixed part of the
  // bundle's structure, not a choice (see autoSelectComponents) — always
  // included and rendered here so the bundle's real composition is visible,
  // even though there's nothing for the user to toggle.
  const ungroupedComponents = useMemo(() => (bundle ? bundle.components.filter(c => !c.groupId && !c.isOptional) : []), [bundle]);
  // Ungrouped components Salesforce marks optional: the seller ticks the ones to include.
  const optionalComponents = useMemo(() => (bundle ? bundle.components.filter(c => !c.groupId && c.isOptional) : []), [bundle]);

  /** "Create Billing Policy" — only offered when this org has none at all to pick from. */
  async function handleRecover() {
    setRecovering(true);
    try {
      const res = await quoteApiPost<{ success: boolean; message: string; billingPolicyId: string | null }>(
        "Recover billing policy", "/api/quotes/billing-policy/recover", { productId: configuration.product.id },
      );
      setRecoveryMessage(res.message);
      // §Re-resolve Billing Treatment: never assume success means resolved —
      // re-validate against the policy that was actually created/attached.
      if (res.success && res.billingPolicyId) {
        const assignRes = await quoteApiPost<BillingPolicyAssignResult>(
          "Re-resolve billing treatment", "/api/quotes/billing-policy/assign",
          { productId: configuration.product.id, billingPolicyId: res.billingPolicyId },
        );
        setBillingTreatment(assignRes.billingTreatment);
      }
    } catch (err) {
      setRecoveryMessage(err instanceof Error ? err.message : "Recovery failed.");
    } finally {
      setRecovering(false);
    }
  }

  /** User picked an existing Billing Policy from the dropdown — assign it and re-resolve immediately. */
  async function handleAssignPolicy() {
    if (!selectedPolicyId) return;
    setAssigning(true);
    setAssignMessage(null);
    try {
      const res = await quoteApiPost<BillingPolicyAssignResult>(
        "Assign billing policy", "/api/quotes/billing-policy/assign",
        { productId: configuration.product.id, billingPolicyId: selectedPolicyId },
      );
      setAssignMessage(res.message);
      setBillingTreatment(res.billingTreatment);
    } catch (err) {
      setAssignMessage(err instanceof Error ? err.message : "Failed to assign Billing Policy.");
    } finally {
      setAssigning(false);
    }
  }

  function toggle(productId: string) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }

  function handleConfirm() {
    const root = createRootDraft(configuration.product, !!bundle?.isBundle);
    root.attributeValues = attributeValues;
    // Display-only: the configured attribute-based price, so pending lines and totals show it before the quote is saved.
    if (previewCurrent && pricePreview?.procedure && pricePreview.breakdown) {
      const b = pricePreview.breakdown;
      root.attributePrice = {
        unitPrice: b.adjustedUnitPrice, listPrice: b.basePrice, source: `${pricePreview.procedure.name} v${pricePreview.procedure.version}`,
        adjustments: b.components.filter(c => c.applied).map(c => `${c.label.split(" → ")[0].replace(/ == /g, " = ").replace(/"/g, "")} ${c.amount >= 0 ? "+" : "−"}${formatCurrency(Math.abs(c.amount), currency)}`),
      };
    }
    if (initial?.quantity && initial.quantity > 0) root.quantity = initial.quantity;
    if (initial?.discountPercent && initial.discountPercent > 0) root.discountPercent = initial.discountPercent;
    root.billingFrequency = billingFrequency;
    root.billingFrequencySource = configuration.billingFrequency?.source ?? (billingFrequency ? "manual-entry" : null);
    // §Never send a synthetic option id to Salesforce — see toDirectOption in lib/quotes/catalog/sellingModel.ts.
    root.sellingModelOptionId = (configuration.sellingModel.chosen && !configuration.sellingModel.chosen.isSynthetic) ? configuration.sellingModel.chosen.id : null;
    root.sellingModelId = configuration.sellingModel.chosen?.sellingModelId ?? null;
    root.sellingModelName = configuration.sellingModel.chosen?.name ?? null;
    root.sellingModelType = configuration.sellingModel.chosen?.type ?? null;
    root.billingTreatmentOutcome = billingTreatment?.outcome ?? null;
    // The term too (same as the no-dialog path in LineItemsEditor): without it a TermDefined line has no SubscriptionTerm / EndDate and
    // Salesforce can't price the quote (p15 2026-11-25 quote 00000030: END_DATE_MISSING, so no order could be created).
    root.subscriptionTerm = configuration.subscriptionTerm?.value ?? null;
    if (bundle) {
      root.children = buildDraftChildrenFromSelection(bundle.components, selected, root.draftId);
      applyChildBillingFrequencyOverrides(root.children, childBillingFrequencies);
      applyChildAttributeValues(root.children, childAttributeValues);
      for (const n of flattenDraftTree(root.children)) if (childTreatments[n.productId]) n.billingTreatmentOutcome = childTreatments[n.productId].outcome;
    }
    // §TEMP DIAGNOSTIC (remove once Antivirus-class Billing Frequency
    // failures are confirmed resolved): the dialog-confirmed draft, root and
    // every child, right before it's handed off to be added.
    // eslint-disable-next-line no-console
    console.log(`[BILLING FREQUENCY DRAFT] (dialog) product=${root.productId} ("${root.product.name}") sellingModelType=${root.sellingModelType ?? "null"} -> root.billingFrequency=${root.billingFrequency ?? "null"} source=${root.billingFrequencySource ?? "null"}; children=${JSON.stringify(root.children.map(c => ({ productId: c.productId, name: c.product.name, sellingModelType: c.sellingModelType, billingFrequency: c.billingFrequency, source: c.billingFrequencySource })))}`);
    onConfirm(root);
  }

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: Z.dialog, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,8,24,0.6)", backdropFilter: "blur(4px)" }}>
      <div style={{ width: 560, maxHeight: "85vh", overflowY: "auto", borderRadius: 16, background: t.surface, border: `1px solid ${t.borderBright}`, padding: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 700, color: t.heading }}>
            <Ic n="layers" s={16} /> Configure {configuration.product.name}
          </div>
          <button onClick={onCancel} style={{ background: "transparent", border: "none", cursor: "pointer", color: t.dim }}>
            <Ic n="x" s={16} />
          </button>
        </div>

        {configuration.requiresConfigurationReasons.length > 0 && (
          <div style={{ fontSize: 12, color: t.dim, marginBottom: 14, display: "flex", flexDirection: "column", gap: 3 }}>
            {configuration.requiresConfigurationReasons.map((r, i) => <div key={i}>• {r}</div>)}
          </div>
        )}

        {needsBillingFrequency && (
          <div style={{ marginBottom: 14, padding: 10, borderRadius: 10, border: `1px solid ${t.warn}50`, fontSize: 12.5, color: t.body }}>
            This product requires a billing frequency, which could not be automatically resolved. Select one of the active Salesforce values to continue.
            <select
              value={billingFrequency ?? ""}
              onChange={e => setBillingFrequency(e.target.value || null)}
              style={{ ...inputStyle(t), marginTop: 8 }}
            >
              <option value="">Select…</option>
              {billingFrequencyOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {configuration.billingFrequency?.attempts && configuration.billingFrequency.attempts.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: "pointer", color: t.dim, fontSize: 11.5 }}>Why couldn&apos;t this be resolved automatically?</summary>
                <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
                  {configuration.billingFrequency.attempts.map((a, i) => (
                    <div key={i} style={{ fontSize: 11.5, color: t.dim }}>
                      <span style={{ fontWeight: 700 }}>{a.step}:</span> {a.outcome}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {missingChildBillingFrequencies.length > 0 && (
          <div style={{ marginBottom: 14, padding: 10, borderRadius: 10, border: `1px solid ${t.warn}50`, fontSize: 12.5, color: t.body }}>
            The following bundle components require a billing frequency, which could not be automatically resolved. Select one of the active Salesforce values for each to continue.
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              {missingChildBillingFrequencies.map(node => {
                const options = node.relatedComponentId
                  ? componentByRelationshipId.get(node.relatedComponentId)?.billingFrequency?.activeOptions ?? []
                  : [];
                return (
                  <label key={node.draftId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ color: t.body }}>{node.product.name}</span>
                    <select
                      value={(node.relatedComponentId && childBillingFrequencies[node.relatedComponentId]) || ""}
                      onChange={e => {
                        const key = node.relatedComponentId;
                        const value = e.target.value;
                        if (!key) return;
                        setChildBillingFrequencies(v => {
                          if (!value) return Object.fromEntries(Object.entries(v).filter(([k]) => k !== key));
                          return { ...v, [key]: value };
                        });
                      }}
                      style={inputStyle(t)}
                    >
                      <option value="">Select…</option>
                      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {blockedChildren.length > 0 && (
          <div style={{ marginBottom: 14, padding: 10, borderRadius: 10, border: `1px solid ${t.warn}50`, fontSize: 12.5, color: t.body }}>
            These bundle components have no Billing Policy, so they can&apos;t be added to a quote yet. Assign one to each.
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              {blockedChildren.map(c => (
                <div key={c.productId} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ fontWeight: 600 }}>{c.product?.name ?? c.productId}</span>
                  {loadingPolicies ? <span style={{ color: t.dim }}>Loading available Billing Policies…</span>
                    : policyOptions && policyOptions.policies.length > 0 ? (
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <select aria-label={`Billing Policy for ${c.product?.name ?? c.productId}`} value={childPolicy[c.productId] ?? ""} onChange={e => setChildPolicy(v => ({ ...v, [c.productId]: e.target.value }))} style={inputStyle(t)}>
                          <option value="">Select a Billing Policy…</option>
                          {policyOptions.policies.map((p: BillingPolicyOption) => <option key={p.id} value={p.id}>{p.name}{!p.hasDefaultTreatment ? " (no default treatment)" : ""}</option>)}
                        </select>
                        <GhostButton label={childAssigning === c.productId ? "Assigning…" : "Assign"} icon="check" isDark={isDark} onClick={() => handleAssignChildPolicy(c.productId)} disabled={!childPolicy[c.productId] || childAssigning !== null} />
                      </div>
                    ) : policyOptions ? <span style={{ color: t.dim }}>This Salesforce org has no Billing Policies configured.</span> : null}
                  {childAssignMessage[c.productId] && <span style={{ color: t.dim }}>{childAssignMessage[c.productId]}</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* §Fix Billing Policy / Billing Treatment Recovery: never a dead-end
            error — always a recovery path, whichever blocking outcome fired. */}
        {billingTreatment?.blocks && (
          <div style={{ marginBottom: 14, padding: 10, borderRadius: 10, border: `1px solid ${t.warn}50`, fontSize: 12.5, color: t.body }}>
            {billingTreatment.message}

            {loadingPolicies ? (
              <div style={{ marginTop: 8, color: t.dim }}>Loading available Billing Policies…</div>
            ) : policyOptions && policyOptions.policies.length > 0 ? (
              <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <select value={selectedPolicyId} onChange={e => setSelectedPolicyId(e.target.value)} style={inputStyle(t)}>
                  <option value="">Select a Billing Policy…</option>
                  {policyOptions.policies.map((p: BillingPolicyOption) => (
                    <option key={p.id} value={p.id}>{p.name}{!p.hasDefaultTreatment ? " (no default treatment)" : ""}</option>
                  ))}
                </select>
                <GhostButton
                  label={assigning ? "Assigning…" : "Assign"} icon="check" isDark={isDark}
                  onClick={handleAssignPolicy} disabled={!selectedPolicyId || assigning}
                />
              </div>
            ) : policyOptions ? (
              <div style={{ marginTop: 8 }}>
                <div style={{ marginBottom: 6 }}>This Salesforce org has no Billing Policies configured.</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <GhostButton label={recovering ? "Creating…" : "Create Billing Policy"} icon="plus" isDark={isDark} onClick={handleRecover} disabled={recovering} />
                  {policyOptions.orgSetupUrl && (
                    <GhostButton
                      label="Open Billing Policy Setup" icon="arrow-right" isDark={isDark}
                      onClick={() => window.open(policyOptions.orgSetupUrl!, "_blank", "noopener,noreferrer")}
                    />
                  )}
                </div>
              </div>
            ) : null}

            {assignMessage && <div style={{ marginTop: 6, color: t.dim }}>{assignMessage}</div>}
            {recoveryMessage && <div style={{ marginTop: 6, color: t.dim }}>{recoveryMessage}</div>}
          </div>
        )}

        {onChangePriceEntry && (configuration.priceEntries?.length ?? 0) > 1 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: t.dim, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 8 }}>Price</div>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
              <span style={{ color: t.body }}>Price book entry (selling model)</span>
              <select
                value={configuration.product.pricebookEntryId}
                onChange={e => {
                  const entry = configuration.priceEntries!.find(p => p.pricebookEntryId === e.target.value);
                  if (entry) onChangePriceEntry(entry, { ...initial, attributeValues });
                }}
                style={inputStyle(t)}
              >
                {configuration.priceEntries!.map(p => (
                  <option key={p.pricebookEntryId} value={p.pricebookEntryId}>
                    {formatCurrency(p.listPrice, currency)} — {p.sellingModelName ?? "No selling model"}{p.isDefault ? " (default)" : ""}
                  </option>
                ))}
              </select>
              <span style={{ color: t.dim, fontSize: 11.5 }}>
                {configuration.product.name} has {configuration.priceEntries!.length} prices in this price book, one per selling model. The default is used unless you pick another.
              </span>
            </label>
          </div>
        )}

        {categorized.map(([category, attrs]) => (
          <div key={category} style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: t.dim, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 8 }}>{category}</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {attrs.map(attr => (
                <label key={attr.id} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                  <span style={{ color: t.body }}>{attr.name}{attr.required && <span style={{ color: t.error }}> *</span>}</span>
                  {attr.dataType === "Picklist" && attr.options ? (
                    <select
                      value={attributeValues[attr.attributeId] ?? ""}
                      onChange={e => setAttributeValues(v => ({ ...v, [attr.attributeId]: e.target.value }))}
                      style={inputStyle(t)}
                    >
                      <option value="">Select…</option>
                      {attr.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : attr.dataType === "Checkbox" ? (
                    <input
                      type="checkbox"
                      checked={attributeValues[attr.attributeId] === "true"}
                      onChange={e => setAttributeValues(v => ({ ...v, [attr.attributeId]: String(e.target.checked) }))}
                    />
                  ) : (
                    <input
                      type={attr.dataType === "Number" || attr.dataType === "Currency" || attr.dataType === "Percent" ? "number" : attr.dataType === "Date" ? "date" : "text"}
                      value={attributeValues[attr.attributeId] ?? ""}
                      onChange={e => setAttributeValues(v => ({ ...v, [attr.attributeId]: e.target.value }))}
                      style={inputStyle(t)}
                    />
                  )}
                </label>
              ))}
            </div>
          </div>
        ))}

        {initial?.notes && initial.notes.length > 0 && (
          <div style={{ marginBottom: 14, fontSize: 11.5, color: t.dim, display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ fontWeight: 700 }}>From your description</div>
            {initial.notes.map((n, i) => <div key={i}>• {n}</div>)}
          </div>
        )}

        {pricePreview && configuration.attributes.length > 0 && (
          <div style={{ marginBottom: 14, padding: 10, borderRadius: 10, border: `1px solid ${t.accent}40`, background: `${t.accent}0d`, fontSize: 12.5, color: t.body }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: t.dim, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 6 }}>Attribute-Based Price</div>
            {!pricePreview.procedure || !pricePreview.breakdown ? (
              <div style={{ color: t.dim }}>No active attribute pricing procedure for {configuration.product.name} in the Attribute Based Pricing card. Salesforce&apos;s own pricing applies.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>List price</span><span>{formatCurrency(pricePreview.breakdown.basePrice, currency)}</span></div>
                {pricePreview.breakdown.components.filter(c => c.applied).map((c, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ color: t.dim }}>{c.label}</span>
                    <span style={{ color: c.amount >= 0 ? t.heading : "#22C55E", whiteSpace: "nowrap" }}>{c.amount >= 0 ? "+" : "−"}{formatCurrency(Math.abs(c.amount), currency)}</span>
                  </div>
                ))}
                {pricePreview.breakdown.components.every(c => !c.applied) && <div style={{ color: t.dim }}>No adjustment applies to these values.</div>}
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: t.heading, borderTop: `1px solid ${t.border}`, paddingTop: 4 }}>
                  <span>Unit price</span><span>{formatCurrency(pricePreview.breakdown.adjustedUnitPrice, currency)}</span>
                </div>
                <div style={{ fontSize: 11, color: t.dim }}>{pricePreview.procedure.name} v{pricePreview.procedure.version}{pricePreview.procedure.shared ? " (Reusable Attribute Based Pricing)" : ""}. Updates as you change the values. Applied to the line when the quote lines are created{pricePreview.procedure.publishedToSalesforce ? ` (by Salesforce's ${pricePreview.procedure.shared ? "Reusable Attribute Based Pricing Procedure" : "pricing"}, shown in Calculation Details)` : ""}.</div>
              </div>
            )}
          </div>
        )}

        {ungroupedComponents.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading, marginBottom: 6 }}>
              Included in this bundle
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {ungroupedComponents.map(c => (
                <div key={c.productId} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, padding: "6px 10px", borderRadius: 8, border: `1px solid ${t.border}` }}>
                  <Ic n="check" s={13} />
                  <span style={{ flex: 1, color: t.body }}>{c.product?.name ?? c.productId}{c.quantity > 1 ? ` × ${c.quantity}` : ""}</span>
                  {c.pricebookStatus === "missing" && <span style={{ color: t.error, fontSize: 11 }}>No PricebookEntry</span>}
                  {c.product && <span style={{ color: t.dim, fontSize: 11.5 }}>{c.pricingInclusion ? "Included in bundle price" : formatCurrency(c.product.listPrice, currency)}</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {optionalComponents.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading, marginBottom: 6 }}>
              Optional components
              <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: t.dim }}>{optionalComponents.filter(c => selected.has(c.productId)).length} selected</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {optionalComponents.map(c => (
                <label key={c.productId} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, padding: "6px 10px", borderRadius: 8, border: `1px solid ${t.border}` }}>
                  <input type="checkbox" aria-label={`Include ${c.product?.name ?? c.productId}`} checked={selected.has(c.productId)} onChange={() => toggle(c.productId)} disabled={c.pricebookStatus !== "resolved"} />
                  <span style={{ flex: 1, color: t.body }}>{c.product?.name ?? c.productId}{c.quantity > 1 ? ` × ${c.quantity}` : ""}</span>
                  {c.pricebookStatus === "missing" && <span style={{ color: t.error, fontSize: 11 }}>No PricebookEntry</span>}
                  {c.product && <span style={{ color: t.dim, fontSize: 11.5 }}>{c.pricingInclusion ? "Included in bundle price" : formatCurrency(c.product.listPrice, currency)}</span>}
                </label>
              ))}
            </div>
          </div>
        )}

        {byGroup.map(({ group, candidates }) => (
          <div key={group.id} style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading, marginBottom: 6 }}>
              {group.name}
              <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: t.dim }}>
                {candidates.filter(c => selected.has(c.productId)).length} selected{group.min != null ? ` · min ${group.min}` : ""}
              </span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {candidates.map(c => (
                <label key={c.productId} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, padding: "6px 10px", borderRadius: 8, border: `1px solid ${t.border}` }}>
                  <input type="checkbox" checked={selected.has(c.productId)} onChange={() => toggle(c.productId)} disabled={c.pricebookStatus !== "resolved"} />
                  <span style={{ flex: 1, color: t.body }}>{c.product?.name ?? c.productId}</span>
                  {c.pricebookStatus === "missing" && <span style={{ color: t.error, fontSize: 11 }}>No PricebookEntry</span>}
                  {c.product && <span style={{ color: t.dim, fontSize: 11.5 }}>{formatCurrency(c.product.listPrice, currency)}</span>}
                </label>
              ))}
            </div>
          </div>
        ))}

        {childNodesWithAttributes.map(({ node, component }) => (
          <div key={node.draftId} style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: t.dim, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 8 }}>{node.product.name} (component)</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {component.attributes.map(attr => (
                <label key={attr.id} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                  <span style={{ color: t.body }}>{attr.name}{attr.required && <span style={{ color: t.error }}> *</span>}</span>
                  {attr.dataType === "Picklist" && attr.options ? (
                    <select aria-label={`${node.product.name} ${attr.name}`} value={childAttributeValue(node, attr.attributeId)} onChange={e => setChildAttribute(node, attr.attributeId, e.target.value)} style={inputStyle(t)}>
                      <option value="">Select…</option>
                      {attr.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : attr.dataType === "Checkbox" ? (
                    <input type="checkbox" aria-label={`${node.product.name} ${attr.name}`} checked={childAttributeValue(node, attr.attributeId) === "true"} onChange={e => setChildAttribute(node, attr.attributeId, String(e.target.checked))} />
                  ) : (
                    <input
                      aria-label={`${node.product.name} ${attr.name}`}
                      type={attr.dataType === "Number" || attr.dataType === "Currency" || attr.dataType === "Percent" ? "number" : attr.dataType === "Date" ? "date" : "text"}
                      value={childAttributeValue(node, attr.attributeId)}
                      onChange={e => setChildAttribute(node, attr.attributeId, e.target.value)}
                      style={inputStyle(t)}
                    />
                  )}
                </label>
              ))}
            </div>
          </div>
        ))}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 16 }}>
          <GhostButton label="Cancel" isDark={isDark} onClick={onCancel} />
          <PrimaryButton label={previewPending ? "Calculating price…" : previewCurrent && pricePreview?.breakdown ? `Add to Quote — ${formatCurrency(pricePreview.breakdown.adjustedUnitPrice, currency)} / unit` : "Add to Quote"} icon="check" isDark={isDark} disabled={!canConfirm} onClick={handleConfirm} />
        </div>
      </div>
    </div>
  );
}
