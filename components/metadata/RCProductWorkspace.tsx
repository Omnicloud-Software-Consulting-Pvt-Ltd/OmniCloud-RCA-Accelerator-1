"use client";

import React, { useState, useCallback, useEffect } from "react";
import { motion } from "framer-motion";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord, buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import {
  Ic, rcCssVars,
  autoCode, SELLING_MODELS, FAMILIES, CATEGORY_MAP, CATALOG_MAP,
} from "@/components/metadata/shared/productFields";
import FieldMappingTable from "@/components/metadata/shared/FieldMappingTable";
import type { ProductIntentMap } from "@/lib/products/ai/productIntent";
import { formatProductPrice } from "@/lib/products/price";
import { buildProductMappingRows } from "@/lib/products/ai/productMappingRows";
import type { ProductPayload } from "@/lib/products/types";
import type { DuplicateCheckResult } from "@/lib/duplicateDetection";
import DuplicateRecordModal from "@/components/duplicates/DuplicateRecordModal";
import { RecordAiPrompt, RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordField, RecordInput, RecordSelect, RecordTextarea, RecordToggle, RecordNotice, RecordOutlineButton, RecordPrimaryButton, JsonPreviewSection } from "@/components/forms/RecordForm";
import { ProductConfigurationPanel, RelationResolutionView } from "@/components/data/products/ProductConfigViews";
import { RELATION_KEYS, RELATION_META, type ProductConfiguration, type RelationKey, type RevenueConfigResolution } from "@/lib/products/revenueConfig";
import { promptGuideConfig } from "@/lib/ai/promptGuideConfig";
import { Disclosure, DISCLOSURE_LABELS, WarningsDisclosure } from "@/components/ui/Disclosure";

/* ─────────────────────────────────────────────────────────────────────────────
 * Types
 * ─────────────────────────────────────────────────────────────────────────── */
type ProductStatus = "Draft" | "Active" | "Archived";
type ProductType = "simple" | "bundle";
type DeployPhase = "idle" | "deploying" | "done";

interface ProductState {
  productName: string;
  productCode: string;
  status: ProductStatus;
  description: string;
  family: string;
  category: string;
  catalog: string;
  sellingModel: string;
  productType: ProductType;
  isActive: boolean;
  unitOfMeasure: string;
  classification: string;
  productOwner: string;
  priceBook: string;
  basePrice: string;
  currencyIsoCode: string;
  /** Verbatim "product type" text from the prompt (e.g. "Physical") — separate from the simple/bundle toggle above, which only controls actual bundle behavior. Shown in the Field Mapping table for traceability; only forwarded to Salesforce when it resolves to "Bundle" (Type is a restricted picklist). */
  productTypeRaw: string;
  /** null = the prompt said nothing about tax. There is no Product2/PricebookEntry field for this in standard Salesforce — never sent to /api/sf/products/save, shown here only so the meaning is never silently dropped. */
  taxIncluded: boolean | null;
  /** Revenue Cloud tax/billing configuration by record name — resolved in Salesforce (only the two policies are Product2 fields). */
  taxPolicy: string; taxTreatment: string; taxTreatmentItem: string; taxEngine: string; taxCode: string;
  billingPolicy: string; billingTreatment: string; billingTreatmentItem: string;
  /** Explicit record choices after an ambiguity (relation → Salesforce Id). */
  relationIds: Partial<Record<RelationKey, string>>;
}

interface StepResult {
  id?: string; name?: string; created?: boolean;
  matched?: { name: string }[]; items?: unknown[];
  pricebook?: string; unitPrice?: number;
  /** Price Book Entry decision tables refreshed after the price was saved (steps.pricingData). */
  refreshed?: string[];
  [k: string]: unknown;
}
interface DeployResult {
  success: boolean; salesforceId?: string; error?: string;
  steps: Record<string, StepResult>;
  errors: { step: string; error: string }[];
  skipped: { step: string; reason: string }[];
  warnings?: string[];
  /** Set by /save when the product was created but its PricebookEntry could not be written. */
  priceError?: string;
  /** Tax/billing relationship resolution, the configuration re-read from Salesforce and the per-request verification. */
  resolution?: RevenueConfigResolution | null;
  configuration?: ProductConfiguration | null;
  verification?: { label: string; expected: string | null; actual: string | null; passed: boolean }[];
}
type ValidationIssue = { field: string; msg: string };

