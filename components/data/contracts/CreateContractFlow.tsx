"use client";

import { useEffect, useRef, useState } from "react";
import {
  Section, Ic, tokens, inputStyle, Field,
  Spinner, ErrorPanel,
} from "@/components/data/quotes/shared";
import ReferenceLookup, { type ReferenceLookupHandle, type ReferenceLookupValue } from "@/components/data/shared/ReferenceLookup";
import ContactLookup from "@/components/data/contracts/ContactLookup";
import ContractPreviewPanel from "@/components/data/contracts/ContractPreviewPanel";
import { RecordAiPrompt, RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordNotice, RecordGhostButton, RecordOutlineButton, RecordPrimaryButton, JsonPreviewSection } from "@/components/forms/RecordForm";
import { promptGuideConfig } from "@/lib/ai/promptGuideConfig";
import { quoteApiGet, quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { replayServerSteps } from "@/lib/quotes/client/executionLog";
import { updateResponseSummary } from "@/lib/quotes/client/responseSummary";
import { salesforceRecordUrl } from "@/lib/salesforce/client/recordLink";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import type { BundleHierarchyStep } from "@/lib/quotes/types";
import type { ContractCreateResult, ContractFieldSchema, ContractFormData } from "@/lib/contracts/types";
import { WarningsDisclosure } from "@/components/ui/Disclosure";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";

type Step = "details" | "preview" | "success";

const CONTRACT_STEPS = [
  { id: "details", label: "Contract Details" },
  { id: "preview", label: "Preview" },
  { id: "success", label: "Done" },
];

const EMPTY_FORM: ContractFormData = {
  accountName: "", pricebookName: "", status: "", contractType: "", startDate: "",
  contractTerm: "", companySignedByName: "", companySignedDate: "",
  customerSignedById: "", customerSignedByName: "", customerSignedTitle: "", customerSignedDate: "", description: "",
  sourceQuoteId: "", sourceQuoteName: "",
};

const DRAFT_KEY = "omnicloud_contract_draft_v1";

interface DraftShape {
  savedAt: number;
  formData: ContractFormData;
  accountValue: ReferenceLookupValue | null;
  pricebookValue: ReferenceLookupValue | null;
  companySignedByValue: ReferenceLookupValue | null;
  quoteValue?: ReferenceLookupValue | null;
  aiPrompt: string;
}

function saveDraftToStorage(draft: Omit<DraftShape, "savedAt">) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
  } catch { /* localStorage unavailable — draft save is a convenience, not required */ }
}
function loadDraftFromStorage(): DraftShape | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as DraftShape) : null;
  } catch { return null; }
}
function clearDraftFromStorage() {
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* noop */ }
}

