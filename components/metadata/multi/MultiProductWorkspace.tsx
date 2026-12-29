"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Ic, rcCssVars, autoCode, SELLING_MODELS, FAMILIES, CATEGORY_MAP, UNIT_OF_MEASURES } from "@/components/metadata/shared/productFields";
import {
  RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordField, RecordInput, RecordSelect, RecordTextarea,
  RecordToggle, RecordAiPrompt, RecordNotice, RecordPrimaryButton, RecordOutlineButton, RecordGhostButton, JsonPreviewSection, recordFormColors,
} from "@/components/forms/RecordForm";
import FieldMappingTable from "@/components/metadata/shared/FieldMappingTable";
import type { ProductPayload, ProductDeployResult } from "@/lib/products/types";
import type { ProductIntentMap } from "@/lib/products/ai/productIntent";
import { buildProductMappingRows } from "@/lib/products/ai/productMappingRows";
import type { GenerateMultiProductResponse } from "@/app/api/sf/products/generate-payload-multi/route";
import type { CanonicalField } from "@/lib/products/import/columnMapping";
import type { ImportRowResult } from "@/lib/products/import/validateRows";
import type { ProductImportValidateResponse } from "@/app/api/sf/products/import/validate/route";
import ImportCreateStep, { type CreateQueueItem, type ExcludedQueueItem } from "@/components/import/ImportCreateStep";
import { promptGuideConfig } from "@/lib/ai/promptGuideConfig";
import { Disclosure, DISCLOSURE_LABELS } from "@/components/ui/Disclosure";
import { RecordPreviewScreen } from "@/components/forms/RecordReview";
import { formatProductPrice } from "@/lib/products/price";

type Step = "prompt" | "review" | "preview" | "create";

/**
 * Editable draft shape — the Salesforce-facing fields are exactly
 * ProductPayload's own fields (see toPayload() below); `status` is a
 * UI-only field mirroring RCProductWorkspace's own ProductState (never
 * sent to /api/sf/products/save, same as the single-product form).
 * "The multiple-product object is simply { products: ProductPayload[] }."
 */
interface MultiProductDraft {
  productName: string;
  productCode: string;
  status: "Draft" | "Active" | "Archived";
  description: string;
  family: string;
  category: string;
  catalog: string;
  sellingModel: string;
  productType: "simple" | "bundle";
  /** Verbatim "product type" text from the prompt (e.g. "Physical") — separate from the simple/bundle toggle, which only controls actual bundle behavior. */
  productTypeRaw: string;
  isActive: boolean;
  unitOfMeasure: string;
  /** Product2.BasedOnId — name/code of an existing Active Product Classification. */
  classification: string;
  productOwner: string;
  priceBook: string;
  basePrice: string;
  currencyIsoCode: string;
  /** null = the prompt said nothing about tax for this product. Never sent to /api/sf/products/save (no such Salesforce field exists) — carried through review only. */
  taxIncluded: boolean | null;
}

const EMPTY_DRAFT: MultiProductDraft = {
  productName: "", productCode: "", status: "Draft", description: "",
  family: "", category: "", catalog: "", sellingModel: "One Time",
  productType: "simple", productTypeRaw: "", isActive: true, unitOfMeasure: "Each", classification: "",
  productOwner: "", priceBook: "Standard Price Book", basePrice: "", currencyIsoCode: "",
  taxIncluded: null,
};

function fromAiProduct(p: ProductPayload, intent: ProductIntentMap | undefined): MultiProductDraft {
  return {
    ...EMPTY_DRAFT,
    productName: p.productName,
    productCode: p.productCode || autoCode(p.productName),
    description: p.description ?? "",
    family: p.family ?? "",
    category: p.category ?? "",
    catalog: p.catalog ?? "",
    // Unspecified in the prompt stays blank — never force "One Time" just to fill the field.
    sellingModel: p.sellingModel ?? "",
    productType: p.productType?.toLowerCase() === "bundle" ? "bundle" : "simple",
    productTypeRaw: intent?.productType.value ?? "",
    isActive: p.isActive !== false,
    status: p.isActive !== false ? "Active" : "Draft",
    productOwner: p.productOwner ?? "",
    // Each product keeps its OWN extracted price; a priced product with no named
    // Price Book goes to the Standard Price Book (what /save resolves it to anyway).
    basePrice: p.basePrice ?? "",
    priceBook: p.priceBook || "Standard Price Book",
    currencyIsoCode: p.currencyIsoCode ?? "",
    unitOfMeasure: p.unitOfMeasure || "Each",
    classification: p.classification ?? "",
    taxIncluded: intent?.taxIncluded.value ?? null,
  };
}