/** Passed in when the workspace is opened via "Edit Product" from Product History, instead of "Create Product". */
export interface ProductEditContext {
  id: string;
  original: ProductPayload;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Constants
 * ─────────────────────────────────────────────────────────────────────────── */
const EMPTY_PRODUCT: ProductState = {
  productName: "", productCode: "", status: "Active", description: "",
  family: "", category: "", catalog: "", sellingModel: "One Time",
  productType: "simple", isActive: true, unitOfMeasure: "Each",
  classification: "", productOwner: "", priceBook: "Standard Price Book",
  basePrice: "", currencyIsoCode: "", productTypeRaw: "", taxIncluded: null,
  taxPolicy: "", taxTreatment: "", taxTreatmentItem: "", taxEngine: "", taxCode: "",
  billingPolicy: "", billingTreatment: "", billingTreatmentItem: "", relationIds: {},
};

const EXAMPLE_PROMPTS = [
  "Samsung Galaxy S25 mobile phone with black and silver colors under Electronics",
  "Salesforce CRM Enterprise subscription plan billed monthly",
  "Gaming laptop with RTX 5090, 64GB RAM, RGB keyboard, liquid cooling",
  "Smartwatch with AMOLED display, GPS, health monitoring, wireless charging",
  "Enterprise support contract billed quarterly for 2 years",
];

/* ─────────────────────────────────────────────────────────────────────────────
 * Edit mode — pre-populate from the CURRENT Salesforce values, diff back a
 * minimal patch on Save
 * ─────────────────────────────────────────────────────────────────────────── */
function fromEditDetail(p: ProductPayload): ProductState {
  return {
    ...EMPTY_PRODUCT,
    productName: p.productName,
    productCode: p.productCode,
    status: p.isActive !== false ? "Active" : "Draft",
    description: p.description ?? "",
    family: p.family ?? "",
    category: p.category ?? "",
    catalog: p.catalog ?? "",
    sellingModel: p.sellingModel ?? "",
    productType: p.productType === "bundle" ? "bundle" : "simple",
    isActive: p.isActive !== false,
    productOwner: p.productOwner ?? "",
    priceBook: p.priceBook || "Standard Price Book",
    basePrice: p.basePrice ?? "",
    currencyIsoCode: p.currencyIsoCode ?? "",
    unitOfMeasure: p.unitOfMeasure ?? "",
    classification: p.classification ?? "",
    taxPolicy: p.taxPolicy ?? "",
    billingPolicy: p.billingPolicy ?? "",
  };
}

/** Only the fields that actually differ from what was loaded — sent to PATCH /api/sf/products/[id]. */
function buildEditPatch(product: ProductState, original: ProductPayload): Partial<ProductPayload> {
  const patch: Partial<ProductPayload> = {};
  if (product.productName !== original.productName) patch.productName = product.productName;
  if (product.productCode !== original.productCode) patch.productCode = product.productCode;
  if (product.family !== original.family) patch.family = product.family;
  if ((product.category || undefined) !== original.category) patch.category = product.category || undefined;
  if ((product.catalog || undefined) !== original.catalog) patch.catalog = product.catalog || undefined;
  if ((product.description || undefined) !== original.description) patch.description = product.description || undefined;
  if (product.isActive !== (original.isActive !== false)) patch.isActive = product.isActive;
  if ((product.sellingModel || undefined) !== original.sellingModel) patch.sellingModel = product.sellingModel || undefined;
  if ((product.productOwner || undefined) !== original.productOwner) patch.productOwner = product.productOwner || undefined;
  if ((product.priceBook || undefined) !== original.priceBook) patch.priceBook = product.priceBook || undefined;
  if ((product.basePrice || undefined) !== original.basePrice) patch.basePrice = product.basePrice || undefined;
  if ((product.currencyIsoCode || undefined) !== original.currencyIsoCode) patch.currencyIsoCode = product.currencyIsoCode || undefined;
  if ((product.unitOfMeasure || undefined) !== original.unitOfMeasure && product.unitOfMeasure) patch.unitOfMeasure = product.unitOfMeasure;
  if ((product.classification || undefined) !== original.classification && product.classification) patch.classification = product.classification;
  // Tax/Billing: only what the user changed (the server resolves and verifies; related records are never written to Product2).
  for (const k of [...RELATION_KEYS, "taxCode" as const]) {
    const v = (product[k] || "").trim();
    if (v && v !== (original[k] ?? "")) patch[k] = v;
  }
  if (Object.keys(product.relationIds).length) patch.relationIds = product.relationIds;
  const wasBundle = original.productType === "bundle";
  if (product.productType === "bundle" && !wasBundle) patch.productType = "bundle";
  return patch;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Main Component
 * ─────────────────────────────────────────────────────────────────────────── */
export default function RCProductWorkspace({ isDark, editProductId, onSaved, onCancel }: {
  isDark: boolean;
  /** When set, opens in Edit mode: loads this Product2's current values from Salesforce and Save Changes updates it (never creates a new one). */
  editProductId?: string;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const notifySalesforceSuccess = useSalesforceSuccess();
  const [product, setProduct] = useState<ProductState>(EMPTY_PRODUCT);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiPhase, setAiPhase] = useState<"idle" | "generating" | "done" | "error">("idle");
  const [aiError, setAiError] = useState<string | null>(null);
  const [deployPhase, setDeployPhase] = useState<DeployPhase>("idle");
  const [deployResult, setDeployResult] = useState<DeployResult | null>(null);
  const [deployError, setDeployError] = useState<string | null>(null);
  const [validationIssues, setValidationIssues] = useState<ValidationIssue[]>([]);
  const [showPreview, setShowPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  // Whether Product Code was explicitly set (by the user, or by an AI extraction that found one
  // in the prompt) rather than auto-derived from the Product Name — state, not a ref, because the
  // Field Mapping table needs to read it during render.
  const [codeIsManual, setCodeIsManual] = useState(!!editProductId);
  const [intent, setIntent] = useState<ProductIntentMap | null>(null);
  const isEditMode = !!editProductId;
  const [editContext, setEditContext] = useState<ProductEditContext | null>(null);
  const [editLoad, setEditLoad] = useState<"loading" | "ready" | "error">(editProductId ? "loading" : "ready");
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  const [duplicateCheck, setDuplicateCheck] = useState<DuplicateCheckResult | null>(null);
  // Prompt configuration that was mentioned but not applied (from generate-payload) — shown, never silently dropped.
  const [aiNotes, setAiNotes] = useState<string[]>([]);
  // Tax/billing relationships resolved in Salesforce (preview before deploy).
  const [resolution, setResolution] = useState<RevenueConfigResolution | null>(null);
  const [resolving, setResolving] = useState(false);
  // Unit of Measure values from THIS org (UnitOfMeasure records + Quantity Unit Of Measure picklist) — never a hardcoded list.
  const [uomOptions, setUomOptions] = useState<string[] | null>(null);
  useEffect(() => {
    fetch("/api/sf/products/options").then(r => r.json()).then(d => { if (d.success) setUomOptions((d.unitsOfMeasure as { value: string }[]).map(u => u.value)); }).catch(() => setUomOptions(null));
  }, []);

  /* ── Edit mode: load the product's CURRENT Salesforce values ── */
  useEffect(() => {
    if (!editProductId) return;
    fetch(`/api/sf/products/${editProductId}`)
      .then(async res => {
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error ?? "Could not load this product");
        setEditContext({ id: editProductId, original: data.product });
        setProduct(fromEditDetail(data.product));
        setEditLoad("ready");
      })
      .catch(err => {
        setEditLoadError(err instanceof Error ? err.message : "Could not load this product");
        setEditLoad("error");
      });
  }, [editProductId]);

  const cssVars = rcCssVars(isDark);

  // Product Code auto-derives from Product Name as the user types, exactly like typing it in
  // manually always has — applied directly where productName changes (here, and in handleGenerate
  // below) rather than via a reactive effect, so there's no synchronous setState-in-effect.
  const setField = useCallback(<K extends keyof ProductState>(key: K, value: ProductState[K]) => {
    setProduct(p => {
      const next = { ...p, [key]: value };
      if (key === "family") {
        next.catalog = CATALOG_MAP[value as string] ?? "";
        next.category = "";
      }
      if (key === "productName" && !codeIsManual) {
        next.productCode = autoCode(value as string);
      }
      // Product2 has no Status field — IsActive is what Salesforce stores, so the
      // two controls are kept in sync instead of letting them contradict each other.
      if (key === "status") next.isActive = value === "Active";
      if (key === "isActive") next.status = value ? "Active" : (p.status === "Active" ? "Draft" : p.status);
      return next;
    });
    if (key === "productCode") setCodeIsManual(true);
  }, [codeIsManual]);

  const validate = useCallback(() => {
    const issues: ValidationIssue[] = [];
    if (!product.productName.trim()) issues.push({ field: "Product Name", msg: "Required" });
    if (!product.productCode.trim()) issues.push({ field: "Product Code", msg: "Required" });
    if (!product.family.trim()) issues.push({ field: "Family", msg: "Required" });
    setValidationIssues(issues);
    return issues;
  }, [product]);

  /* ── AI Generate ── */
  const handleGenerate = useCallback(async () => {
    if (!aiPrompt.trim() || aiPhase === "generating") return;
    setAiPhase("generating");
    setAiError(null);
    setCodeIsManual(false);

    try {
      const res = await fetch("/api/sf/products/generate-payload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: aiPrompt }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setAiError(data.error ?? "Generation failed");
        setAiPhase("error");
        return;
      }
      const p = data.payload;
      const nextIntent: ProductIntentMap | null = data.intent ?? null;
      setProduct(prev => ({
        ...prev,
        productName:    p.productName  ?? "",
        productCode:    p.productCode || autoCode(p.productName ?? ""),
        status:         p.isActive !== false ? "Active" : "Draft",
        description:    p.description  ?? "",
        family:         p.family       ?? "",
        category:       p.category     ?? "",
        catalog:        p.catalog      ?? "",
        // Unspecified in the prompt stays blank — never force "One Time" just to fill the field.
        sellingModel:   p.sellingModel ?? "",
        productType:    p.productType === "bundle" ? "bundle" : "simple",
        productTypeRaw: nextIntent?.productType.value ?? "",
        isActive:       p.isActive !== false,
        unitOfMeasure:  p.unitOfMeasure || "Each",
        classification: p.classification ?? "",
        productOwner:   p.productOwner ?? "",
        // The extracted price was previously never copied into the form, so every
        // AI-generated product reached /save with basePrice "" and no PricebookEntry.
        basePrice:      p.basePrice ?? "",
        priceBook:      p.priceBook || "Standard Price Book",
        currencyIsoCode: p.currencyIsoCode ?? "",
        taxIncluded:    nextIntent?.taxIncluded.value ?? null,
        taxPolicy:      p.taxPolicy ?? "",
        taxTreatment:   p.taxTreatment ?? "",
        taxTreatmentItem: p.taxTreatmentItem ?? "",
        taxEngine:      p.taxEngine ?? "",
        taxCode:        p.taxCode ?? "",
        billingPolicy:  p.billingPolicy ?? "",
        billingTreatment: p.billingTreatment ?? "",
        billingTreatmentItem: p.billingTreatmentItem ?? "",
        relationIds:    {},
      }));
      setAiNotes(Array.isArray(data.notes) ? data.notes : []);
      setResolution(null);
      // Only treat the code as "explicitly set" if the AI actually extracted one from the
      // prompt — otherwise leave it false so the existing auto-generate-from-name effect fills
      // it in (a system default, shown as such in the Field Mapping table), same as manual entry.
      setCodeIsManual(nextIntent?.productCode.provenance === "explicit");
      setIntent(nextIntent);
      setAiPhase("done");
      setValidationIssues([]);
    } catch {
      setAiError("Network error — could not reach AI");
      setAiPhase("error");
    }
  }, [aiPrompt, aiPhase]);

  /* ── Tax / Billing relationships → real Salesforce records (preview; nothing is written) ── */
  const relationsRequested = RELATION_KEYS.some(k => product[k].trim()) || Object.keys(product.relationIds).length > 0;
  const checkRelations = useCallback(async (): Promise<RevenueConfigResolution | null> => {
    if (!RELATION_KEYS.some(k => product[k].trim()) && !Object.keys(product.relationIds).length) { setResolution(null); return null; }
    setResolving(true);
    try {
      const res = await fetch("/api/sf/products/configuration/resolve", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ relations: Object.fromEntries(RELATION_KEYS.map(k => [k, product[k]])), ids: product.relationIds, productId: editContext?.id ?? null }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) { setDeployError(data.error ?? "Could not check the tax/billing configuration"); return null; }
      setResolution(data.resolution);
      return data.resolution as RevenueConfigResolution;
    } catch { setDeployError("Network error — could not check the tax/billing configuration"); return null; }
    finally { setResolving(false); }
  }, [product, editContext]);
  const pickRelation = (key: RelationKey, id: string) => setProduct(p => ({ ...p, relationIds: { ...p.relationIds, [key]: id } }));

  /* ── Deploy ── */
  const proceedToSave = useCallback(async (opts: { allowDuplicateName?: boolean } = {}) => {
    setDeployPhase("deploying");
    setDeployError(null);

    const payload = {
      // Only set after the user explicitly chose "Continue Anyway" on the exact-name duplicate warning.
      ...(opts.allowDuplicateName ? { allowDuplicateName: true } : {}),
      productName:    product.productName,
      productCode:    product.productCode,
      family:         product.family,
      category:       product.category,
      catalog:        product.catalog,
      description:    product.description,
      isActive:       product.isActive,
      sellingModel:   product.sellingModel,
      unitOfMeasure:  product.unitOfMeasure,
      productType:    product.productType,
      classification: product.classification || undefined,
      productOwner:   product.productOwner,
      priceBook:      product.priceBook,
      basePrice:      product.basePrice,
      currencyIsoCode: product.currencyIsoCode || undefined,
      ...Object.fromEntries(RELATION_KEYS.map(k => [k, product[k].trim() || undefined])),
      taxCode:        product.taxCode.trim() || undefined,
      relationIds:    Object.keys(product.relationIds).length ? product.relationIds : undefined,
    };

    try {
      const res = await fetch("/api/sf/products/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        // The backend re-runs the same duplicate check as its own final gate
        // (§21) — surface that result the same way the frontend pre-check
        // would have, rather than a generic error, in case a concurrent
        // request created it between our pre-check and this save.
        if (data.duplicate) {
          setDuplicateCheck(data.duplicate as DuplicateCheckResult);
          setDeployPhase("idle");
          return;
        }
        if (data.resolution) setResolution(data.resolution as RevenueConfigResolution);
        setDeployError(data.error ?? "Deployment failed");
        setDeployPhase("idle");
        return;
      }
      setDeployResult(data as DeployResult);
      if (data.resolution) setResolution(data.resolution as RevenueConfigResolution);
      setDeployPhase("done");

      const instanceUrl = loadSession()?.instanceUrl;
      if (instanceUrl && data.salesforceId) {
        const record = toCreatedSalesforceRecord(instanceUrl, "Product2", data.salesforceId, product.productName);
        notifySalesforceSuccess({
          title: "Product Created Successfully",
          message: data.priceError
            ? `${record.recordName} was created in Salesforce, but its price was NOT saved: ${data.priceError}`
            : `${record.recordName} has been successfully created in Salesforce.`,
          records: [record],
        });
      }
    } catch {
      setDeployError("Network error — could not reach Salesforce");
      setDeployPhase("idle");
    }
  }, [product, notifySalesforceSuccess]);

  const handleDeploy = useCallback(async () => {
    const issues = validate();
    if (issues.length > 0) return;

    // Tax/Billing configuration is resolved (and shown) before anything is created; a missing, ambiguous or inconsistent
    // record stops here — the user picks a candidate or corrects the name.
    if (relationsRequested) {
      setDeployError(null);
      const r = await checkRelations();
      if (!r) return;
      if (r.blockers.length) { setDeployError(`Not created — fix the tax/billing configuration first: ${r.blockers.join(" · ")}`); return; }
    }

    setDeployPhase("deploying");
    setDeployError(null);

    // Duplicate Prevention pre-check (§1, §20) — runs before the create
    // request itself. Advisory only: /api/sf/products/save re-runs this
    // exact check server-side as the final authority (§21), so a failed
    // pre-check (network hiccup) doesn't need to block the user — it just
    // means the backend gate is the one that'll catch a real duplicate.
    try {
      const res = await fetch("/api/sf/products/check-duplicate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ key: "product", name: product.productName }] }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const result = data.results.product as DuplicateCheckResult;
        // Only an exact full-name match interrupts creation — a name that merely contains (or is contained in) an existing one is a different product.
        if (result.isDuplicate) {
          setDuplicateCheck(result);
          setDeployPhase("idle");
          return;
        }
      }
    } catch { /* pre-check failed — fall through to the backend's own authoritative check */ }

    await proceedToSave();
  }, [product, validate, proceedToSave, relationsRequested, checkRelations]);

  const handleReset = () => {
    setProduct(EMPTY_PRODUCT);
    setAiPrompt("");
    setAiPhase("idle");
    setAiError(null);
    setDeployPhase("idle");
    setDeployResult(null);
    setDeployError(null);
    setValidationIssues([]);
    setShowPreview(false);
    setCodeIsManual(false);
    setIntent(null);
    setDuplicateCheck(null);
    setAiNotes([]);
    setResolution(null);
  };

  /* ── Save edit (UPDATE, never CREATE) ── */
  const handleSaveEdit = useCallback(async () => {
    if (!editContext) return;
    const issues = validate();
    if (issues.length > 0) return;

    const patch = buildEditPatch(product, editContext.original);
    if (Object.keys(patch).length === 0) {
      setDeployError("No changes to save.");
      return;
    }

    setDeployPhase("deploying");
    setDeployError(null);

    try {
      const res = await fetch(`/api/sf/products/${editContext.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patch }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (data.resolution) setResolution(data.resolution as RevenueConfigResolution);
        setDeployError(data.error ?? "Update failed");
        setDeployPhase("idle");
        return;
      }
      setDeployResult(data as DeployResult);
      setDeployPhase("done");

      const instanceUrl = loadSession()?.instanceUrl;
      if (instanceUrl) {
        const record = toCreatedSalesforceRecord(instanceUrl, "Product2", editContext.id, product.productName);
        notifySalesforceSuccess({
          title: "Product Updated Successfully",
          message: `${record.recordName} has been successfully updated in Salesforce.`,
          records: [record],
        });
      }
      // onSaved (back to Product History + refresh) now runs from the "Product Updated" screen's Back button.
    } catch {
      setDeployError("Network error — could not reach Salesforce");
      setDeployPhase("idle");
    }
  }, [editContext, product, validate, notifySalesforceSuccess]);

  /* ── Edit mode: block the form until the current Salesforce values have loaded ── */
  if (isEditMode && editLoad !== "ready") {
    return (
      <div className="flex flex-col h-full items-center justify-center" style={cssVars}>
        {editLoad === "loading" ? (
          <div className="flex items-center gap-2 text-[13px]" style={{ color: "var(--rc-text-muted)" }}>
            <motion.span animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }}>
              <Ic n="refresh" s={16} />
            </motion.span>
            Loading product…
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 text-center px-6">
            <div style={{ color: "#E84444" }}><Ic n="alert" s={22} /></div>
            <p className="text-[13px]" style={{ color: "var(--rc-text-primary)" }}>{editLoadError}</p>
            <motion.button onClick={onCancel}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-medium cursor-pointer"
              style={{ color: "var(--rc-text-muted)", border: "1px solid var(--rc-field-border)", background: "transparent" }}
              whileTap={{ scale: 0.96 }}>
              <Ic n="arrow-left" s={12} />Back
            </motion.button>
          </div>
        )}
      </div>
    );
  }

  const payloadJson = JSON.stringify({
    productName:    product.productName,
    productCode:    product.productCode,
    family:         product.family,
    category:       product.category,
    catalog:        product.catalog,
    description:    product.description,
    isActive:       product.isActive,
    unitOfMeasure:  product.unitOfMeasure,
    sellingModel:   product.sellingModel,
    productType:    product.productType,
    classification: product.classification || undefined,
    // Same values Create Record sends (proceedToSave) — empty strings included, so the preview is the exact body.
    productOwner:   product.productOwner,
    priceBook:      product.priceBook,
    basePrice:      product.basePrice,
    currencyIsoCode: product.currencyIsoCode || undefined,
    ...Object.fromEntries(RELATION_KEYS.map(k => [k, product[k].trim() || undefined])),
    taxCode:        product.taxCode.trim() || undefined,
    relationIds:    Object.keys(product.relationIds).length ? product.relationIds : undefined,
  }, null, 2);

  const mappingRows = buildProductMappingRows(product, intent, codeIsManual);

  const statusColors: Record<ProductStatus, { bg: string; text: string; border: string }> = {
    Draft:    { bg: "rgba(0,212,255,0.10)",   text: "#00D4FF", border: "rgba(0,212,255,0.28)"  },
    Active:   { bg: "rgba(30,144,255,0.12)",  text: "#1E90FF", border: "rgba(30,144,255,0.30)" },
    Archived: { bg: "rgba(90,120,160,0.08)",  text: "rgba(90,120,160,0.7)", border: "rgba(90,120,160,0.22)" },
  };

  const categories = CATEGORY_MAP[product.family] ?? [];
  const requiredFilled = [product.productName, product.productCode, product.family].filter(v => v.trim()).length;
  const allRequired = requiredFilled === 3;
  const deploying = deployPhase === "deploying";
  const done = deployPhase === "done" && !!deployResult;
  const dim = isDark ? "rgba(120,150,190,0.6)" : "rgba(0,15,55,0.55)";
  const goToPreview = () => { if (validate().length === 0) setShowPreview(true); };
  const cancel = onCancel;

  const header = (
    <RecordFormHeader
      isDark={isDark}
      icon="package"
      color="#1E90FF"
      title={isEditMode ? "Edit Product" : "Create Product"}
      subtitle="3 sections · 3 required fields"
      onCancel={cancel}
      progress={{ filled: requiredFilled, total: 3 }}
      badges={product.productName ? (
        <>
          {isEditMode && (
            <span className="text-[9px] font-semibold px-2 py-0.5 rounded-full" style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.35)", color: "#F59E0B" }}>EDITING</span>
          )}
          <span className="text-[9px] font-semibold px-2 py-0.5 rounded-full"
            style={{ background: statusColors[product.status].bg, border: `1px solid ${statusColors[product.status].border}`, color: statusColors[product.status].text }}>
            {product.status}
          </span>
        </>
      ) : undefined}
    />
  );

  const footer = (
    <RecordFormFooter isDark={isDark} onCancel={cancel}>
      <RecordOutlineButton isDark={isDark} label="Validate" icon="check" onClick={() => { validate(); }} />
      <RecordPrimaryButton isDark={isDark} label="Preview Record" icon="eye" disabled={!allRequired} onClick={goToPreview} />
    </RecordFormFooter>
  );

  const deployItems = deployResult ? [
    deployResult.steps.product        && { ok: true,  label: isEditMode ? "Product2 updated" : "Product2 created" },
    deployResult.steps.catalog        && { ok: true,  label: `Catalog: ${(deployResult.steps.catalog as StepResult).name}` },
    deployResult.steps.sellingModel   && { ok: true,  label: "Selling Model linked" },
    deployResult.steps.unitOfMeasure  && { ok: true,  label: `Unit of Measure: ${(deployResult.steps.unitOfMeasure as StepResult).value}` },
    deployResult.steps.taxPolicy      && { ok: true,  label: `Tax Policy assigned: ${(deployResult.steps.taxPolicy as StepResult).name}` },
    deployResult.steps.billingPolicy  && { ok: true,  label: `Billing Policy assigned: ${(deployResult.steps.billingPolicy as StepResult).name}` },
    ...(deployResult.verification ?? []).filter(v => v.passed).map(v => ({ ok: true, label: `Verified: ${v.label}` })),
    deployResult.steps.classification && { ok: true,  label: `Classification: ${(deployResult.steps.classification as StepResult).value}` },
    // Shows the UnitPrice Salesforce actually stored (read back server-side), not the form value.
    deployResult.steps.pricebookEntry && { ok: true,  label: `Price saved: ${formatProductPrice((deployResult.steps.pricebookEntry as StepResult).unitPrice, (deployResult.steps.pricebookEntry as StepResult).currencyIsoCode as string | undefined)} in ${(deployResult.steps.pricebookEntry as StepResult).pricebook}` },
    (deployResult.steps.pricingData?.refreshed as string[] | undefined)?.length ? { ok: true, label: `Pricing data refreshed: ${(deployResult.steps.pricingData!.refreshed as string[]).join(", ")}` } : undefined,
    ...deployResult.errors.map(e => ({ ok: false, label: e.step === "pricebookEntry" ? `Price NOT saved: ${e.error}` : `Error: ${e.step} — ${e.error}` })),
    ...deployResult.skipped.map(s => ({ ok: null,  label: `Skipped: ${s.step} — ${s.reason}` })),
    ...(deployResult.warnings ?? []).map(w => ({ ok: null, label: w })),
  ].filter(Boolean) as { ok: boolean | null; label: string }[] : [];

  const jsonPreview = (
    <JsonPreviewSection
      isDark={isDark}
      data={isEditMode && editContext
        ? { request: `PATCH /api/sf/products/${editContext.id}`, body: { patch: buildEditPatch(product, editContext.original) } }
        : { request: "POST /api/sf/products/save", body: JSON.parse(payloadJson) }}
      description={isEditMode
        ? "Only the fields you changed are sent — Save Changes updates this Product2, it never creates a new one."
        : "What Create Record sends. The server creates the Product2, its Price Book Entry and Revenue Cloud links, then re-reads them from Salesforce."}
    />
  );

  const duplicateModal = duplicateCheck && (
    <DuplicateRecordModal
      isDark={isDark}
      kind="product"
      requestedName={product.productName}
      result={duplicateCheck}
      onClose={() => {
        const wasAdvisoryOnly = !duplicateCheck.isDuplicate;
        setDuplicateCheck(null);
        if (wasAdvisoryOnly) void proceedToSave();
      }}
      onChooseAnotherName={() => { setDuplicateCheck(null); setShowPreview(false); }}
      onUseExisting={duplicateCheck.isDuplicate ? () => { setDuplicateCheck(null); onCancel?.(); } : undefined}
      // "Continue Anyway" on an exact-name duplicate: re-submits with an explicit override that skips ONLY the
      // duplicate-name gate — validation, price/config checks and Salesforce's own rules still apply on the server.
      onContinue={duplicateCheck.isDuplicate && !editContext ? () => { setDuplicateCheck(null); void proceedToSave({ allowDuplicateName: true }); } : undefined}
      continueLabel="Continue Anyway"
    />
  );

  /* ── Record Created / Product Updated ── */
  if (done && deployResult) {
    const savedId = deployResult.salesforceId ?? editContext?.id ?? null;
    const instanceUrl = loadSession()?.instanceUrl;
    return (
      <div className="flex flex-col h-full min-h-0" style={cssVars}>
        <RecordSuccessScreen
          isDark={isDark}
          objectLabel="Product"
          title={isEditMode ? "Product Updated" : "Product Created"}
          recordId={savedId}
          recordName={product.productName}
          message={deployResult.priceError
            ? `Created in Salesforce, but its price was NOT saved: ${deployResult.priceError}`
            : isEditMode ? "Product updated in Salesforce." : "Product created in Salesforce."}
          salesforceUrl={instanceUrl && savedId ? buildSalesforceRecordUrl(instanceUrl, "Product2", savedId) : null}
          onCreateAnother={isEditMode ? undefined : handleReset}
          createAnotherLabel="+ Create Another Product"
          onReturn={isEditMode ? (onSaved ?? cancel) : cancel}
          returnLabel={isEditMode ? "Back to Product History" : "Back to Products"}
        >
          <div className="flex flex-col gap-4">
            <RecordSection isDark={isDark} icon="check-circle" label={isEditMode ? "What was updated" : "What was created"} columns={0}
              right={
                <button type="button" className="flex items-center gap-1 text-[10.5px] font-mono cursor-pointer" style={{ color: isDark ? "#3AABFF" : "#1789B0", background: "transparent", border: "none" }}
                  onClick={() => { void navigator.clipboard.writeText(savedId ?? ""); setCopied(true); setTimeout(() => setCopied(false), 1600); }}>
                  {savedId}<Ic n="copy" s={11} />{copied && <span style={{ color: "#00C875" }}>Copied</span>}
                </button>
              }>
              <div className="flex flex-col gap-1">
                {deployItems.map((item, i) => (
                  <div key={i} className="flex items-center gap-1.5 text-[11.5px]" style={{ color: item.ok === true ? "#00C875" : item.ok === false ? "#FF4066" : dim }}>
                    <Ic n={item.ok === true ? "check-circle" : item.ok === false ? "x-circle" : "info"} s={12} />
                    {item.label}
                  </div>
                ))}
              </div>
            </RecordSection>
            {deployResult.configuration && (
              <ProductConfigurationPanel isDark={isDark} c={deployResult.configuration} verification={deployResult.verification} title="Final product configuration (re-read from Salesforce)" />
            )}
          </div>
        </RecordSuccessScreen>
      </div>
    );
  }

  /* ── Preview Record (Core CRM-style review before saving) ── */
  if (showPreview) {
    const editPatch = isEditMode && editContext ? buildEditPatch(product, editContext.original) : null;
    const changedKeys = editPatch ? Object.keys(editPatch) : [];
    const fields = reviewFields([
      ["Product Name", product.productName],
      ["Product Code", product.productCode],
      ["Product Status", product.status],
      ["Is Active", product.isActive],
      ["Product Type", product.productType === "bundle" ? "Bundle" : "Simple"],
      ["Unit of Measure", product.unitOfMeasure],
      ["Product Family", product.family],
      ["Product Category", product.category],
      ["Product Catalog", product.catalog],
      ["Selling Model", product.sellingModel],
      ["Product Classification", product.classification],
      ["Product Owner", product.productOwner],
      ["Price Book", product.priceBook],
      ["Base Price", formatProductPrice(product.basePrice, product.currencyIsoCode)],
      ["Currency", product.currencyIsoCode],
      ["Tax Included", product.taxIncluded === null ? "" : product.taxIncluded ? "Included" : "Excluded"],
      ["Tax Policy", product.taxPolicy],
      ["Tax Treatment", product.taxTreatment],
      ["Tax Treatment Item", product.taxTreatmentItem],
      ["Tax Engine", product.taxEngine],
      ["Tax Code", product.taxCode],
      ["Billing Policy", product.billingPolicy],
      ["Billing Treatment", product.billingTreatment],
      ["Billing Treatment Item", product.billingTreatmentItem],
    ]);
    if (product.description) fields.push({ label: "Description", value: product.description, span: 2 });
    const checks = [
      { ok: validationIssues.length === 0, text: validationIssues.length === 0 ? "Required fields (Product Name, Product Code, Family) are filled." : validationIssues.map(i => `${i.field}: ${i.msg}`).join(" · ") },
      ...(isEditMode
        ? [{ ok: changedKeys.length > 0, icon: "edit", text: changedKeys.length > 0 ? `Only the changed fields are sent: ${changedKeys.join(", ")}. This updates the existing Product2 — it never creates a new one.` : "No changes to save." }]
        : [
          { ok: true, icon: "info", text: "Creates the Product2, its Price Book Entry and Revenue Cloud links, then re-reads them from Salesforce." },
          { ok: true, icon: "search", text: "An exact-name duplicate check runs before the product is created." },
        ]),
      ...(relationsRequested
        ? resolution
          ? [
            ...resolution.blockers.map(b => ({ ok: false, text: b })),
            ...resolution.warnings.map(w => ({ ok: false, icon: "info", text: w })),
            ...(resolution.blockers.length === 0 ? [{ ok: true, text: "Tax/Billing configuration resolved to existing Salesforce records." }] : []),
          ]
          : [{ ok: true, icon: "info", text: "Tax/Billing names are resolved to existing Salesforce records before anything is saved." }]
        : []),
      ...(product.taxIncluded !== null ? [{ ok: true, icon: "info", text: "Tax Included is not sent to Salesforce — Product2/PricebookEntry have no standard field for it." }] : []),
    ];
    return (
      <div className="flex flex-col h-full min-h-0" style={cssVars}>
        <RecordPreviewScreen
          isDark={isDark}
          objectLabel="Product"
          recordName={product.productName || "New Product"}
          icon="package"
          color="#1E90FF"
          fields={fields}
          checks={checks}
          saving={deploying || resolving}
          savingLabel={isEditMode ? "Saving Changes…" : "Creating…"}
          error={deployError ?? undefined}
          onBack={() => { setShowPreview(false); setDeployError(null); }}
          onCreate={isEditMode ? handleSaveEdit : handleDeploy}
          onCancel={cancel}
          createLabel={isEditMode ? "Save Changes" : "Create Record"}
        >
          {resolution && (
            <RecordSection isDark={isDark} icon="dollar-sign" label="Tax & Billing Configuration" columns={0}>
              <RelationResolutionView isDark={isDark} resolution={resolution} onPick={pickRelation} />
            </RecordSection>
          )}
          {product.productName && (
            <RecordSection isDark={isDark} icon="cpu" label="AI Field Mapping" columns={0}>
              {/* Per-field AI extraction detail (Provided / Default / Not specified) — hidden until asked for. */}
              <Disclosure isDark={isDark} label={`${DISCLOSURE_LABELS.ai} — field mapping`} icon="cpu">
                <FieldMappingTable rows={mappingRows} />
              </Disclosure>
            </RecordSection>
          )}
          {jsonPreview}
        </RecordPreviewScreen>
        {duplicateModal}
      </div>
    );
  }

  return (
    <RecordFormShell header={header} footer={footer} style={cssVars}>
      <RecordFormBody>
        {isEditMode && (
          <RecordNotice isDark={isDark}>Editing an existing Salesforce product — Save Changes updates this record, it never creates a new one.</RecordNotice>
        )}
        {deployError && <RecordNotice isDark={isDark} tone="error">{deployError}</RecordNotice>}

        {(
          <>
            {/* ═══════ AI PROMPT ═══════ */}
            <RecordAiPrompt
              isDark={isDark}
              subject="product"
              prompt={aiPrompt}
              onPromptChange={setAiPrompt}
              onGenerate={handleGenerate}
              generating={aiPhase === "generating"}
              placeholder="Describe the product requirements in natural language… e.g. Samsung Galaxy S25 mobile phone with black and green colors under Electronics family with yearly support subscription."
              guide={promptGuideConfig.product}
              status={aiPhase === "done"
                ? <span className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: "#00C875" }}><Ic n="check-circle" s={13} />Fields filled from your prompt — review them below</span>
                : undefined}
            >
              <div>
                <p className="text-[10px] font-semibold mb-1.5" style={{ color: dim }}>Quick examples — click to use:</p>
                <div className="flex flex-wrap gap-1.5">
                  {EXAMPLE_PROMPTS.map((ex, i) => (
                    <button key={i} type="button" onClick={() => setAiPrompt(ex)}
                      className="text-left px-2.5 py-1 rounded-md text-[10.5px] cursor-pointer"
                      style={{ color: isDark ? "rgba(0,212,255,0.85)" : "#0047AB", border: isDark ? "1px solid rgba(0,212,255,0.25)" : "1px solid rgba(0,71,171,0.3)", background: "transparent" }}>
                      {ex}
                    </button>
                  ))}
                </div>
              </div>
              {aiError && <RecordNotice isDark={isDark} tone="error">{aiError}</RecordNotice>}
              {aiNotes.length > 0 && (
                <WarningsDisclosure isDark={isDark} label="View Warnings & Diagnostics — requested but not applied" warnings={aiNotes} />
              )}
            </RecordAiPrompt>

            {/* ═══════ PRODUCT DETAILS ═══════ */}
            <RecordSection isDark={isDark} index={0} icon="package" label="Product Details">
              <RecordField isDark={isDark} label="Product Name" required span={2} apiName="Name">
                <RecordInput isDark={isDark} value={product.productName} onChange={v => setField("productName", v)} placeholder="Enter product name…" />
              </RecordField>
              <RecordField isDark={isDark} label="Product Code" required apiName="ProductCode" hint={codeIsManual ? undefined : "Generated from the name — edit to override"}>
                <RecordInput isDark={isDark} value={product.productCode} onChange={v => { setCodeIsManual(true); setField("productCode", v); }} placeholder="AUTO_GENERATED" mono />
              </RecordField>
              <RecordField isDark={isDark} label="Product Status">
                <RecordSelect isDark={isDark} value={product.status} onChange={v => setField("status", v as ProductStatus)} options={["Draft", "Active", "Archived"]} />
              </RecordField>
              <RecordField isDark={isDark} label="Product Type" apiName="Type">
                <RecordSelect isDark={isDark} value={product.productType} onChange={v => setField("productType", v as ProductType)} options={[{ value: "simple", label: "Simple" }, { value: "bundle", label: "Bundle" }]} />
              </RecordField>
              <RecordField isDark={isDark} label="Unit of Measure" apiName="QuantityUnitOfMeasure"
                error={uomOptions && product.unitOfMeasure && !uomOptions.some(u => u.toLowerCase() === product.unitOfMeasure.toLowerCase()) ? "Not a Unit of Measure in this org — it won't be applied." : undefined}>
                {uomOptions && uomOptions.length > 0 ? (
                  <RecordSelect isDark={isDark} value={product.unitOfMeasure} onChange={v => setField("unitOfMeasure", v)} placeholder="Select Unit of Measure…"
                    options={product.unitOfMeasure && !uomOptions.some(u => u.toLowerCase() === product.unitOfMeasure.toLowerCase()) ? [product.unitOfMeasure, ...uomOptions] : uomOptions} />
                ) : (
                  <RecordInput isDark={isDark} value={product.unitOfMeasure} onChange={v => setField("unitOfMeasure", v)} placeholder="validated against Salesforce" />
                )}
              </RecordField>
              <RecordField isDark={isDark} label="Is Active" apiName="IsActive">
                <RecordToggle isDark={isDark} value={product.isActive} onChange={v => setField("isActive", v)} options={[{ label: "Yes", value: true }, { label: "No", value: false }]} />
              </RecordField>
              <RecordField isDark={isDark} label="Product Classification">
                <RecordInput isDark={isDark} value={product.classification} onChange={v => setField("classification", v)} placeholder="e.g. Mobile Phone" />
              </RecordField>
              <RecordField isDark={isDark} label="Description" span={2} apiName="Description">
                <RecordTextarea isDark={isDark} value={product.description} onChange={v => setField("description", v)} placeholder="Enter product description…" rows={3} />
              </RecordField>
              {validationIssues.length > 0 && (
                <div className="sm:col-span-2">
                  <RecordNotice isDark={isDark} tone="error">{validationIssues.map(i => i.msg ? `${i.field}: ${i.msg}` : i.field).join(" · ")}</RecordNotice>
                </div>
              )}
            </RecordSection>

            {/* ═══════ REVENUE CLOUD CONFIGURATION ═══════ */}
            <RecordSection isDark={isDark} index={1} icon="layers" label="Revenue Cloud Configuration">
              <RecordField isDark={isDark} label="Product Family" required apiName="Family">
                <RecordSelect isDark={isDark} value={product.family || ""} onChange={v => setField("family", v)} placeholder="Select Product Family…" options={FAMILIES} />
              </RecordField>
              <RecordField isDark={isDark} label="Product Category">
                <RecordSelect isDark={isDark} value={product.category || ""} onChange={v => setField("category", v)} placeholder={categories.length ? "Select Product Category…" : "Pick a Product Family first"} options={categories} />
              </RecordField>
              <RecordField isDark={isDark} label="Product Catalog">
                <RecordInput isDark={isDark} value={product.catalog} onChange={v => setField("catalog", v)} placeholder="Electronics Catalog" />
              </RecordField>
              <RecordField isDark={isDark} label="Selling Model">
                <RecordSelect isDark={isDark} value={product.sellingModel} onChange={v => setField("sellingModel", v)} placeholder="Select Selling Model…" options={SELLING_MODELS} />
              </RecordField>
              <RecordField isDark={isDark} label="Product Owner">
                <RecordInput isDark={isDark} value={product.productOwner} onChange={v => setField("productOwner", v)} placeholder="e.g. jane.doe@company.com" />
              </RecordField>
              <RecordField isDark={isDark} label="Price Book">
                <RecordInput isDark={isDark} value={product.priceBook} onChange={v => setField("priceBook", v)} placeholder="Standard Price Book" />
              </RecordField>
              <RecordField isDark={isDark} label="Base Price" apiName="UnitPrice">
                <RecordInput isDark={isDark} type="number" value={product.basePrice} onChange={v => setField("basePrice", v)} placeholder="0.00" />
              </RecordField>
              <RecordField isDark={isDark} label="Currency" apiName="CurrencyIsoCode">
                <RecordInput isDark={isDark} value={product.currencyIsoCode} onChange={v => setField("currencyIsoCode", v)} placeholder="USD" />
              </RecordField>
              <RecordField isDark={isDark} label="Product Type (as stated)">
                <RecordInput isDark={isDark} value={product.productTypeRaw} onChange={v => setField("productTypeRaw", v)} placeholder="e.g. Physical" />
              </RecordField>
              <RecordField isDark={isDark} label="Tax Included" hint="Not sent to Salesforce — Product2/PricebookEntry have no standard field for it. Kept so the prompt's meaning isn't lost.">
                <RecordToggle isDark={isDark} value={product.taxIncluded} onChange={v => setField("taxIncluded", v)} options={[{ label: "Yes", value: true }, { label: "No", value: false }, { label: "Not specified", value: null }]} />
              </RecordField>
            </RecordSection>

            {/* ═══════ TAX & BILLING CONFIGURATION ═══════ */}
            <RecordSection isDark={isDark} index={2} icon="dollar-sign" label="Tax & Billing Configuration"
              description="Only Tax Policy and Billing Policy are Product2 fields (TaxPolicyId / BillingPolicyId). Treatments, items and the engine are related records — they are resolved through the policy and verified, never written to Product2. Names are resolved to existing Salesforce records; nothing is created."
              right={
                <RecordOutlineButton isDark={isDark} label={resolving ? "Checking in Salesforce…" : "Check in Salesforce"} icon="search" disabled={resolving || !relationsRequested} onClick={() => void checkRelations()} />
              }>
              {([...RELATION_KEYS.filter(k => k.startsWith("tax")), "taxCode" as const, ...RELATION_KEYS.filter(k => k.startsWith("billing"))]).map(k => (
                <RecordField key={k} isDark={isDark} label={k === "taxCode" ? "Tax Code (verified)" : `${RELATION_META[k].label}${RELATION_META[k].direct ? "" : " (related)"}`}>
                  <RecordInput isDark={isDark} value={product[k]}
                    onChange={v => setProduct(p => ({ ...p, [k]: v, relationIds: k === "taxCode" ? p.relationIds : Object.fromEntries(Object.entries(p.relationIds).filter(([rk]) => rk !== k)) }))}
                    placeholder={k === "taxCode" ? "e.g. OC_GST_18" : `existing ${k === "taxEngine" ? "engine" : "record"} name`} />
                </RecordField>
              ))}
              {resolution && <div className="sm:col-span-2"><RelationResolutionView isDark={isDark} resolution={resolution} onPick={pickRelation} /></div>}
              {Object.keys(product.relationIds).length > 0 && (
                <p className="sm:col-span-2 text-[10.5px]" style={{ color: dim }}>Selected: {Object.entries(product.relationIds).map(([k, id]) => `${RELATION_META[k as RelationKey].label} ${id}`).join(" · ")} — click Check in Salesforce to re-verify.</p>
              )}
            </RecordSection>

          </>
        )}

        {jsonPreview}
      </RecordFormBody>

      {duplicateModal}
    </RecordFormShell>
  );
}
