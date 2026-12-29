"use client";

import { useState, type ReactNode } from "react";
import { Ic, tokens } from "./shared";
import { RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordPrimaryButton, JsonPreviewSection, recordInputStyle } from "@/components/forms/RecordForm";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";
import ProcedureForm from "./ProcedureForm";
import AttributeBasedPricingCreate from "./AttributeBasedPricingCreate";
import BundleBasedPricingCreate from "./BundleBasedPricingCreate";
import VolumeBasedPricingCreate from "./VolumeBasedPricingCreate";
import TierBasedPricingCreate from "./TierBasedPricingCreate";
import type { ProductLookupMatch } from "./ProductLookup";
import { salesforceRecordUrl } from "@/lib/salesforce/client/recordLink";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import {
  emptyProcedureForm,
  PRICING_TYPE_LABELS,
  IMPLEMENTED_PRICING_TYPES,
  type ProcedureFormData,
  type PricingType,
  type SalesforceCreationResult,
} from "@/lib/pricing-rules/types";

const PRICING_TYPE_ICONS: Record<PricingType, string> = {
  "tier-based": "layers",
  "volume-based": "package",
  "attribute-based": "sliders",
  "bundle-based": "cube",
};

async function postJson<T>(url: string, body: unknown, timeoutMs = 60_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json?.error ?? `Request failed (HTTP ${res.status})`) as Error & { status?: number; payload?: unknown };
      err.status = res.status;
      err.payload = json;
      throw err;
    }
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * §Reset — the Attribute-Based Pricing implementation (Pricing Autopilot, AI prompt parsing, product
 * attribute discovery, native PriceAdjustmentSchedule/Rule/Condition/Adjustment creation, Expression Set
 * XML generation, Metadata API deploy, live deployment progress, Attribute JSON Preview, runtime
 * verification) has been completely removed to make way for a new implementation. This is now a
 * generic shell shared by all four pricing types — `create-procedure` currently returns
 * `notImplemented: true` for every `pricingType`, so nothing here is pricing-type-specific anymore.
 */