/** The exact payload /api/sf/products/save accepts — identical conversion RCProductWorkspace's own handleDeploy performs. */
function toPayload(d: MultiProductDraft): ProductPayload {
  return {
    productName: d.productName,
    productCode: d.productCode,
    family: d.family,
    category: d.category || undefined,
    catalog: d.catalog || undefined,
    description: d.description || undefined,
    isActive: d.isActive,
    sellingModel: d.sellingModel || undefined,
    productOwner: d.productOwner || undefined,
    priceBook: d.priceBook || undefined,
    basePrice: d.basePrice || undefined,
    productType: d.productType === "bundle" ? "bundle" : undefined,
    currencyIsoCode: d.currencyIsoCode || undefined,
    unitOfMeasure: d.unitOfMeasure || undefined,
    classification: d.classification || undefined,
  };
}

/**
 * Field-independent AI extraction (see generate-payload-multi's system
 * prompt) legitimately produces Family/Category/Catalog/Selling Model
 * values outside RCProductWorkspace's fixed dropdown lists when the
 * prompt names one explicitly (e.g. "product family Computers"). Rather
 * than silently dropping or hiding that value, every dropdown here always
 * includes the draft's current value even if it isn't one of the
 * canonical options.
 */
function optionsWithCurrent(list: string[], current: string): string[] {
  return current && !list.includes(current) ? [current, ...list] : list;
}

const CANONICAL_MAPPING: Record<CanonicalField, string | null> = {
  name: "name", productCode: "productCode", description: "description", family: "family",
  type: "type", category: "category", catalog: "catalog", sellingModel: "sellingModel",
  price: "price", currency: "currency", isActive: "isActive",
};

function draftToCanonicalRow(d: MultiProductDraft): Record<string, string> {
  return {
    name: d.productName, productCode: d.productCode, description: d.description, family: d.family,
    type: d.productType === "bundle" ? "bundle" : "", category: d.category, catalog: d.catalog,
    sellingModel: d.sellingModel, price: d.basePrice, currency: d.currencyIsoCode,
    isActive: d.isActive ? "true" : "false",
  };
}

function localIssues(d: MultiProductDraft): string[] {
  const issues: string[] = [];
  if (!d.productName.trim()) issues.push("Product Name is required.");
  if (!d.family.trim()) issues.push("Product Family is required.");
  return issues;
}

type ReviewStatus = "ok" | "warning" | "error" | "duplicate" | "unchecked";

function reviewStatus(index: number, draft: MultiProductDraft, rows: ImportRowResult[]): ReviewStatus {
  if (localIssues(draft).length > 0) return "error";
  const r = rows.find(row => row.index === index);
  if (!r) return "unchecked";
  // Duplicate Prevention (§1, §16 acceptance criteria): a product that
  // already exists in Salesforce is never treated as "Ready" — it's
  // excluded from the create queue below, same as a hard validation error.
  if (r.status === "skipped") return "duplicate";
  if (r.status === "error") return "error";
  if (r.status === "warning") return "warning";
  return "ok";
}

const STATUS_META: Record<ReviewStatus, { label: string; color: string; icon: string }> = {
  ok:        { label: "Ready",             color: "#22C55E", icon: "check-circle" },
  warning:   { label: "Warning",           color: "#F59E0B", icon: "alert" },
  error:     { label: "Needs attention",   color: "#FF4066", icon: "x-circle" },
  duplicate: { label: "Duplicate",         color: "#FF4066", icon: "alert" },
  unchecked: { label: "Not yet checked",   color: "#5A78A0", icon: "info" },
};

