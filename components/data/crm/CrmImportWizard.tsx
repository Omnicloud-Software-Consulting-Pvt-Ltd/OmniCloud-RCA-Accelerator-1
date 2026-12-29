"use client";

import { useMemo, useState } from "react";
import { Ic, tokens, PageShell, PrimaryButton, GhostButton, Pill, type ErrorPanelData } from "@/components/data/quotes/shared";
import { suggestColumnMapping, toMappingRecord, type ColumnMappingSuggestion } from "@/lib/import/columnMapping";
import type { ImportParseResponse } from "@/app/api/import/parse/route";
import { saveImportHistoryEntry, type ImportModule } from "@/lib/import/history";
import ImportUploadStep from "@/components/import/ImportUploadStep";
import ImportUploadReview from "@/components/import/ImportUploadReview";
import ImportStepIndicator from "@/components/import/ImportStepIndicator";
import ImportFileStrip from "@/components/import/ImportFileStrip";
import ImportToolkit from "@/components/import/ImportToolkit";
import ImportMappingStep from "@/components/import/ImportMappingStep";
import ImportCreateStep, { type CreateQueueItem, type ExcludedQueueItem } from "@/components/import/ImportCreateStep";
import ImportHistoryPanel from "@/components/import/ImportHistoryPanel";
import { CRM_OBJECTS, type CrmObjectId, type CrmObjectMeta } from "@/lib/crm/objects";
import { crmImportFields, crmImportToolkit } from "@/lib/crm/importFields";
import type { CrmImportRowResult } from "@/lib/crm/server/importRows";

type Step = "upload" | "mapping" | "preview" | "create";
const HISTORY_MODULE: Record<CrmObjectId, ImportModule> = { accounts: "account", contacts: "contact", leads: "lead", opportunities: "opportunity", cases: "case", catalogs: "catalog", categories: "category" };

interface ValidateResponse { rows: CrmImportRowResult[]; summary: { total: number; ready: number; errors: number; warnings: number } }

/**
 * Bulk importer for Accounts / Contacts / Leads / Opportunities / Cases — Upload (CSV, XLSX, XLS) → Map & Validate → Preview → Create.
 * Columns map to the same fields as the create form (lib/crm/importFields.ts); each row is validated against the org's describe,
 * picklists and lookups before anything is written, and created through the same POST /api/crm/[object] the form uses.
 */
