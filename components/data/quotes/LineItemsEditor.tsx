"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ProductCatalogBrowser, { type CatalogAddedInfo } from "@/components/data/quotes/ProductCatalogBrowser";
import LineItemTree, { type ProductPricingRules } from "@/components/data/quotes/LineItemTree";
import BundleConfiguratorDialog, { type ConfiguratorInitialValues } from "@/components/data/quotes/BundleConfiguratorDialog";
import { hasChoosableAttributes } from "@/lib/quotes/util/attributeChoice";
import { Section, Ic, tokens, formatCurrency, inputStyle, PrimaryButton } from "@/components/data/quotes/shared";

/** A product found in the seller's description (see /api/quotes/ai/prompt-line-items). */
interface PromptItem { product: CatalogProduct; quantity: number; discountPercent: number; attributeValues: Record<string, string>; notes: string[]; attributeCount: number }
import { quoteApiGet, quoteApiPost } from "@/lib/quotes/client/apiClient";
import { updateDraftNode, removeDraftNode, findRootByProductId } from "@/lib/quotes/util/draftTree";
import { collectAllProductIds } from "@/lib/quotes/util/lineItemProductIds";
import { buildAutoSelectedDraftChildren, createRootDraft } from "@/lib/quotes/bundles/autoSelect";
import { validateDraftForest } from "@/lib/quotes/bundles/validate";
import { buildProductInfoLookup } from "@/lib/quotes/util/productInfoLookup";
import { sumDraftTreeTotal, flattenDraftTree } from "@/lib/quotes/pricing/calc";
import type { BundleComponent, CatalogProduct, ExistingQuoteLineItem, PricingModel, ProductConfigurationResult, QuoteLineItemDraft } from "@/lib/quotes/types";
import type { PriceEntryChoice } from "@/lib/quotes/catalog/priceEntries";

/** §Never ask twice: every manually-picked billing frequency in this draft subtree, keyed by productId — recorded so re-adding the same product later in this session reuses it instead of asking again. */
/** The bundle has something only the seller can decide: a component (any depth) with attributes or without a Billing Policy, or a group choice. */
function bundleNeedsSellerInput(bundle: ProductConfigurationResult["bundle"]): boolean {
  if (!bundle) return false;
  const all = (cs: BundleComponent[]): BundleComponent[] => cs.flatMap(c => [c, ...all(c.children)]);
  if (all(bundle.components).some(c => c.attributes.some(a => a.required) || hasChoosableAttributes(c.attributes) || !!c.billingTreatment?.blocks)) return true;
  return bundle.groups.some(g => {
    const candidates = bundle.components.filter(c => c.groupId === g.id);
    return candidates.length > 0 && (g.min === 0 || candidates.length > (g.min ?? 1));
  });
}

function collectManualBillingFrequencies(root: QuoteLineItemDraft): Record<string, string> {
  const out: Record<string, string> = {};
  for (const node of flattenDraftTree([root])) {
    if (node.billingFrequencySource === "manual-entry" && node.billingFrequency) out[node.productId] = node.billingFrequency;
  }
  return out;
}

export interface LineItemsEditorHandle {
  roots: QuoteLineItemDraft[];
  isValid: boolean;
}