async function createOneProduct(payload: ProductPayload): Promise<{ id?: string; error?: string; note?: string }> {
  try {
    const res = await fetch("/api/sf/products/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json() as ProductDeployResult;
    if (!res.ok || !data.success) return { error: data.error ?? "Salesforce rejected this product." };
    // The Product2 exists at this point, so it's reported as created — but a price that
    // didn't persist (or any other failed/skipped step) is surfaced on the row instead of
    // being swallowed, which is how a missing price used to look like a clean success.
    const problems = [
      ...data.errors.map(e => e.step === "pricebookEntry" ? `Price NOT saved: ${e.error}` : `${e.step}: ${e.error}`),
      ...data.skipped.map(s => `Skipped ${s.step}: ${s.reason}`),
      ...(data.warnings ?? []),
    ];
    return { id: data.salesforceId, ...(problems.length ? { note: problems.join(" · ") } : {}) };
  } catch {
    return { error: "Network error — could not reach Salesforce." };
  }
}

const EXAMPLE_PROMPT = "Create three products: Laptop Pro 15 with product family Computers, catalog Hardware Catalog, category Laptops, selling model One Time, and base price 1200; Wireless Mouse with product family Accessories, catalog Hardware Catalog, category Computer Accessories, selling model One Time, and base price 40; Office Monitor 27 with product family Displays, catalog Hardware Catalog, category Monitors, selling model One Time, and base price 300.";

/**
 * Multiple Product Creation workspace — Prompt → Generate → Product 1-of-N
 * review wizard → All Products Ready → Deploy. This is NOT a second
 * product-creation experience: every field is the exact same
 * ProductPayload shape and the exact same field components
 * (Ic/FieldWrap/FInput/FSelect/FTextarea, RC blue styling) that
 * RCProductWorkspace.tsx — the Single Product workspace — uses, imported
 * from the shared components/metadata/shared/productFields module rather
 * than re-implemented. Validation reuses the existing
 * /api/sf/products/import/validate endpoint (same catalog/category/
 * selling-model resolution the CSV bulk importer already relies on) for
 * read-only status feedback; the actual create payload always comes from
 * the live-edited draft so edits made while stepping through the review
 * wizard are never silently discarded. Creation reuses the existing
 * /api/sf/products/save endpoint, one product at a time via the shared
 * ImportCreateStep, with stopOnFailure enabled so a failure does not
 * silently continue past later products.
 */
export default function MultiProductWorkspace({ isDark, onCancel }: { isDark: boolean; onCancel?: () => void }) {
  const cssVars = rcCssVars(isDark);

  const [step, setStep] = useState<Step>("prompt");
  const [prompt, setPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<MultiProductDraft[]>([]);
  const [intents, setIntents] = useState<ProductIntentMap[]>([]);
  const [page, setPage] = useState(0); // 0..drafts.length-1 = product pages; drafts.length = "All Products Ready" summary
  const [needsValidate, setNeedsValidate] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validateError, setValidateError] = useState<string | null>(null);
  const [validateResult, setValidateResult] = useState<ProductImportValidateResponse | null>(null);

  const rows: ImportRowResult[] = validateResult?.rows ?? [];

  const runValidate = async (rowsToCheck: MultiProductDraft[]) => {
    setValidating(true);
    setValidateError(null);
    try {
      const res = await fetch("/api/sf/products/import/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: rowsToCheck.map(draftToCanonicalRow), mapping: CANONICAL_MAPPING }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setValidateError(data.error ?? "Could not check these products against Salesforce.");
        return;
      }
      setValidateResult(data as ProductImportValidateResponse);
      setNeedsValidate(false);
    } catch {
      setValidateError("Network error — could not reach the server to check these products.");
    } finally {
      setValidating(false);
    }
  };

  const handleGenerate = async () => {
    if (!prompt.trim() || generating) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await fetch("/api/sf/products/generate-payload-multi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setGenerateError(data.error ?? "Could not generate products from this prompt.");
        return;
      }
      const { products, intents: nextIntents } = data as GenerateMultiProductResponse;
      const nextDrafts = products.map((p, i) => fromAiProduct(p, nextIntents[i]));
      setDrafts(nextDrafts);
      setIntents(nextIntents);
      setValidateResult(null);
      setPage(0);
      setStep("review");
      await runValidate(nextDrafts);
    } catch {
      setGenerateError("Network error — could not reach the server to generate these products.");
    } finally {
      setGenerating(false);
    }
  };

  const updateDraft = (index: number, patch: Partial<MultiProductDraft>) => {
    setDrafts(prev => prev.map((d, i) => {
      if (i !== index) return d;
      const next = { ...d, ...patch };
      // Mirrors RCProductWorkspace's own setField: changing Family resets Category (Catalog is left as-is here since the AI/user may have already set a specific catalog for this product).
      if (patch.family !== undefined && patch.family !== d.family) next.category = "";
      return next;
    }));
    setNeedsValidate(true);
  };

  const handleReset = () => {
    setPrompt(""); setDrafts([]); setIntents([]); setValidateResult(null); setValidateError(null); setGenerateError(null);
    setNeedsValidate(false); setPage(0); setStep("prompt");
  };

  const createItems: CreateQueueItem[] = [];
  const excludedItems: ExcludedQueueItem[] = [];
  drafts.forEach((d, i) => {
    const name = d.productName || `Product ${i + 1}`;
    const status = reviewStatus(i, d, rows);
    if (status === "error" || status === "duplicate") {
      const reason = status === "duplicate"
        ? (rows.find(r => r.index === i)?.issues.find(iss => iss.field === "duplicate")?.message ?? "Already exists in Salesforce.")
        : (localIssues(d)[0] ?? rows.find(r => r.index === i)?.issues.find(iss => iss.level === "error")?.message ?? "Blocked by a validation error.");
      excludedItems.push({ index: i, name, reason });
    } else {
      createItems.push({ index: i, name, create: () => createOneProduct(toPayload(d)) });
    }
  });

  const jsonPreview = {
    request: "POST /api/sf/products/save (one request per product)",
    products: drafts.map((d, i) => {
      const payload = toPayload(d);
      const r = rows.find(row => row.index === i);
      if (!r) return payload;
      return {
        ...payload,
        resolvedSellingModelId: r.resolvedSellingModelId ?? undefined,
        catalogExistsInSalesforce: r.catalogResolved ?? undefined,
        categoryExistsInSalesforce: r.categoryResolved ?? undefined,
      };
    }),
  };

  const readyCount = createItems.length;
  const header = (
    <RecordFormHeader
      isDark={isDark} icon="layers" title="Create Multiple Products"
      subtitle={drafts.length > 0 ? `${drafts.length} product${drafts.length === 1 ? "" : "s"} in this batch` : "One prompt, several products — same fields, same Salesforce creation as Single Product."}
      steps={MULTI_STEPS} activeStep={step === "preview" ? "review" : step} onCancel={onCancel}
      progress={step === "review" && drafts.length > 0 ? { filled: readyCount, total: drafts.length } : null}
    />
  );

  /* ── Create step ── */
  if (step === "create") {
    return (
      <RecordFormShell header={header} style={cssVars}>
        <div className="flex-1 overflow-y-auto">
          <ImportCreateStep
            isDark={isDark}
            items={createItems}
            excluded={excludedItems}
            totalCount={drafts.length}
            warningsCount={validateResult?.summary.warnings ?? 0}
            nounSingular="Product"
            nounPlural="Products"
            objectApiName="Product2"
            stopOnFailure
            onBack={handleReset}
          />
        </div>
      </RecordFormShell>
    );
  }

  /* ── Preview Record step (Core CRM-style review of the whole batch before anything is created) ── */
  if (step === "preview") {
    const warnCount = validateResult?.summary.warnings ?? 0;
    return (
      <div className="flex flex-col h-full min-h-0" style={cssVars}>
        <RecordPreviewScreen
          isDark={isDark}
          objectLabel="Product"
          recordName={`${createItems.length} Product${createItems.length === 1 ? "" : "s"} to create`}
          icon="layers"
          color="#1E90FF"
          fields={createItems.map(it => {
            const d = drafts[it.index];
            const price = formatProductPrice(d.basePrice, d.currencyIsoCode);
            return { label: `Product ${it.index + 1}`, value: [d.productName, d.family, d.category, d.sellingModel, price].filter(Boolean).join(" · ") };
          })}
          checks={[
            { ok: true, text: `${createItems.length} of ${drafts.length} product${drafts.length === 1 ? "" : "s"} ready — each is created with its own POST /api/sf/products/save request.` },
            ...excludedItems.map(x => ({ ok: false, text: `Skipped: ${x.name} — ${x.reason}` })),
            ...(warnCount > 0 ? [{ ok: false, icon: "info", text: `${warnCount} warning${warnCount === 1 ? "" : "s"} from the Salesforce check — see each product's review page.` }] : []),
            ...(needsValidate ? [{ ok: false, text: "Products were edited after the last Salesforce check — go back and re-check to refresh the statuses." }] : []),
            { ok: true, icon: "info", text: "Creation stops at the first failure so later products are never attempted silently." },
          ]}
          saving={false}
          disabled={createItems.length === 0}
          onBack={() => setStep("review")}
          onCancel={onCancel}
          onCreate={() => setStep("create")}
          createLabel={`Create ${createItems.length} Record${createItems.length === 1 ? "" : "s"}`}
        >
          <RecordSection isDark={isDark} icon="check-circle" label="All Products Ready" columns={0}>
            <SummaryCard drafts={drafts} rows={rows} onEdit={i => { setPage(i); setStep("review"); }} />
          </RecordSection>
          <JsonPreviewSection isDark={isDark} data={jsonPreview} description="Each product is created with its own request; products marked Needs attention or Duplicate are skipped." />
        </RecordPreviewScreen>
      </div>
    );
  }

  /* ── Prompt step ── */
  if (step === "prompt") {
    return (
      <RecordFormShell header={header} style={cssVars}>
        <RecordFormBody>
          <RecordAiPrompt
            isDark={isDark} subject="products" rows={7}
            prompt={prompt} onPromptChange={setPrompt} onGenerate={handleGenerate} generating={generating}
            placeholder={EXAMPLE_PROMPT} guide={promptGuideConfig.productMulti} generateLabel="Generate Products"
            status={<span className="text-[10.5px]" style={{ color: recordFormColors(isDark).dim }}>Ctrl/⌘ + Enter · each product gets its own form to review before anything is created</span>}
          >
            <button
              onClick={() => setPrompt(EXAMPLE_PROMPT)}
              className="text-[10.5px] font-medium cursor-pointer self-start"
              style={{ color: isDark ? "rgba(30,144,255,0.8)" : "#0047AB", background: "transparent", border: "none" }}
            >
              Use example prompt (3 products)
            </button>
            {generateError && <RecordNotice isDark={isDark} tone="error">{generateError}</RecordNotice>}
          </RecordAiPrompt>

          <RecordNotice isDark={isDark}>
            Describe several products in one prompt — each one gets its own independent Family, Catalog, Category, Selling Model, and Price. Supports 2, 3, 5, 10, 20+ products. Nothing is created in Salesforce until you review every product, preview the batch and click Create.
          </RecordNotice>

          <JsonPreviewSection isDark={isDark} data={{ request: "POST /api/sf/products/generate-payload-multi", body: { prompt } }} />
        </RecordFormBody>
      </RecordFormShell>
    );
  }

  /* ── Review step: Product 1-of-N wizard + All Products Ready summary ── */
  const isSummary = page >= drafts.length;
  const current = !isSummary ? drafts[page] : null;
  const currentStatus = current ? reviewStatus(page, current, rows) : "unchecked";
  const c = recordFormColors(isDark);

  const footer = drafts.length > 0 ? (
    <RecordFormFooter
      isDark={isDark}
      left={<>
        <RecordGhostButton isDark={isDark} icon="arrow-left" label="Back to Prompt" onClick={() => setStep("prompt")} />
        <RecordGhostButton isDark={isDark} icon="x" label="Clear / Reset" onClick={handleReset} />
      </>}
    >
      {!isSummary && (
        <>
          <RecordOutlineButton isDark={isDark} icon="arrow-left" label="Back" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))} />
          <RecordPrimaryButton isDark={isDark} icon="arrow-right" label={page === drafts.length - 1 ? "Review All" : "Next"} onClick={() => setPage(p => p + 1)} />
        </>
      )}
      {isSummary && (
        <>
          <RecordOutlineButton isDark={isDark} icon="arrow-left" label="Back" onClick={() => setPage(drafts.length - 1)} />
          <RecordPrimaryButton isDark={isDark} icon="eye" disabled={createItems.length === 0} onClick={() => setStep("preview")}
            label="Preview Records" />
        </>
      )}
    </RecordFormFooter>
  ) : undefined;

  return (
    <RecordFormShell header={header} footer={footer} style={cssVars}>
      <RecordFormBody>
        {/* Products Detected + validation state */}
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-[10px] font-mono px-2 py-1 rounded" style={{ background: "rgba(30,144,255,0.1)", border: "1px solid rgba(30,144,255,0.25)", color: "#3AABFF" }}>
            Products Detected: {drafts.length}
          </span>
          {validating && (
            <span className="flex items-center gap-1.5 text-[11px]" style={{ color: c.dim }}>
              <motion.span animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }}><Ic n="refresh" s={12} /></motion.span>
              Checking against Salesforce…
            </span>
          )}
          {needsValidate && !validating && (
            <button onClick={() => runValidate(drafts)} className="text-[10.5px] font-medium cursor-pointer" style={{ color: "#F59E0B", background: "transparent", border: "none" }}>
              Products edited — click to re-check
            </button>
          )}
        </div>

        {validateError && <RecordNotice isDark={isDark} tone="error">{validateError}</RecordNotice>}

        {/* Stepper chips — direct navigation to any product, in addition to Back/Next */}
        {drafts.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {drafts.map((d, i) => {
              const s = reviewStatus(i, d, rows);
              const active = i === page;
              return (
                <button
                  key={i}
                  onClick={() => setPage(i)}
                  title={d.productName || `Product ${i + 1}`}
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-semibold cursor-pointer"
                  style={{
                    background: active ? (isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.10)") : "transparent",
                    border: active ? (isDark ? "1px solid rgba(0,212,255,0.22)" : "1px solid rgba(0,71,171,0.25)") : c.ghostBorder,
                    color: active ? (isDark ? "#00D4FF" : "#0047AB") : c.dim,
                  }}
                >
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: STATUS_META[s].color, display: "inline-block" }} />
                  {i + 1}
                </button>
              );
            })}
            <button
              onClick={() => setPage(drafts.length)}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-semibold cursor-pointer"
              style={{
                background: isSummary ? (isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.10)") : "transparent",
                border: isSummary ? (isDark ? "1px solid rgba(0,212,255,0.22)" : "1px solid rgba(0,71,171,0.25)") : c.ghostBorder,
                color: isSummary ? (isDark ? "#00D4FF" : "#0047AB") : c.dim,
              }}
            >
              <Ic n="check-square" s={11} />
              Summary
            </button>
          </div>
        )}

        {drafts.length === 0 && (
          <div className="text-center py-16" style={{ color: c.dim }}>
            <Ic n="package" s={28} />
            <p className="text-[13px] mt-3">No products generated yet.</p>
          </div>
        )}

        <AnimatePresence mode="wait">
          {current && (
            <motion.div key={page} className="flex flex-col gap-6" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }} transition={{ duration: 0.16 }}>
              <ProductReviewCard
                isDark={isDark}
                index={page}
                total={drafts.length}
                draft={current}
                intent={intents[page]}
                status={currentStatus}
                issues={rows.find(r => r.index === page)?.issues ?? []}
                onChange={patch => updateDraft(page, patch)}
              />
            </motion.div>
          )}

          {isSummary && drafts.length > 0 && (
            <motion.div key="summary" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }} transition={{ duration: 0.16 }}>
              <RecordSection isDark={isDark} icon="check-circle" label="All Products Ready" columns={0}>
                <SummaryCard drafts={drafts} rows={rows} onEdit={i => setPage(i)} />
              </RecordSection>
            </motion.div>
          )}
        </AnimatePresence>

        <JsonPreviewSection isDark={isDark} data={jsonPreview} description="Each product is created with its own request; products marked Needs attention or Duplicate are skipped." />
      </RecordFormBody>
    </RecordFormShell>
  );
}