export default function CreateContractFlow({ isDark, onViewContract, onCancel }: {
  isDark: boolean;
  /** Jumps straight to this Contract's Documents tab — wired by ContractsModule so "Next Step" can open the newly created Contract to generate + send a document, instead of just resetting the create form. */
  onViewContract?: (contractId: string) => void;
  /** Cancel — leaves the create form (the Contracts module returns to Contract History). */
  onCancel?: () => void;
}) {
  const t = tokens(isDark);
  const notifySalesforceSuccess = useSalesforceSuccess();
  const [step, setStep] = useState<Step>("details");
  const [schema, setSchema] = useState<ContractFieldSchema | null>(null);
  const [formData, setFormData] = useState<ContractFormData>(EMPTY_FORM);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<ErrorPanelDataLike | null>(null);
  const [contractResult, setContractResult] = useState<ContractCreateResult | null>(null);
  const [restoreBanner, setRestoreBanner] = useState<DraftShape | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [highlightLogId, setHighlightLogId] = useState<string | null>(null);
  const [contractWarnings, setContractWarnings] = useState<string[]>([]);
  const [customerContact, setCustomerContact] = useState<{ id: string; name: string } | null>(null);

  const [accountValue, setAccountValue] = useState<ReferenceLookupValue | null>(null);
  const accountLookupRef = useRef<ReferenceLookupHandle>(null);
  const [pricebookValue, setPricebookValue] = useState<ReferenceLookupValue | null>(null);
  const pricebookLookupRef = useRef<ReferenceLookupHandle>(null);
  const [companySignedByValue, setCompanySignedByValue] = useState<ReferenceLookupValue | null>(null);
  const companySignedByLookupRef = useRef<ReferenceLookupHandle>(null);

  /** The quote this contract is for. Picking one fills an empty Account / Price Book from that quote. */
  const [quoteValue, setQuoteValue] = useState<ReferenceLookupValue | null>(null);
  function handleQuoteChange(next: ReferenceLookupValue | null) {
    setQuoteValue(next);
    setFormData(f => ({ ...f, sourceQuoteId: next?.id ?? "", sourceQuoteName: next?.name ?? "" }));
    const q = next as (ReferenceLookupValue & { accountId?: string | null; accountName?: string | null; pricebookId?: string | null; pricebookName?: string | null }) | null;
    if (q?.accountId && q.accountName && !accountValue) handleAccountChange({ id: q.accountId, name: q.accountName });
    if (q?.pricebookId && q.pricebookName && !pricebookValue) handlePricebookChange({ id: q.pricebookId, name: q.pricebookName });
  }

  function handleAccountChange(next: ReferenceLookupValue | null) {
    setAccountValue(next);
    setFormData(f => ({ ...f, accountName: next?.name ?? "" }));
    // ContactLookup itself clears the selected Customer Signed By Contact whenever accountId changes.
  }

  function handlePricebookChange(next: ReferenceLookupValue | null) {
    setPricebookValue(next);
    setFormData(f => ({ ...f, pricebookName: next?.name ?? "" }));
  }

  function handleCompanySignedByChange(next: ReferenceLookupValue | null) {
    setCompanySignedByValue(next);
    setFormData(f => ({ ...f, companySignedByName: next?.name ?? "" }));
  }

  useEffect(() => {
    quoteApiGet<{ schema: ContractFieldSchema }>("Resolve Contract schema", "/api/contracts/schema")
      .then(res => setSchema(res.schema))
      .catch(() => setSchema(null));
    const draft = loadDraftFromStorage();
    if (draft) setRestoreBanner(draft);
  }, []);

  function handleRestoreDraft() {
    if (!restoreBanner) return;
    setFormData(restoreBanner.formData);
    setAccountValue(restoreBanner.accountValue ?? null);
    setPricebookValue(restoreBanner.pricebookValue ?? null);
    setQuoteValue(restoreBanner.quoteValue ?? null);
    setCompanySignedByValue(restoreBanner.companySignedByValue ?? null);
    setAiPrompt(restoreBanner.aiPrompt);
    setDraftSavedAt(restoreBanner.savedAt);
    setRestoreBanner(null);
  }
  function handleDiscardDraft() {
    clearDraftFromStorage();
    setRestoreBanner(null);
  }
  function handleSaveDraft() {
    saveDraftToStorage({ formData, accountValue, pricebookValue, companySignedByValue, quoteValue, aiPrompt });
    setDraftSavedAt(Date.now());
  }
  /** "+ Create Another Contract" on the Record Created screen — back to an empty form. */
  function handleStartOver() {
    setStep("details"); setFormData(EMPTY_FORM); setAccountValue(null); setPricebookValue(null); setQuoteValue(null);
    setCompanySignedByValue(null); setCustomerContact(null); setAiPrompt(""); setContractResult(null); setCreateError(null); setContractWarnings([]);
  }

  async function handleAiGenerate() {
    if (!aiPrompt.trim()) return;
    setAiLoading(true);
    try {
      const res = await quoteApiPost<{ fields: ContractFormData & { endDate?: string } }>("AI parse contract", "/api/contracts/ai/parse-contract", { prompt: aiPrompt });
      setFormData(prev => {
        const next = { ...prev };
        for (const [key, value] of Object.entries(res.fields)) {
          // endDate is informational-only (§2.1: EndDate is a read-only formula field) — no form slot consumes it.
          // accountName/pricebookName/companySignedByName are resolved against Salesforce via their lookups below, never trusted as raw text.
          if (key === "endDate" || key === "customerSignedById" || key === "accountName" || key === "pricebookName" || key === "companySignedByName") continue;
          if (value) (next as Record<string, string>)[key] = value as string;
        }
        return next;
      });
      // §AI Prompt Matching: the AI only extracts names — never populate a
      // lookup field with unresolved text. Exactly one Salesforce match
      // auto-selects; multiple opens the lookup for the user to pick; zero
      // leaves it empty with a "no match" message.
      if (res.fields.accountName?.trim()) {
        await accountLookupRef.current?.searchAndResolve(res.fields.accountName);
      }
      if (res.fields.pricebookName?.trim()) {
        await pricebookLookupRef.current?.searchAndResolve(res.fields.pricebookName);
      }
      if (res.fields.companySignedByName?.trim()) {
        await companySignedByLookupRef.current?.searchAndResolve(res.fields.companySignedByName);
      }
    } catch {
      // AI parsing failure is non-fatal — the form remains manually editable.
    } finally {
      setAiLoading(false);
    }
  }

  async function handleCreateContract() {
    setCreating(true);
    setCreateError(null);
    setContractWarnings([]);
    try {
      const res = await quoteApiPost<ContractCreateResult & { success: true }>("Create Contract", "/api/contracts", { formData });
      replayServerSteps("Create Contract", res.steps);
      setContractWarnings(res.warnings ?? []);
      setContractResult(res);
      updateResponseSummary({ contract: { id: res.id, contractNumber: res.contractNumber, status: formData.status || null } });
      clearDraftFromStorage();
      setStep("success");

      const instanceUrl = loadSession()?.instanceUrl;
      if (instanceUrl) {
        const record = toCreatedSalesforceRecord(instanceUrl, "Contract", res.id, res.contractNumber ?? res.id);
        notifySalesforceSuccess({
          title: "Contract Created Successfully",
          message: `${record.recordName} has been successfully created in Salesforce.`,
          records: [record],
        });
      }
    } catch (err) {
      const data = toErrorPanelData(err, "Could not create this Contract");
      setCreateError(data);
      const rawSteps = (data.raw as { steps?: BundleHierarchyStep[] } | undefined)?.steps;
      if (rawSteps) replayServerSteps("Create Contract", rawSteps);
      setHighlightLogId(data.logEntryId ?? null);
    } finally {
      setCreating(false);
    }
  }

  const requestPreview = { formData, customerContact };

  const detailSections = 1 + (schema?.startDateField || schema?.endDateField || schema?.contractTermField ? 1 : 0)
    + (schema?.companySignedByField || schema?.companySignedDateField || schema?.customerSignedByField || schema?.customerSignedTitleField || schema?.customerSignedDateField ? 1 : 0)
    + (schema?.descriptionField ? 1 : 0);

  const header = (
    <RecordFormHeader
      isDark={isDark}
      icon="file-text"
      color="#1E90FF"
      title="Create Contract"
      subtitle={step === "details" ? `${detailSections} sections · 1 required field` : step === "preview" ? "Preview — review before saving to Salesforce" : "Contract created"}
      onCancel={onCancel}
      progress={step === "details" ? { filled: accountValue ? 1 : 0, total: 1 } : null}
      steps={CONTRACT_STEPS}
      activeStep={step}
    />
  );

  const footer = (
    <RecordFormFooter
      isDark={isDark}
      onCancel={step !== "success" ? onCancel : undefined}
      left={step === "preview" ? <RecordGhostButton isDark={isDark} label="Back to Edit" icon="arrow-left" onClick={() => setStep("details")} /> : undefined}
      note={draftSavedAt && step !== "success" ? `Draft saved ${new Date(draftSavedAt).toLocaleTimeString()}` : undefined}
    >
      {step !== "success" && <RecordOutlineButton isDark={isDark} label="Save Draft" icon="save" onClick={handleSaveDraft} />}
      {step === "details" && (
        <RecordPrimaryButton isDark={isDark} label="Preview Record" icon="eye" disabled={!accountValue} onClick={() => setStep("preview")} />
      )}
    </RecordFormFooter>
  );

  if (step === "preview") {
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Contract"
        recordName={`Contract for ${formData.accountName || "—"}`}
        icon="file-text"
        color="#1E90FF"
        fields={reviewFields([
          ["Quote", formData.sourceQuoteName],
          ["Account", formData.accountName],
          ["Price Book", formData.pricebookName],
          ["Status", formData.status || schema?.statusField?.defaultValue || ""],
          ["Contract Type", formData.contractType],
          ["Start Date", formData.startDate],
          ["Contract Term (months)", formData.contractTerm],
          ["Company Signed By", formData.companySignedByName],
          ["Company Signed Date", formData.companySignedDate],
          ["Customer Signed By", formData.customerSignedByName],
          ["Customer Signed Title", formData.customerSignedTitle],
          ["Customer Signed Date", formData.customerSignedDate],
          ["Description", formData.description],
        ])}
        saving={creating}
        error={createError ? createError.message || createError.title : undefined}
        onBack={() => setStep("details")}
        onCreate={handleCreateContract}
        onCancel={onCancel}
        disabled={!accountValue}
        createLabel="Create Contract"
        note={draftSavedAt ? `Draft saved ${new Date(draftSavedAt).toLocaleTimeString()}` : undefined}
      >
        {createError && <ErrorPanel isDark={isDark} error={createError} onViewLogs={() => setHighlightLogId(createError.logEntryId ?? null)} />}
        <JsonPreviewSection
          isDark={isDark}
          data={{ request: "POST /api/contracts", body: { formData }, lookups: { quote: quoteValue, account: accountValue, pricebook: pricebookValue, companySignedBy: companySignedByValue, customerSignedBy: customerContact } }}
          description="What Create Contract sends. The server maps each value to its Salesforce Contract field and validates it against your connected org."
        />
        {createError && (
          <Section title="Logs & Response" icon="terminal" isDark={isDark} defaultOpen={true}>
            <ContractPreviewPanel isDark={isDark} requestJson={requestPreview} highlightLogId={highlightLogId} />
          </Section>
        )}
      </RecordPreviewScreen>
    );
  }

  if (step === "success" && contractResult) {
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Contract"
        recordId={contractResult.id}
        recordName={contractResult.contractNumber ? `Contract ${contractResult.contractNumber}` : null}
        message="Contract created in Salesforce. Next Step opens this Contract's Documents tab — pick a template and generate a branded document."
        salesforceUrl={salesforceRecordUrl(contractResult.id)}
        onCreateAnother={handleStartOver}
        createAnotherLabel="+ Create Another Contract"
        onReturn={onCancel}
        returnLabel="Back to Contracts"
        extraActions={onViewContract ? (
          <RecordPrimaryButton isDark={isDark} label="Next Step" icon="arrow-right" onClick={() => onViewContract(contractResult.id)} />
        ) : undefined}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <WarningsDisclosure isDark={isDark} warnings={contractWarnings} />
          <Section title="Full Details — Logs, JSON & Response" icon="terminal" isDark={isDark} defaultOpen={false}>
            <ContractPreviewPanel isDark={isDark} requestJson={{ ...requestPreview, result: contractResult }} highlightLogId={highlightLogId} />
          </Section>
        </div>
      </RecordSuccessScreen>
    );
  }

  return (
    <RecordFormShell header={header} footer={footer}>
      <RecordFormBody>
        {restoreBanner && (
          <RecordNotice isDark={isDark} action={<>
            <RecordGhostButton isDark={isDark} small label="Discard" onClick={handleDiscardDraft} />
            <RecordPrimaryButton isDark={isDark} label="Restore Draft" icon="refresh" onClick={handleRestoreDraft} />
          </>}>
            You have an unsaved draft from {new Date(restoreBanner.savedAt).toLocaleString()}.
          </RecordNotice>
        )}

        {step === "details" && (
          <>
            <RecordAiPrompt
              isDark={isDark}
              subject="contract"
              prompt={aiPrompt}
              onPromptChange={setAiPrompt}
              onGenerate={handleAiGenerate}
              generating={aiLoading}
              placeholder='e.g. "Create a 12-month Master Service Agreement for Acme Corp starting next Monday"'
              guide={promptGuideConfig.contract}
            />

            {!schema && (
              <RecordNotice isDark={isDark}>
                <span className="flex items-center gap-2"><Spinner isDark={isDark} size={13} /> Resolving Contract field schema from Salesforce…</span>
              </RecordNotice>
            )}

            <RecordSection isDark={isDark} index={0} icon="briefcase" label="Contract Details">
              {schema?.sourceQuoteField && (
                <Field label={`Quote (${schema.sourceQuoteField.label})`} isDark={isDark} hint="Optional. The quote this contract is for — its line items and bundles appear in the contract document. Search by quote number or name.">
                  <ReferenceLookup
                    isDark={isDark}
                    objectType="Quote"
                    searchEndpoint="/api/contracts/reference/search"
                    value={quoteValue}
                    onChange={handleQuoteChange}
                    placeholder="Search quotes (e.g. 00000039 or TEST 15)…"
                    noMatchHint="No matching Quote found."
                  />
                </Field>
              )}
              <div>
                <Field label={`${schema?.accountField?.label ?? "Account"} *`} isDark={isDark}>
                  <ReferenceLookup
                    ref={accountLookupRef}
                    isDark={isDark}
                    objectType="Account"
                    searchEndpoint="/api/contracts/reference/search"
                    value={accountValue}
                    onChange={handleAccountChange}
                    placeholder="Search accounts…"
                    noMatchHint="No matching Account found. Please select an existing Account."
                  />
                </Field>
                {!accountValue && <div style={{ marginTop: 4, fontSize: 10.5, color: t.error }}>Please select a valid Salesforce Account.</div>}
              </div>
              {schema?.pricebookField && (
                <Field label={schema.pricebookField.label} isDark={isDark}>
                  <ReferenceLookup
                    ref={pricebookLookupRef}
                    isDark={isDark}
                    objectType="Pricebook2"
                    searchEndpoint="/api/contracts/reference/search"
                    value={pricebookValue}
                    onChange={handlePricebookChange}
                    placeholder="Search price books…"
                    noMatchHint="No matching Price Book found. Please select an existing Price Book."
                  />
                </Field>
              )}
              {schema?.statusField && (
                <Field label={schema.statusField.label} isDark={isDark}>
                  <select value={formData.status || schema.statusField.defaultValue || ""} onChange={e => setFormData(f => ({ ...f, status: e.target.value }))} style={inputStyle(t)}>
                    <option value="">Select…</option>
                    {schema.statusField.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </Field>
              )}
              {schema?.contractTypeField && (
                <Field label={schema.contractTypeField.label} isDark={isDark}>
                  <select value={formData.contractType || ""} onChange={e => setFormData(f => ({ ...f, contractType: e.target.value }))} style={inputStyle(t)}>
                    <option value="">Select…</option>
                    {schema.contractTypeField.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </Field>
              )}
            </RecordSection>

            {(schema?.startDateField || schema?.endDateField || schema?.contractTermField) && (
              <RecordSection isDark={isDark} index={1} icon="calendar" label="Term & Dates">
                {schema?.startDateField && (
                  <Field label={schema.startDateField.label} isDark={isDark}>
                    <input type="date" value={formData.startDate} onChange={e => setFormData(f => ({ ...f, startDate: e.target.value }))} style={inputStyle(t)} />
                  </Field>
                )}
                {schema?.contractTermField && (
                  <Field label={schema.contractTermField.label} isDark={isDark}>
                    <input type="number" min={0} value={formData.contractTerm} onChange={e => setFormData(f => ({ ...f, contractTerm: e.target.value }))} style={inputStyle(t)} />
                  </Field>
                )}
                {schema?.endDateField && (
                  <Field label={schema.endDateField.label} isDark={isDark} hint="Formula field — computed by Salesforce, never editable here.">
                    <div style={{ ...inputStyle(t), opacity: 0.7, display: "flex", alignItems: "center", gap: 6 }}>
                      <Ic n="lock" s={12} /> Calculated by Salesforce
                    </div>
                  </Field>
                )}
              </RecordSection>
            )}

            {(schema?.companySignedByField || schema?.companySignedDateField || schema?.customerSignedByField || schema?.customerSignedTitleField || schema?.customerSignedDateField) && (
              <RecordSection isDark={isDark} index={2} icon="user" label="Signatories">
                {schema?.companySignedByField && (
                  <Field label={schema.companySignedByField.label} isDark={isDark}>
                    <ReferenceLookup
                      ref={companySignedByLookupRef}
                      isDark={isDark}
                      objectType="User"
                      searchEndpoint="/api/contracts/reference/search"
                      value={companySignedByValue}
                      onChange={handleCompanySignedByChange}
                      placeholder="Search users…"
                      noMatchHint="No matching User found. Please select an existing User."
                    />
                  </Field>
                )}
                {schema?.companySignedDateField && (
                  <Field label={schema.companySignedDateField.label} isDark={isDark} hint="Not required at creation.">
                    <input type="date" value={formData.companySignedDate} onChange={e => setFormData(f => ({ ...f, companySignedDate: e.target.value }))} style={inputStyle(t)} />
                  </Field>
                )}
                {schema?.customerSignedByField && (
                  <Field label={schema.customerSignedByField.label} isDark={isDark}>
                    <ContactLookup
                      isDark={isDark}
                      accountId={accountValue?.id ?? null}
                      value={customerContact}
                      onChange={c => {
                        setCustomerContact(c);
                        setFormData(f => ({ ...f, customerSignedById: c?.id ?? "", customerSignedByName: c?.name ?? "" }));
                      }}
                    />
                  </Field>
                )}
                {schema?.customerSignedTitleField && (
                  <Field label={schema.customerSignedTitleField.label} isDark={isDark}>
                    <input value={formData.customerSignedTitle} onChange={e => setFormData(f => ({ ...f, customerSignedTitle: e.target.value }))} style={inputStyle(t)} />
                  </Field>
                )}
                {schema?.customerSignedDateField && (
                  <Field label={schema.customerSignedDateField.label} isDark={isDark} hint="Not required at creation.">
                    <input type="date" value={formData.customerSignedDate} onChange={e => setFormData(f => ({ ...f, customerSignedDate: e.target.value }))} style={inputStyle(t)} />
                  </Field>
                )}
              </RecordSection>
            )}

            {schema?.descriptionField && (
              <RecordSection isDark={isDark} index={3} icon="edit" label="Description" columns={1}>
                <Field label={schema.descriptionField.label} isDark={isDark}>
                  <textarea value={formData.description} onChange={e => setFormData(f => ({ ...f, description: e.target.value }))} rows={3} style={{ ...inputStyle(t), resize: "vertical" }} />
                </Field>
              </RecordSection>
            )}

          </>
        )}

        {step !== "success" && createError && <ErrorPanel isDark={isDark} error={createError} onViewLogs={() => setHighlightLogId(createError.logEntryId ?? null)} />}

        {step !== "success" && (
          <JsonPreviewSection
            isDark={isDark}
            data={{ request: "POST /api/contracts", body: { formData }, lookups: { quote: quoteValue, account: accountValue, pricebook: pricebookValue, companySignedBy: companySignedByValue, customerSignedBy: customerContact } }}
            description="What Create Contract sends. The server maps each value to its Salesforce Contract field and validates it against your connected org."
          />
        )}

        {step !== "success" && createError && (
          <Section title="Logs & Response" icon="terminal" isDark={isDark} defaultOpen={true}>
            <ContractPreviewPanel isDark={isDark} requestJson={requestPreview} highlightLogId={highlightLogId} />
          </Section>
        )}
      </RecordFormBody>
    </RecordFormShell>
  );
}