export default function CreatePricingRuleFlow({
  isDark,
  onDone,
  lockedPricingType,
  onBack,
}: {
  isDark: boolean;
  onDone?: () => void;
  /** When set, the type-selector step is skipped entirely and the form starts pre-locked to this type — used by the dedicated /pricing-rules/create/[type] routes. */
  lockedPricingType?: PricingType;
  /** Where the form step's "Back" button goes when `lockedPricingType` is set (there's no select-type step to fall back to). */
  onBack?: () => void;
}) {
  const t = tokens(isDark);
  const notifySalesforceSuccess = useSalesforceSuccess();

  const [step, setStep] = useState<"select-type" | "form" | "preview" | "success">(lockedPricingType ? "form" : "select-type");
  const [form, setForm] = useState<ProcedureFormData>(() =>
    lockedPricingType ? { ...emptyProcedureForm(), pricingType: lockedPricingType } : emptyProcedureForm(),
  );
  const [errors, setErrors] = useState<Partial<Record<keyof ProcedureFormData, string>>>({});

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createResult, setCreateResult] = useState<SalesforceCreationResult | null>(null);

  function updateForm(field: keyof ProcedureFormData, value: string) {
    setForm(prev => ({ ...prev, [field]: value }));
  }

  function selectPricingType(pricingType: PricingType) {
    setForm(prev => ({ ...emptyProcedureForm(), procedureName: prev.procedureName, productName: prev.productName, pricingType }));
    setErrors({});
    setStep("form");
  }

  function handleProductSelect(match: ProductLookupMatch) {
    setForm(prev => ({ ...prev, productName: match.name, productId: match.id, productCode: match.productCode ?? "" }));
  }

  function validate(): boolean {
    const next: Partial<Record<keyof ProcedureFormData, string>> = {};
    if (!form.procedureName.trim()) next.procedureName = "Procedure name is required";
    if (!form.productName.trim()) next.productName = "Product name is required";
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  /** "Preview Record" — validate the form, then show what will be created before anything is sent. */
  function openPreview() {
    if (!validate()) return;
    setCreateError(null);
    setStep("preview");
  }

  async function handleCreate() {
    if (!validate()) return;

    setCreating(true);
    setCreateError(null);
    try {
      const payload = {
        procedureName: form.procedureName,
        apiName: form.apiName,
        description: form.description,
        productName: form.productName,
        pricingType: form.pricingType,
        productId: form.productId,
        productCode: form.productCode,
      };
      const result = await postJson<SalesforceCreationResult>("/api/pricing-rules/create-procedure", { payload });
      if (result.success) {
        setCreateResult(result);
        setStep("success");

        const instanceUrl = loadSession()?.instanceUrl;
        if (instanceUrl && result.procedureId) {
          const record = toCreatedSalesforceRecord(instanceUrl, "ExpressionSet", result.procedureId, result.apiName ?? result.procedureId);
          notifySalesforceSuccess({
            title: "Pricing Procedure Created Successfully",
            message: `${record.recordName} has been successfully created in Salesforce.`,
            records: [record],
          });
        }
      } else {
        setCreateError(result.error || "Failed to create pricing procedure.");
      }
    } catch (err) {
      const e = err as Error & { payload?: SalesforceCreationResult };
      setCreateError(e.payload?.error || e.message || "Failed to create pricing procedure.");
    } finally {
      setCreating(false);
    }
  }

  function handleReset() {
    setForm(lockedPricingType ? { ...emptyProcedureForm(), pricingType: lockedPricingType } : emptyProcedureForm());
    setErrors({});
    setCreateResult(null);
    setCreateError(null);
    setStep(lockedPricingType ? "form" : "select-type");
  }

  /* ── Render ── */
  // Request preview for the JSON Preview card — the exact body handleCreate() sends (built from the same form state).
  const requestPreview = {
    request: "POST /api/pricing-rules/create-procedure",
    body: {
      payload: {
        procedureName: form.procedureName,
        apiName: form.apiName,
        description: form.description,
        productName: form.productName,
        pricingType: form.pricingType,
        productId: form.productId,
        productCode: form.productCode,
      },
    },
  };
  const typeLabel = PRICING_TYPE_LABELS[form.pricingType as PricingType];
  const typeIcon = PRICING_TYPE_ICONS[form.pricingType as PricingType] ?? "sliders";
  const steps = lockedPricingType ? FLOW_STEPS.filter(s => s.id !== "select-type") : FLOW_STEPS;
  const goBack = () => (lockedPricingType ? onBack?.() : setStep("select-type"));

  if (step === "select-type") {
    return (
      <RecordFormShell
        header={
          <RecordFormHeader isDark={isDark} icon="sliders" title="Create Pricing Rule" subtitle="Choose a pricing type to get started"
            onCancel={onDone} steps={steps} activeStep="select-type" />
        }
        footer={onDone ? <RecordFormFooter isDark={isDark} onCancel={onDone} note="Pick a pricing type to continue" /> : undefined}
      >
        <RecordFormBody>
          <RecordSection isDark={isDark} icon="layers" label="Pricing Type" description="Each type opens its own guided form — describe it with an AI prompt or fill the fields manually.">
            {(Object.keys(PRICING_TYPE_LABELS) as PricingType[]).map(pt => {
              const implemented = IMPLEMENTED_PRICING_TYPES.includes(pt);
              const isAttributeBased = pt === "attribute-based";
              const isBundleBased = pt === "bundle-based";
              const isVolumeBased = pt === "volume-based";
              const isTierBased = pt === "tier-based";
              const isAiGuided = isAttributeBased || isBundleBased || isVolumeBased || isTierBased;
              return (
                <button
                  key={pt}
                  type="button"
                  onClick={() => selectPricingType(pt)}
                  style={{
                    ...recordInputStyle(isDark),
                    textAlign: "left", padding: 14, borderRadius: 10, cursor: "pointer", height: "100%",
                    display: "flex", flexDirection: "column", gap: 8, position: "relative",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, color: t.accent, paddingRight: 84 }}>
                    <Ic n={PRICING_TYPE_ICONS[pt]} s={16} />
                    <span style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>{PRICING_TYPE_LABELS[pt]}</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: t.dim, lineHeight: 1.5 }}>
                    {isAttributeBased
                      ? "Describe your pricing in plain English — Salesforce automation is coming in the next phase."
                      : isBundleBased
                        ? "Describe your bundle and component pricing in plain English — deploys a real Salesforce Expression Set."
                        : isVolumeBased
                          ? "Describe your quantity discount bands in plain English — deploys a real Salesforce Expression Set."
                          : isTierBased
                            ? "Describe your slab/tier quantity bands in plain English — deploys a real Salesforce Expression Set."
                            : implemented
                              ? "Deploys a real Salesforce Expression Set."
                              : "Coming soon — form only, not yet deployable."}
                  </span>
                  {isAiGuided ? (
                    <span style={{ position: "absolute", top: 12, right: 12, fontSize: 10, fontWeight: 700, color: t.accent, background: isDark ? "rgba(0,212,255,0.12)" : "rgba(0,212,255,0.1)", border: `1px solid ${t.accent}50`, borderRadius: 999, padding: "2px 8px" }}>
                      AI-Guided
                    </span>
                  ) : !implemented && (
                    <span style={{ position: "absolute", top: 12, right: 12, fontSize: 10, fontWeight: 700, color: t.warn, background: isDark ? "rgba(245,158,11,0.12)" : "rgba(245,158,11,0.1)", border: `1px solid ${t.warn}50`, borderRadius: 999, padding: "2px 8px" }}>
                      Coming Soon
                    </span>
                  )}
                </button>
              );
            })}
          </RecordSection>
        </RecordFormBody>
      </RecordFormShell>
    );
  }

  if (step === "success" && createResult) {
    const sfUrl = createResult.procedureId ? salesforceRecordUrl(createResult.procedureId) : null;
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Pricing Procedure"
        recordId={createResult.procedureId ?? null}
        recordName={createResult.apiName ?? form.procedureName}
        message={`${typeLabel} pricing procedure for ${form.productName || "the selected product"} was created in Salesforce.`}
        salesforceUrl={sfUrl}
        onCreateAnother={handleReset}
        onReturn={onDone}
        returnLabel="Back to Pricing Rules"
      />
    );
  }

  if (step === "preview") {
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Pricing Procedure"
        recordName={form.procedureName}
        icon={typeIcon}
        fields={reviewFields([
          ["Procedure Name", form.procedureName],
          ["API Name", form.apiName],
          ["Pricing Type", typeLabel],
          ["Product", form.productName],
          ["Product Code", form.productCode],
          ["Description", form.description],
        ])}
        checksTitle="THIS IS THE PREVIEW OF YOUR PRICING PROCEDURE"
        checks={[
          { ok: true, icon: "info", text: "Do you want to create it in Salesforce? Nothing has been created yet — click Create Record to continue." },
          { ok: !!form.productId, text: form.productId ? "Product selected from Salesforce." : "Product was typed in, not picked from the Salesforce product search." },
        ]}
        saving={creating}
        error={createError}
        onBack={() => setStep("form")}
        onCancel={goBack}
        onCreate={handleCreate}
      >
        <JsonPreviewSection isDark={isDark} data={requestPreview} />
      </RecordPreviewScreen>
    );
  }

  // §AI-guided pricing types — each owns its own AI-prompt-driven creation surface (prompt → review →
  // create, with its own inline actions). The frame (header, centred body, footer with Back) is shared here.
  const AiGuided =
    form.pricingType === "attribute-based" ? AttributeBasedPricingCreate
      : form.pricingType === "bundle-based" ? BundleBasedPricingCreate
        : form.pricingType === "volume-based" ? VolumeBasedPricingCreate
          : form.pricingType === "tier-based" ? TierBasedPricingCreate
            : null;

  if (AiGuided) {
    const meta = AI_GUIDED_META[form.pricingType as PricingType];
    // The AI-guided form renders inside this frame; its Preview Record / Record Created screens replace the whole frame.
    const frame = (body: ReactNode) => (
      <RecordFormShell
        header={<RecordFormHeader isDark={isDark} icon={typeIcon} title={meta?.title ?? `Create ${typeLabel} Pricing Procedure`} subtitle={meta?.subtitle} onCancel={goBack} cancelLabel="Back" steps={steps} activeStep="form" />}
        footer={<RecordFormFooter isDark={isDark} onCancel={goBack} cancelLabel="Back" note="Analyze and preview actions are inside the form" />}
      >
        <RecordFormBody>{body}</RecordFormBody>
      </RecordFormShell>
    );
    return <AiGuided isDark={isDark} frame={frame} onDone={onDone ?? onBack} />;
  }

  const requiredFilled = [form.procedureName, form.productName].filter(v => v.trim()).length;
  return (
    <RecordFormShell
      header={
        <RecordFormHeader isDark={isDark} icon={typeIcon} title={`Create ${typeLabel} Pricing`} subtitle="2 sections · 2 required fields"
          onCancel={goBack} cancelLabel="Back" progress={{ filled: requiredFilled, total: 2 }} steps={steps} activeStep="form" />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={goBack} cancelLabel="Back"
          note={createError ? <span style={{ color: t.error }}>{createError}</span> : undefined}>
          <RecordPrimaryButton isDark={isDark} label="Preview Record" icon="arrow-right" onClick={openPreview} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        <ProcedureForm isDark={isDark} form={form} errors={errors} onChange={updateForm} onSelectProduct={handleProductSelect} />
        <JsonPreviewSection isDark={isDark} data={requestPreview} />
      </RecordFormBody>
    </RecordFormShell>
  );
}

const FLOW_STEPS = [
  { id: "select-type", label: "Pricing Type" },
  { id: "form", label: "Details" },
  { id: "preview", label: "Preview" },
  { id: "success", label: "Done" },
];

const AI_GUIDED_META: Partial<Record<PricingType, { title: string; subtitle: string }>> = {
  "attribute-based": { title: "Create Attribute-Based Pricing Procedure", subtitle: "Describe the product and attribute-based prices in plain English, or fill the fields manually." },
  "bundle-based": { title: "Create Bundle-Based Pricing Procedure", subtitle: "Describe the bundle and component prices in plain English, or edit the rows directly." },
  "volume-based": { title: "Create Volume-Based Pricing Procedure", subtitle: "Describe the product and quantity discount bands in plain English, or edit the tier rows directly." },
  "tier-based": { title: "Create Tier-Based (Slab) Pricing Procedure", subtitle: "Describe the product and slab bands in plain English, or edit the tier rows directly." },
};