const MULTI_STEPS = [
  { id: "prompt", label: "Prompt" },
  { id: "review", label: "Review" },
  { id: "create", label: "Create" },
];

function ProductReviewCard({ isDark, index, total, draft, intent, status, issues, onChange }: {
  isDark: boolean;
  index: number; total: number; draft: MultiProductDraft; intent: ProductIntentMap | undefined; status: ReviewStatus;
  issues: { level: "error" | "warning" | "info"; message: string }[];
  onChange: (patch: Partial<MultiProductDraft>) => void;
}) {
  const meta = STATUS_META[status];
  const categories = optionsWithCurrent(CATEGORY_MAP[draft.family] ?? [], draft.category);
  const codeIsManual = intent?.productCode.provenance === "explicit" || draft.productCode !== autoCode(draft.productName);
  const mappingRows = buildProductMappingRows(draft, intent ?? null, codeIsManual);
  const c = recordFormColors(isDark);

  return (
    <>
      <RecordSection
        isDark={isDark} icon="package" index={0} label={`Product ${index + 1} of ${total} — Product Details`}
        right={
          <span className="flex items-center gap-1.5 text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: `${meta.color}18`, border: `1px solid ${meta.color}40`, color: meta.color }}>
            <Ic n={meta.icon} s={11} />
            {meta.label}
          </span>
        }
        description={issues.length > 0 ? (
          <span className="flex flex-col gap-1.5">
            {issues.map((iss, i) => (
              <span key={i} className="flex items-start gap-2 text-[11px]" style={{ color: iss.level === "error" ? "#FF4066" : iss.level === "warning" ? "#F59E0B" : c.dim }}>
                <span className="mt-0.5 shrink-0"><Ic n={iss.level === "info" ? "info" : "alert"} s={11} /></span>
                {iss.message}
              </span>
            ))}
          </span>
        ) : undefined}
      >
        <RecordField isDark={isDark} label="Product Name" required apiName="Name" span={2}>
          <RecordInput isDark={isDark} value={draft.productName} onChange={v => onChange({ productName: v })} placeholder="Enter product name…" />
        </RecordField>
        <RecordField isDark={isDark} label="Product Code" apiName="ProductCode">
          <RecordInput isDark={isDark} value={draft.productCode} onChange={v => onChange({ productCode: v })} placeholder="AUTO_GENERATED" mono />
        </RecordField>
        <RecordField isDark={isDark} label="Product Family" required apiName="Family">
          <RecordSelect isDark={isDark} value={draft.family} onChange={v => onChange({ family: v })} placeholder="— None —" options={optionsWithCurrent(FAMILIES, draft.family)} />
        </RecordField>
        <RecordField isDark={isDark} label="Product Category">
          <RecordSelect isDark={isDark} value={draft.category} onChange={v => onChange({ category: v })} placeholder="— None —" options={categories} />
        </RecordField>
        <RecordField isDark={isDark} label="Product Catalog">
          <RecordInput isDark={isDark} value={draft.catalog} onChange={v => onChange({ catalog: v })} placeholder="e.g. Electronics Catalog" />
        </RecordField>
        <RecordField isDark={isDark} label="Description" apiName="Description" span={2}>
          <RecordTextarea isDark={isDark} value={draft.description} onChange={v => onChange({ description: v })} placeholder="Enter product description…" rows={2} />
        </RecordField>
      </RecordSection>

      <RecordSection isDark={isDark} icon="sliders" index={1} label="Revenue Cloud Configuration">
        <RecordField isDark={isDark} label="Selling Model">
          <RecordSelect isDark={isDark} value={draft.sellingModel} onChange={v => onChange({ sellingModel: v })} options={optionsWithCurrent(SELLING_MODELS, draft.sellingModel)} />
        </RecordField>
        <RecordField isDark={isDark} label="Unit of Measure" apiName="QuantityUnitOfMeasure">
          <RecordSelect isDark={isDark} value={draft.unitOfMeasure} onChange={v => onChange({ unitOfMeasure: v })} options={optionsWithCurrent(UNIT_OF_MEASURES, draft.unitOfMeasure)} />
        </RecordField>
        <RecordField isDark={isDark} label="Product Classification">
          <RecordInput isDark={isDark} value={draft.classification} onChange={v => onChange({ classification: v })} placeholder="e.g. Computer" />
        </RecordField>
        <RecordField isDark={isDark} label="Product Type (as stated)">
          <RecordInput isDark={isDark} value={draft.productTypeRaw} onChange={v => onChange({ productTypeRaw: v })} placeholder="e.g. Physical" />
        </RecordField>
        <RecordField isDark={isDark} label="Is Active" apiName="IsActive">
          <RecordToggle isDark={isDark} value={draft.isActive} options={[{ label: "Yes", value: true }, { label: "No", value: false }]} onChange={v => onChange({ isActive: v })} />
        </RecordField>
        <RecordField isDark={isDark} label="Tax Included">
          <RecordToggle<boolean | null> isDark={isDark} value={draft.taxIncluded} options={[{ label: "Yes", value: true }, { label: "No", value: false }, { label: "N/A", value: null }]} onChange={v => onChange({ taxIncluded: v })} />
        </RecordField>
      </RecordSection>

      <RecordSection isDark={isDark} icon="dollar-sign" index={2} label="Pricing">
        <RecordField isDark={isDark} label="Price Book">
          <RecordInput isDark={isDark} value={draft.priceBook} onChange={v => onChange({ priceBook: v })} placeholder="Standard Price Book" />
        </RecordField>
        <RecordField isDark={isDark} label="Base Price" apiName="UnitPrice">
          <RecordInput isDark={isDark} type="number" value={draft.basePrice} onChange={v => onChange({ basePrice: v })} placeholder="0.00" />
        </RecordField>
        <RecordField isDark={isDark} label="Currency" apiName="CurrencyIsoCode">
          <RecordInput isDark={isDark} value={draft.currencyIsoCode} onChange={v => onChange({ currencyIsoCode: v })} placeholder="USD" />
        </RecordField>
        <RecordField isDark={isDark} label="Product Owner">
          <RecordInput isDark={isDark} value={draft.productOwner} onChange={v => onChange({ productOwner: v })} placeholder="e.g. jane.doe@company.com" />
        </RecordField>
      </RecordSection>

      {/* Per-field AI extraction detail (Provided / Default / Not specified) — hidden until asked for. */}
      <Disclosure isDark={isDark} label={`${DISCLOSURE_LABELS.ai} — field mapping`} icon="cpu">
        <FieldMappingTable rows={mappingRows} />
      </Disclosure>
    </>
  );
}