export default function LineItemsEditor({ isDark, pricebookId, initialRoots, onChange, existingLineItems, onAdjustExistingQuantity }: {
  isDark: boolean;
  pricebookId: string;
  initialRoots?: QuoteLineItemDraft[];
  onChange: (roots: QuoteLineItemDraft[], valid: boolean, isConfiguring: boolean) => void;
  /** Line items already persisted on this Quote (only passed when adding more products to an EXISTING quote) — used purely to mark the catalog as "Added", never mutated here. */
  existingLineItems?: ExistingQuoteLineItem[];
  /** Bumps/decrements an already-persisted line item's quantity via the real Salesforce update/delete endpoints — only provided by QuoteWorkspace's "Add More Products" step. */
  onAdjustExistingQuantity?: (lineItemId: string, currentQuantity: number, delta: number) => void;
}) {
  const t = tokens(isDark);
  const [roots, setRoots] = useState<QuoteLineItemDraft[]>(initialRoots ?? []);
  const [configs, setConfigs] = useState<ProductConfigurationResult[]>([]);
  const [pendingConfig, setPendingConfig] = useState<ProductConfigurationResult | null>(null);
  const [pendingInitial, setPendingInitial] = useState<ConfiguratorInitialValues | undefined>(undefined);
  const [pricingModel, setPricingModel] = useState<PricingModel>("Indeterminate");
  const [addError, setAddError] = useState<string | null>(null);
  // §Slow Add fix (Issue 2): products whose /products/configure call is
  // still in flight — the placeholder root is already visible in Pending
  // Line Items by the time this is set (synchronous state update), this
  // only drives the catalog button's "Adding…" transient label.
  const [pendingProductIds, setPendingProductIds] = useState<Set<string>>(new Set());
  // §Never ask twice: manually-picked billing frequencies, keyed by productId,
  // remembered for the lifetime of this editor (i.e. this quote session) —
  // survives a product being removed and re-added.
  const [rememberedBillingFrequencies, setRememberedBillingFrequencies] = useState<Record<string, string>>({});

  // Pricing rules (formula, tier, volume, attribute, bundle) for the products on the lines, read once per product.
  const [pricingRules, setPricingRules] = useState<ProductPricingRules>({ byProduct: {}, everyProduct: [] });
  const rulesRead = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ids = [...new Set(flattenDraftTree(roots).map(d => d.productId))].filter(id => id && !rulesRead.current.has(id));
    if (!ids.length) return;
    ids.forEach(id => rulesRead.current.add(id));
    quoteApiPost<{ byProduct: Record<string, ProductPricingRules["everyProduct"]>; everyProduct: ProductPricingRules["everyProduct"] }>("Read pricing rules", "/api/quotes/products/pricing-rules", { productIds: ids })
      .then(r => setPricingRules(prev => ({ byProduct: { ...prev.byProduct, ...r.byProduct }, everyProduct: r.everyProduct })))
      .catch(() => ids.forEach(id => rulesRead.current.delete(id)));
  }, [roots]);

  // Currency to show prices in (the org currency; quotes in a multi-currency org use their own at creation).
  const [currency, setCurrency] = useState<string | null>(null);
  useEffect(() => {
    quoteApiGet<{ currency: string | null }>("Resolve currency", "/api/quotes/currency").then(r => setCurrency(r.currency)).catch(() => setCurrency(null));
  }, []);

  useEffect(() => {
    quoteApiGet<{ qliSchema: { pricingModel: PricingModel } }>("Resolve QLI schema", "/api/quotes/line-items/schema")
      .then(res => setPricingModel(res.qliSchema.pricingModel))
      .catch(() => setPricingModel("Indeterminate"));
  }, []);

  const resolveInfo = useMemo(() => buildProductInfoLookup(configs), [configs]);
  // §Bundle detection visibility: the LAST configure-time diagnostics seen
  // per product — always populated (never null) even when the product
  // wasn't detected as a bundle, specifically so "why isn't this a bundle"
  // is answerable from the UI instead of only a server console log.
  const bundleDiagnosticsByProductId = useMemo(() => {
    const map = new Map<string, ProductConfigurationResult["bundleDiagnostics"]>();
    for (const c of configs) map.set(c.product.id, c.bundleDiagnostics);
    return map;
  }, [configs]);
  const validation = useMemo(() => validateDraftForest(roots, resolveInfo), [roots, resolveInfo]);
  const total = useMemo(() => sumDraftTreeTotal(roots), [roots]);

  // §Race-condition fix (Antivirus-class failure): a placeholder root is
  // inserted SYNCHRONOUSLY on "+ Add", before the (sometimes 10s+, e.g. a
  // non-bundle product triggering the full candidate-relationship probe)
  // /products/configure call resolves. Until now, nothing told the parent
  // flow that a configuration was still in flight — its "Next"/"Create"
  // button only checked structural validity, so a user could advance (or
  // submit) while a product's Selling Model/Billing Frequency resolution
  // hadn't completed yet, sending the placeholder's still-null
  // billingFrequency straight to line-item creation. `isConfiguring` lets
  // every caller block progression until every in-flight "+ Add" settles.
  useEffect(() => {
    onChange(roots, validation.valid, pendingProductIds.size > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots, validation.valid, pendingProductIds]);

  /** Waits for the configurator dialog to close, so products from a prompt are configured one at a time. */
  const dialogDone = useRef<(() => void) | null>(null);
  const closeDialog = () => { setPendingConfig(null); setPendingInitial(undefined); dialogDone.current?.(); dialogDone.current = null; };

  /**
   * The seller picked another of the product's prices in the configurator: configure the product again for that price book
   * entry (its selling model, billing frequency and billing treatment follow the entry) and reopen the dialog with the values
   * chosen so far. The dialog stays open throughout; on failure the current configuration is kept and the error shown.
   */
  const [priceSwitching, setPriceSwitching] = useState(false);
  async function handleChangePriceEntry(entry: PriceEntryChoice, current: ConfiguratorInitialValues) {
    if (!pendingConfig) return;
    setPriceSwitching(true); setAddError(null);
    try {
      const product = { ...pendingConfig.product, pricebookEntryId: entry.pricebookEntryId, listPrice: entry.listPrice };
      const res = await quoteApiPost<{ configuration: ProductConfigurationResult }>(
        `Configure product: ${product.name}`, "/api/quotes/products/configure",
        { product, pricebookId, manualBillingFrequencies: rememberedBillingFrequencies },
      );
      setConfigs(c => [...c, res.configuration]);
      setPendingInitial(current);
      setPendingConfig(res.configuration);
    } catch (e) {
      setAddError(e instanceof Error ? e.message : "Couldn't switch to that price.");
    } finally { setPriceSwitching(false); }
  }

  async function handleAdd(product: CatalogProduct, opts: { initial?: ConfiguratorInitialValues; listAttributes?: boolean } = {}): Promise<void> {
    setAddError(null);
    const addQty = opts.initial?.quantity && opts.initial.quantity > 0 ? opts.initial.quantity : 1;
    const existing = findRootByProductId(roots, product.id);
    if (existing && !opts.listAttributes) {
      // Already a root line — this is a pure client-side quantity bump, no
      // Salesforce round-trip at all (Issue 2B: Add must not create
      // QuoteLineItems in Salesforce on every click).
      setRoots(r => updateDraftNode(r, existing.draftId, { quantity: existing.quantity + addQty }));
      return;
    }

    // §Optimistic UI (Issue 2A): insert a placeholder root SYNCHRONOUSLY,
    // before the (potentially slow, bundle-expanding) /products/configure
    // call is even sent — the user sees the product in Pending Line Items
    // and the catalog button flip to "Adding…"/"Added" immediately, never
    // waiting on Salesforce for visible feedback. `isBundleParent` starts
    // false and is corrected in place once the real configuration resolves
    // (children arrive as "Loading bundle components…" is implicit in the
    // brief added-but-childless state — the row is never faked as a bundle
    // before Salesforce says so).
    const placeholder = { ...createRootDraft(product, false), quantity: addQty, discountPercent: opts.initial?.discountPercent ?? 0 };
    setRoots(r => [...r, placeholder]);
    setPendingProductIds(prev => new Set(prev).add(product.id));

    const rollbackPlaceholder = () => {
      setRoots(r => removeDraftNode(r, placeholder.draftId));
      setPendingProductIds(prev => { const next = new Set(prev); next.delete(product.id); return next; });
    };

    try {
      const res = await quoteApiPost<{ configuration: ProductConfigurationResult }>(
        `Configure product: ${product.name}`, "/api/quotes/products/configure",
        { product, pricebookId, manualBillingFrequencies: rememberedBillingFrequencies },
      );
      const configuration = res.configuration;
      setConfigs(c => [...c, configuration]);

      if (configuration.billingTreatment?.blocks && configuration.billingTreatment.outcome !== "no-billing-policy") {
        rollbackPlaceholder();
        setAddError(configuration.billingTreatment.message ?? "This product cannot be added due to a billing configuration issue.");
        return;
      }

      // Optional picklist attributes with a default never made requiresConfiguration true, so the seller could never pick a value
      // (p15 2026-11-26 quote 00000051: Kiosk Size/Network/Peripherals silently took their defaults) — open the configurator for them too.
      // A product added from a prompt always lists its attributes, so the seller sees and confirms the values to price.
      // A product with several prices (one per selling model) also opens it, so the seller sees the default price and can pick another.
      if (configuration.requiresConfiguration || hasChoosableAttributes(configuration.attributes) || (opts.listAttributes && configuration.attributes.length > 0) || (configuration.priceEntries?.length ?? 0) > 1 || !!configuration.bundle?.components.some(c => !c.groupId && c.isOptional) || bundleNeedsSellerInput(configuration.bundle)) {
        // Ambiguous bundle choices need the user's input — the placeholder
        // can't become the real draft on its own; remove it and hand off to
        // the configurator dialog, which builds and adds the real draft.
        rollbackPlaceholder();
        const closed = new Promise<void>(resolve => { dialogDone.current = resolve; });
        setPendingInitial(opts.initial);
        setPendingConfig(configuration);
        await closed;
        return;
      }

      const children = configuration.bundle
        ? buildAutoSelectedDraftChildren(configuration.bundle.components, configuration.bundle.groups, placeholder.draftId)
        : [];
      const resolvedPatch: Partial<QuoteLineItemDraft> = {
        isBundleParent: !!configuration.bundle?.isBundle,
        // §Never send a synthetic option id to Salesforce — see toDirectOption in lib/quotes/catalog/sellingModel.ts.
        sellingModelOptionId: (configuration.sellingModel.chosen && !configuration.sellingModel.chosen.isSynthetic) ? configuration.sellingModel.chosen.id : null,
        sellingModelId: configuration.sellingModel.chosen?.sellingModelId ?? null,
        sellingModelName: configuration.sellingModel.chosen?.name ?? null,
        sellingModelType: configuration.sellingModel.chosen?.type ?? null,
        billingFrequency: configuration.billingFrequency?.value ?? null,
        billingFrequencySource: configuration.billingFrequency?.source ?? null,
        subscriptionTerm: configuration.subscriptionTerm?.value ?? null,
        billingTreatmentOutcome: configuration.billingTreatment?.outcome ?? null,
        children,
      };
      // §TEMP DIAGNOSTIC (remove once Antivirus-class Billing Frequency
      // failures are confirmed resolved): proves whether the value survives
      // construction of resolvedPatch, right before it's written onto the draft.
      // eslint-disable-next-line no-console
      console.log(`[BILLING FREQUENCY DRAFT] product=${product.id} ("${product.name}") sellingModelType=${resolvedPatch.sellingModelType ?? "null"} -> resolvedPatch.billingFrequency=${resolvedPatch.billingFrequency ?? "null"} source=${resolvedPatch.billingFrequencySource ?? "null"}.`);
      // Update the SAME placeholder node in place — never push a second row.
      setRoots(r => updateDraftNode(r, placeholder.draftId, resolvedPatch));
      setPendingProductIds(prev => { const next = new Set(prev); next.delete(product.id); return next; });
      setRememberedBillingFrequencies(prev => ({ ...prev, ...collectManualBillingFrequencies({ ...placeholder, ...resolvedPatch }) }));
    } catch (err) {
      rollbackPlaceholder();
      setAddError(err instanceof Error ? err.message : "Failed to resolve product configuration.");
    }
  }

  function handleConfirmConfigured(draft: QuoteLineItemDraft) {
    setRoots(r => [...r, draft]);
    setRememberedBillingFrequencies(prev => ({ ...prev, ...collectManualBillingFrequencies(draft) }));
    closeDialog();
  }

  /* ── Add products from a description ── */
  const [prompt, setPrompt] = useState("");
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptResult, setPromptResult] = useState<{ items: PromptItem[]; message: string | null } | null>(null);
  const [addingIndex, setAddingIndex] = useState<number | null>(null);

  async function findFromPrompt() {
    setPromptBusy(true); setAddError(null); setPromptResult(null);
    try {
      const res = await quoteApiPost<{ items: PromptItem[]; message: string | null }>("Find products from description", "/api/quotes/ai/prompt-line-items", { prompt, pricebookId });
      setPromptResult(res);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Couldn't read the products from the description.");
    } finally { setPromptBusy(false); }
  }

  async function addPromptItems(indexes: number[]) {
    if (!promptResult) return;
    for (const i of indexes) {
      const it = promptResult.items[i];
      setAddingIndex(i);
      await handleAdd(it.product, { listAttributes: it.attributeCount > 0, initial: { attributeValues: it.attributeValues, quantity: it.quantity, discountPercent: it.discountPercent, notes: it.notes } });
    }
    setAddingIndex(null);
  }

  // §Product Catalog "Added" state — every product already on this Quote,
  // pending in this session or already persisted in Salesforce, root-level
  // (editable quantity) or a bundle child anywhere in either tree
  // (informational only — bundle children stay confined to the bundle tree).
  const addedProducts = useMemo(() => {
    const map = new Map<string, CatalogAddedInfo>();
    for (const root of roots) {
      map.set(root.productId, {
        quantity: root.quantity,
        editable: true,
        onIncrement: () => setRoots(r => updateDraftNode(r, root.draftId, { quantity: root.quantity + 1 })),
        onDecrement: () => setRoots(r => (
          root.quantity <= 1 ? removeDraftNode(r, root.draftId) : updateDraftNode(r, root.draftId, { quantity: root.quantity - 1 })
        )),
      });
    }
    for (const item of existingLineItems ?? []) {
      if (map.has(item.productId)) continue; // a pending draft for the same product takes precedence
      map.set(item.productId, {
        quantity: item.quantity,
        editable: !!onAdjustExistingQuantity,
        onIncrement: onAdjustExistingQuantity ? () => onAdjustExistingQuantity(item.id, item.quantity, 1) : undefined,
        onDecrement: onAdjustExistingQuantity ? () => onAdjustExistingQuantity(item.id, item.quantity, -1) : undefined,
      });
    }
    for (const id of collectAllProductIds(roots)) if (!map.has(id)) map.set(id, { quantity: 0, editable: false });
    for (const id of collectAllProductIds(existingLineItems ?? [])) if (!map.has(id)) map.set(id, { quantity: 0, editable: false });
    return map;
  }, [roots, existingLineItems, onAdjustExistingQuantity, setRoots]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Section title="Add Products From a Description" icon="sparkles" isDark={isDark}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12, color: t.dim }}>Name the products and, optionally, their attribute values, quantity and discount. Each product with attributes opens its configuration so you can choose the values; the line is priced from them.</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <textarea value={prompt} onChange={e => { setPrompt(e.target.value); setPromptResult(null); }} rows={2}
              placeholder='e.g. "Add 2 Laptop with 16 GB RAM and 512 GB storage, and 1 Monitor with 4K display at 5% discount"'
              style={{ ...inputStyle(t), flex: "1 1 320px", resize: "vertical" }} />
            <PrimaryButton label={promptBusy ? "Finding…" : "Find Products"} icon="search" isDark={isDark} disabled={promptBusy || !prompt.trim() || addingIndex !== null} onClick={findFromPrompt} />
          </div>
          {promptResult?.message && <div style={{ fontSize: 12, color: t.warn }}>{promptResult.message}</div>}
          {promptResult && promptResult.items.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {promptResult.items.map((it, i) => (
                <div key={it.product.id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "8px 10px", borderRadius: 10, border: `1px solid ${t.border}`, fontSize: 12.5 }}>
                  <span style={{ flex: "1 1 200px", color: t.heading, fontWeight: 600 }}>
                    {it.quantity} × {it.product.name}
                    <span style={{ fontWeight: 400, color: t.dim }}> · {formatCurrency(it.product.listPrice, currency)}{it.discountPercent ? ` · ${it.discountPercent}% discount` : ""}{it.attributeCount ? ` · ${it.attributeCount} attribute${it.attributeCount === 1 ? "" : "s"}${Object.keys(it.attributeValues).length ? ` (${Object.keys(it.attributeValues).length} from your description)` : ""}` : ""}</span>
                  </span>
                  <PrimaryButton label={addingIndex === i ? "Configuring…" : it.attributeCount ? "Configure & Add" : "Add"} icon="plus" isDark={isDark} disabled={addingIndex !== null} onClick={() => void addPromptItems([i])} />
                </div>
              ))}
              {promptResult.items.length > 1 && <div><PrimaryButton label="Add All" icon="check" isDark={isDark} disabled={addingIndex !== null} onClick={() => void addPromptItems(promptResult.items.map((_, i) => i))} /></div>}
            </div>
          )}
        </div>
      </Section>

      <Section title="Product Catalog" icon="search" isDark={isDark}>
        <ProductCatalogBrowser isDark={isDark} pricebookId={pricebookId} onAdd={handleAdd} addedProducts={addedProducts} pendingProductIds={pendingProductIds} />
        {addError && <div style={{ marginTop: 8, fontSize: 12, color: t.error }}>{addError}</div>}
      </Section>

      <Section title="Pending Line Items" icon="layers" isDark={isDark}>
        <LineItemTree
          isDark={isDark}
          roots={roots}
          pricingModel={pricingModel}
          onUpdate={(id, patch) => setRoots(r => updateDraftNode(r, id, patch))}
          onRemove={id => setRoots(r => removeDraftNode(r, id))}
          pendingProductIds={pendingProductIds}
          bundleDiagnosticsByProductId={bundleDiagnosticsByProductId}
          currency={currency}
          pricingRules={pricingRules}
        />

        {validation.unresolvedNodes.length > 0 && (
          <div style={{ marginTop: 12, padding: 10, borderRadius: 10, border: `1px solid ${t.error}50`, fontSize: 12 }}>
            {validation.unresolvedNodes.map((n, i) => (
              <div key={i} style={{ color: t.error, display: "flex", alignItems: "center", gap: 6 }}>
                <Ic n="alert" s={12} /> {n.message}
              </div>
            ))}
          </div>
        )}
        {validation.userSelectionsRequired.length > 0 && (
          <div style={{ marginTop: 12, padding: 10, borderRadius: 10, border: `1px solid ${t.warn}50`, fontSize: 12, color: t.body }}>
            {validation.userSelectionsRequired.map((u, i) => (
              <div key={i}>Component group &quot;{u.groupName}&quot; in {u.path.join(" → ")} has no selection — add one of its candidates if needed.</div>
            ))}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12, fontSize: 14, fontWeight: 700, color: t.heading }}>
          Total: {formatCurrency(total, currency)}
        </div>
      </Section>

      {pendingConfig && (
        <BundleConfiguratorDialog
          // A new price (selling model) is a new configuration: remount so every field starts from it.
          key={pendingConfig.product.pricebookEntryId}
          isDark={isDark}
          configuration={pendingConfig}
          initial={pendingInitial}
          currency={currency}
          onConfirm={handleConfirmConfigured}
          onCancel={closeDialog}
          onChangePriceEntry={priceSwitching ? undefined : (entry, current) => void handleChangePriceEntry(entry, current)}
        />
      )}
    </div>
  );
}