export default function CrmImportWizard({ isDark, object, meta, onBack }: { isDark: boolean; object: CrmObjectId; meta: CrmObjectMeta | null; onBack: () => void }) {
  const t = tokens(isDark);
  const spec = CRM_OBJECTS[object];
  const plural = `${spec.singular}s`.replace(/ys$/, "ies");
  const fields = useMemo(() => crmImportFields(object, meta?.options ?? {}), [object, meta]);
  const toolkit = useMemo(() => crmImportToolkit(object), [object]);
  const steps: { id: Step; label: string }[] = [
    { id: "upload", label: "Upload" }, { id: "mapping", label: "Map & Validate" }, { id: "preview", label: "Preview" }, { id: "create", label: `Create ${plural}` },
  ];

  const [step, setStep] = useState<Step>("upload");
  const [showHistory, setShowHistory] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ImportParseResponse | null>(null);
  const [suggestions, setSuggestions] = useState<ColumnMappingSuggestion[]>([]);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [validating, setValidating] = useState(false);
  const [validateError, setValidateError] = useState<ErrorPanelData | null>(null);
  const [result, setResult] = useState<ValidateResponse | null>(null);
  const [filter, setFilter] = useState<"all" | "error">("all");


  const resetAll = () => {
    setFile(null); setParsed(null); setSuggestions([]); setMapping({}); setResult(null); setValidateError(null); setStep("upload");
  };

  const handleParsed = (f: File, r: ImportParseResponse) => {
    setFile(f); setParsed(r);
    const guesses = suggestColumnMapping(r.headers, fields);
    setSuggestions(guesses);
    setMapping(toMappingRecord(guesses, fields));
  };

  const handleChangeMapping = (header: string, field: string | null) => {
    setMapping(prev => {
      const next = { ...prev };
      for (const k of Object.keys(next)) if (next[k] === header) next[k] = null;
      if (field) next[field] = header;
      return next;
    });
  };

  const runValidate = async () => {
    if (!parsed) return;
    const missing = fields.filter(f => f.required && !mapping[f.key]).map(f => f.label);
    if (missing.length) { setValidateError({ title: "Map the required columns", message: `No column is mapped to: ${missing.join(", ")}.` }); return; }
    setValidating(true); setValidateError(null);
    try {
      const res = await fetch(`/api/crm/${object}/import/validate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: parsed.rows, mapping }) });
      const data = await res.json();
      if (!res.ok || !data.success) { setValidateError({ title: "Could not validate this import", message: data.error ?? "Unknown error" }); return; }
      setResult(data as ValidateResponse);
      setStep("preview");
    } catch {
      setValidateError({ title: "Network error", message: "Could not reach the server to validate this import." });
    } finally {
      setValidating(false);
    }
  };

  const createItems: CreateQueueItem[] = (result?.rows ?? []).filter(r => r.values).map(r => ({
    index: r.index,
    name: r.name,
    create: async () => {
      try {
        const res = await fetch(`/api/crm/${object}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: r.values }) });
        const data = await res.json();
        if (!res.ok) return { error: data.error ?? "Salesforce rejected this record." };
        const skipped = Array.isArray(data.skipped) && data.skipped.length ? `Not saved: ${data.skipped.map((s: { label: string }) => s.label).join(", ")}.` : undefined;
        // Leads imported with a converted status are converted natively — say which Account/Contact/Opportunity were created.
        const conv = Array.isArray(data.conversion?.records) && data.conversion.records.length
          ? `Converted → ${data.conversion.records.map((c: { sobject: string; name: string }) => `${c.sobject} ${c.name}`).join(", ")}.`
          : undefined;
        const note = [conv, skipped].filter(Boolean).join(" ") || undefined;
        return note ? { id: data.id, note } : { id: data.id };
      } catch {
        return { error: "Network error — could not reach Salesforce." };
      }
    },
  }));
  const excluded: ExcludedQueueItem[] = (result?.rows ?? []).filter(r => !r.values).map(r => ({ index: r.index, name: r.name, reason: r.errors[0] ?? "excluded during validation" }));
  const currentIndex = steps.findIndex(s => s.id === step);
  const shown = (result?.rows ?? []).filter(r => filter === "all" || r.status === "error");

  return (
    <PageShell>
      <div style={{ padding: "20px 24px 0" }}>
        <div className="flex items-start justify-between gap-4 mb-3">
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: t.heading, letterSpacing: "-0.02em" }}>Import {plural}</h2>
            <p style={{ fontSize: 12, color: t.dim, marginTop: 4, maxWidth: 600 }}>
              Upload a CSV or Excel file (.csv, .xlsx, .xls) to create many {plural.toLowerCase()} in Salesforce at once. Every row is checked against your org before anything is created.
            </p>
          </div>
          {step === "upload" && (
            <button onClick={() => setShowHistory(v => !v)} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: t.accent, background: "transparent", border: "none", cursor: "pointer", flexShrink: 0 }}>
              <Ic n="list" s={13} /> {showHistory ? "Hide Import History" : "View Import History"}
            </button>
          )}
        </div>
        <ImportStepIndicator isDark={isDark} steps={steps} currentIndex={currentIndex} />
        {file && parsed && step !== "upload" && (
          <ImportFileStrip isDark={isDark} fileName={parsed.fileName} fileSize={parsed.fileSize} rowCount={parsed.rowCount} totalRowsInFile={parsed.totalRowsInFile} truncated={parsed.truncated} onReplace={resetAll} />
        )}
      </div>

      <div style={{ flex: 1, overflowY: "auto" }}>
        {step === "upload" && (
          <>
            {!parsed ? (
              <ImportUploadStep isDark={isDark} parseEndpoint="/api/import/parse" dropLabel={`Drag and drop your ${spec.singular.toLowerCase()} file here (CSV or Excel)`} onParsed={handleParsed} />
            ) : (
              <ImportUploadReview
                isDark={isDark} fileName={parsed.fileName} fileSize={parsed.fileSize} headers={parsed.headers} rows={parsed.rows} rowCount={parsed.rowCount}
                totalRowsInFile={parsed.totalRowsInFile} truncated={parsed.truncated} fields={fields} mapping={mapping}
                continueLabel="Continue to Column Mapping" onContinue={() => setStep("mapping")} onReplace={resetAll} onRemove={resetAll}
              />
            )}
            <div style={{ padding: "0 24px 24px", maxWidth: 900 }}>
              <ImportToolkit isDark={isDark} fields={fields} config={toolkit} templateFilenameBase={`${spec.singular.toLowerCase()}-import-template`} />
            </div>
            {showHistory && (
              <div style={{ padding: "0 24px 24px", maxWidth: 720 }}>
                <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, textTransform: "uppercase", color: t.dim, marginBottom: 10 }}>Import History</p>
                <ImportHistoryPanel isDark={isDark} module={HISTORY_MODULE[object]} emptyHint={`Completed ${spec.singular.toLowerCase()} imports will show up here.`} />
              </div>
            )}
          </>
        )}

        {step === "mapping" && parsed && (
          <ImportMappingStep
            isDark={isDark} headers={parsed.headers} sampleRow={parsed.rows[0] ?? null} fields={fields} mapping={mapping} suggestions={suggestions}
            validating={validating} error={validateError} onChangeMapping={handleChangeMapping} onContinue={runValidate} onBack={() => setStep("upload")}
            continueLabel="Validate & Preview"
            extraOptions={(
              <p style={{ fontSize: 11.5, color: t.dim }}>
                One row = one {spec.singular}. Related records (Account, Owner, Contact…) are matched by exact name in Salesforce; picklist values must be your org&apos;s values.
              </p>
            )}
          />
        )}

        {step === "preview" && result && (
          <div style={{ padding: "16px 24px 24px", display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="flex flex-wrap items-center gap-2">
              <Pill isDark={isDark} label={`${result.summary.total} rows`} color={t.accent} />
              <Pill isDark={isDark} label={`${result.summary.ready} ready`} color="#00C875" />
              {result.summary.warnings > 0 && <Pill isDark={isDark} label={`${result.summary.warnings} with warnings`} color={t.warn} />}
              {result.summary.errors > 0 && <Pill isDark={isDark} label={`${result.summary.errors} with errors (skipped)`} color={t.error} />}
              <span className="ml-auto flex gap-2 text-[11.5px]">
                {(["all", "error"] as const).map(f => (
                  <button key={f} onClick={() => setFilter(f)} style={{ color: filter === f ? t.accent : t.dim, fontWeight: filter === f ? 700 : 500, background: "transparent", border: "none", cursor: "pointer" }}>{f === "all" ? "All rows" : "Errors only"}</button>
                ))}
              </span>
            </div>
            <div style={{ border: `1px solid ${t.border}`, borderRadius: 12, overflow: "hidden", background: t.surface }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <thead>
                  <tr style={{ background: t.surfaceAlt, color: t.dim, textAlign: "left" }}>
                    <th style={{ padding: "8px 12px", width: 60 }}>Row</th><th style={{ padding: "8px 12px" }}>{spec.singular}</th><th style={{ padding: "8px 12px", width: 110 }}>Status</th><th style={{ padding: "8px 12px" }}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(r => (
                    <tr key={r.index} style={{ borderTop: `1px solid ${t.border}`, color: t.body, verticalAlign: "top" }}>
                      <td style={{ padding: "8px 12px", color: t.dim }}>{r.index + 2}</td>
                      <td style={{ padding: "8px 12px", fontWeight: 600, color: t.heading }}>{r.name}</td>
                      <td style={{ padding: "8px 12px" }}>
                        <span style={{ color: r.status === "error" ? t.error : r.status === "warning" ? t.warn : "#00C875", fontWeight: 600 }}>{r.status === "error" ? "Error" : r.status === "warning" ? "Warning" : "Ready"}</span>
                      </td>
                      <td style={{ padding: "8px 12px" }}>
                        {[...r.errors.map(e => ({ e, c: t.error })), ...r.warnings.map(e => ({ e, c: t.warn }))].map((x, i) => <div key={i} style={{ color: x.c }}>{x.e}</div>)}
                        {!r.errors.length && !r.warnings.length && <span style={{ color: t.dim }}>All mapped fields valid</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p style={{ fontSize: 10.5, color: t.dim, padding: "6px 12px" }}>Row numbers match the spreadsheet (row 1 is the header).</p>
            </div>
            <div className="flex justify-between">
              <GhostButton isDark={isDark} label="Back to Mapping" icon="arrow-left" onClick={() => setStep("mapping")} />
              <PrimaryButton isDark={isDark} label={`Create ${result.summary.ready} ${result.summary.ready === 1 ? spec.singular : plural}`} icon="check-circle" disabled={!result.summary.ready} onClick={() => setStep("create")} />
            </div>
          </div>
        )}

        {step === "create" && result && file && (
          <ImportCreateStep
            isDark={isDark} items={createItems} excluded={excluded} totalCount={result.summary.total} warningsCount={result.summary.warnings}
            nounSingular={spec.singular} nounPlural={plural} objectApiName={spec.sobject} onBack={onBack}
            onComplete={({ created, failed }) => saveImportHistoryEntry({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, module: HISTORY_MODULE[object], fileName: file.name, importedAt: new Date().toISOString(),
              total: result.summary.total, created, failed, skipped: result.summary.errors,
            })}
          />
        )}
      </div>
    </PageShell>
  );
}