function SummaryCard({ drafts, rows, onEdit }: {
  drafts: MultiProductDraft[]; rows: ImportRowResult[]; onEdit: (index: number) => void;
}) {
  const readyCount = drafts.filter((d, i) => {
    const s = reviewStatus(i, d, rows);
    return s !== "error" && s !== "duplicate";
  }).length;
  return (
    <div>
      <p className="text-[11.5px] mb-4" style={{ color: "var(--rc-text-muted)" }}>
        {readyCount} of {drafts.length} product{drafts.length === 1 ? "" : "s"} will be created in Salesforce when you click Create. Products marked &quot;Needs attention&quot; or &quot;Duplicate&quot; will be skipped — go back and fix or rename them, or deploy the rest now.
      </p>
      <div className="flex flex-col gap-2">
        {drafts.map((d, i) => {
          const status = reviewStatus(i, d, rows);
          const meta = STATUS_META[status];
          return (
            <button key={i} onClick={() => onEdit(i)}
              className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-left cursor-pointer"
              style={{ background: "var(--rc-field-bg)", border: "1px solid var(--rc-field-border)" }}>
              <span style={{ color: meta.color }}><Ic n={meta.icon} s={15} /></span>
              <span className="text-[12.5px] font-semibold flex-1 truncate" style={{ color: "var(--rc-text-primary)" }}>
                {i + 1}. {d.productName || <em>Unnamed product</em>}
              </span>
              <span className="text-[10px]" style={{ color: "var(--rc-text-muted)" }}>{d.family || "—"}{d.category ? ` · ${d.category}` : ""}</span>
              <span className="text-[10px] font-semibold" style={{ color: meta.color }}>{meta.label}</span>
              <Ic n="edit" s={12} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
