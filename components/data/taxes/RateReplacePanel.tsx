"use client";

import { useState } from "react";
import { tokens, PrimaryButton, ErrorPanel } from "@/components/data/quotes/shared";
import { RecordSection, RecordField, RecordGhostButton, RecordOutlineButton, RecordPrimaryButton, JsonPreviewSection, recordInputStyle } from "@/components/forms/RecordForm";
import { RecordPreviewScreen, RecordSuccessScreen } from "@/components/forms/RecordReview";
import ReferenceLookup from "@/components/data/shared/ReferenceLookup";
import { BILLING_SEARCH_ENDPOINT } from "@/components/data/billing/BillingFieldInput";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import { quoteApiPost, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { toBillingErrorPanel } from "@/lib/billing/client";
import type { RateReplacementPreview, RateReplacementResult } from "@/lib/tax/server/rateReplace";
import { IssueList, Notice, Table } from "@/components/data/billing/tax/taxUi";

type Ref = { id: string; name: string } | null;

/**
 * Replace a Tax Rate. TaxCode, Geo Country and Geo State are create-only in Salesforce, so changing them creates a new rate from
 * an effective date and end-dates this one the day before — previewed, confirmed, done in one all-or-nothing request, verified.
 * Rate, Priority and dates can instead be edited in place with "Edit Tax Rate".
 */
export default function RateReplacePanel({ isDark, rateId, onReplaced }: { isDark: boolean; rateId: string; onReplaced: (newRateId: string) => void }) {
  const t = tokens(isDark);
  const notify = useSalesforceSuccess();
  const [open, setOpen] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [taxCode, setTaxCode] = useState("");
  const [country, setCountry] = useState<Ref>(null);
  const [state, setState] = useState<Ref>(null);
  const [rate, setRate] = useState("");
  const [preview, setPreview] = useState<RateReplacementPreview | null>(null);
  const [result, setResult] = useState<RateReplacementResult | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const changes = () => ({ ...(taxCode.trim() ? { TaxCode: taxCode.trim() } : {}), ...(country ? { GeoCountryId: country.id } : {}), ...(state ? { GeoStateId: state.id } : {}), ...(rate.trim() ? { Rate: rate.trim() } : {}) });
  async function doPreview() {
    setBusy(true); setError(null); setResult(null);
    try { setPreview(await quoteApiPost<RateReplacementPreview>("Preview tax rate replacement", `/api/taxes/rates/${rateId}/replace`, { effectiveDate, changes: changes(), preview: true })); }
    catch (err) { setError(toBillingErrorPanel(err, "Preview failed")); } finally { setBusy(false); }
  }
  async function execute() {
    if (!preview) return;
    setBusy(true); setError(null);
    try {
      const r = await quoteApiPost<RateReplacementResult>("Replace tax rate", `/api/taxes/rates/${rateId}/replace`, { effectiveDate, changes: changes(), token: preview.token, confirm: true });
      setResult(r); setPreview(r.preview);
      // The replacement is opened from the Record Created screen ("Open Replacement Rate"), so the result is seen first.
      if (r.success && r.newRateId) notify({ title: "Tax Rate Replaced", message: r.message, records: [{ objectApiName: "TaxRate", recordId: r.newRateId, recordName: String(r.preview.newRate.TaxCode ?? "Tax Rate"), salesforceUrl: "" }] });
    } catch (err) { setError(toBillingErrorPanel(err, "The tax rate wasn't replaced")); } finally { setBusy(false); }
  }
  const input = recordInputStyle(isDark);
  const requestPreview = { request: `POST /api/taxes/rates/${rateId}/replace`, previewBody: { effectiveDate, changes: changes(), preview: true }, ...(preview ? { confirmBody: { effectiveDate, changes: changes(), token: preview.token, confirm: true } } : {}) };
  if (!open) return (
    <RecordSection isDark={isDark} icon="refresh" label="Change tax code or geography" columns={0}
      right={<RecordOutlineButton isDark={isDark} label="Replace this rate…" icon="refresh" onClick={() => setOpen(true)} />}>
      <p className="text-[12px] leading-relaxed" style={{ color: t.body, margin: 0 }}>Tax Code, Geo Country and Geo State can&apos;t be edited once a Tax Rate exists (create-only in Salesforce). Change them by creating a replacement rate.</p>
    </RecordSection>
  );
  const keys = preview ? [...new Set([...Object.keys(preview.oldRate).filter(k => k !== "Id" && k !== "Name"), ...Object.keys(preview.newRate)])] : [];
  const verificationTable = (r: RateReplacementResult) => r.verification.length > 0 && <Table isDark={isDark} head={["Check", "Result", "Detail"]} empty="—" rows={r.verification.map(v => [v.label, <b key="r" style={{ color: v.passed ? "#00C875" : "#E2445C" }}>{v.passed ? "PASS" : "FAIL"}</b>, v.detail])} />;

  /* ── Record Created (replacement rate) ── */
  if (result?.success && result.newRateId) {
    const newId = result.newRateId;
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Tax Rate"
        title="Tax Rate Replaced"
        recordId={newId}
        recordName={`${String(result.preview.newRate.TaxCode ?? "Tax Rate")} ${String(result.preview.newRate.Rate ?? "")}%`}
        message={<>{result.message} Afterwards, refresh the tax engine&apos;s decision table in Salesforce Setup so the engine uses the change.</>}
        onReturn={() => onReplaced(newId)}
        returnLabel="Open Replacement Rate"
      >
        {verificationTable(result)}
      </RecordSuccessScreen>
    );
  }

  /* ── Preview Record ── */
  if (confirm && preview) {
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Tax Rate"
        recordName={`${String(preview.newRate.TaxCode ?? "")} ${String(preview.newRate.Rate ?? "")}% from ${effectiveDate}`}
        icon="refresh"
        fields={[
          ...keys.map(k => ({ label: k, value: preview.changed.includes(k)
            ? <><span style={{ textDecoration: "line-through", opacity: 0.6 }}>{String(preview.oldRate[k] ?? "—")}</span> → <strong>{String(preview.newRate[k] ?? "—")}</strong></>
            : String(preview.newRate[k] ?? preview.oldRate[k] ?? "—") })),
          { label: "Current rate End Date", value: preview.oldRatePatch.EndDate },
        ]}
        checks={[
          { ok: preview.ok, text: preview.ok ? "Replacement validated in Salesforce." : "Fix the issues in the preview first." },
          { ok: true, icon: "info", text: <>Creates a new Tax Rate from <b>{effectiveDate}</b> and sets this rate&apos;s End Date to <b>{preview.oldRatePatch.EndDate}</b> in one all-or-nothing Salesforce request.</> },
          { ok: false, icon: "info", text: "Afterwards, refresh the tax engine's decision table in Salesforce Setup so the engine uses the change." },
        ]}
        checksTitle="PRE-SAVE CHECKS"
        saving={busy}
        savingLabel="Replacing…"
        createLabel="Replace Rate"
        disabled={!preview.ok}
        error={error ? <><strong>{error.title}:</strong> {error.message}</> : result && !result.success ? result.message : undefined}
        onBack={() => { if (!busy) { setConfirm(false); setError(null); } }}
        onCreate={() => { void execute(); }}
      >
        <IssueList isDark={isDark} issues={preview.issues} />
        {error && <ErrorPanel isDark={isDark} error={error} />}
        {result && !result.success && (
          <div style={{ display: "grid", gap: 8 }}>
            <Notice isDark={isDark} tone="error">{result.message}{result.failure ? <> <b>Recommended:</b> {result.failure.recommendation}</> : null}</Notice>
            {verificationTable(result)}
          </div>
        )}
      </RecordPreviewScreen>
    );
  }

  return (
    <div className="flex flex-col gap-4">
    <RecordSection isDark={isDark} icon="refresh" label="Replace Tax Rate" description="A replacement rate is created from the effective date and this rate is end-dated the day before — previewed, confirmed and verified." right={<RecordGhostButton isDark={isDark} small label="Close" icon="x" onClick={() => setOpen(false)} />}>
        <RecordField isDark={isDark} label="Effective from" required hint="The current rate ends the day before."><input type="date" value={effectiveDate} onChange={e => { setEffectiveDate(e.target.value); setPreview(null); }} style={input} /></RecordField>
        <RecordField isDark={isDark} label="New Tax Code" apiName="TaxCode" hint="Blank keeps the current code."><input value={taxCode} onChange={e => { setTaxCode(e.target.value); setPreview(null); }} style={input} /></RecordField>
        <RecordField isDark={isDark} label="New Geo Country" apiName="GeoCountryId"><ReferenceLookup isDark={isDark} objectType="GeoCountry" searchEndpoint={BILLING_SEARCH_ENDPOINT} value={country} onChange={v => { setCountry(v ? { id: v.id, name: v.name } : null); setPreview(null); }} placeholder="Search Geo Country…" /></RecordField>
        <RecordField isDark={isDark} label="New Geo State" apiName="GeoStateId"><ReferenceLookup isDark={isDark} objectType="GeoState" searchEndpoint={BILLING_SEARCH_ENDPOINT} value={state} onChange={v => { setState(v ? { id: v.id, name: v.name } : null); setPreview(null); }} placeholder="Search Geo State…" /></RecordField>
        <RecordField isDark={isDark} label="New Rate %" apiName="Rate" hint="Blank keeps the current rate."><input value={rate} onChange={e => { setRate(e.target.value); setPreview(null); }} style={input} /></RecordField>
        <div className="sm:col-span-2 flex justify-end"><RecordPrimaryButton isDark={isDark} label="Preview replacement" busyLabel="Previewing…" busy={busy && !preview} icon="eye" disabled={busy} onClick={() => void doPreview()} /></div>
    </RecordSection>
      {error && <div><ErrorPanel isDark={isDark} error={error} /></div>}
      {preview && (
        <div style={{ display: "grid", gap: 10 }}>
          <IssueList isDark={isDark} issues={preview.issues} />
          <Table isDark={isDark} head={["Field", "Current rate", "Replacement rate"]} empty="—"
            rows={keys.map(k => [<code key="k">{k}</code>, String(preview.oldRate[k] ?? "—"), <b key="v" style={{ color: preview.changed.includes(k) ? t.accent : t.body }}>{String(preview.newRate[k] ?? "—")}</b>])} />
          <div style={{ fontSize: 12.5, color: t.body }}>The current rate gets <b>End Date {preview.oldRatePatch.EndDate}</b>. Both changes happen in one all-or-nothing Salesforce request.</div>
          <div><PrimaryButton label="Replace rate in Salesforce" icon="check" isDark={isDark} disabled={!preview.ok || busy} onClick={() => { setError(null); setConfirm(true); }} /></div>
        </div>
      )}
      {result && (
        <div style={{ display: "grid", gap: 8 }}>
          <Notice isDark={isDark} tone={result.success ? "ok" : "error"}>{result.message}{result.failure ? <> <b>Recommended:</b> {result.failure.recommendation}</> : null}</Notice>
          {result.verification.length > 0 && <Table isDark={isDark} head={["Check", "Result", "Detail"]} empty="—" rows={result.verification.map(v => [v.label, <b key="r" style={{ color: v.passed ? "#00C875" : "#E2445C" }}>{v.passed ? "PASS" : "FAIL"}</b>, v.detail])} />}
        </div>
      )}
      <JsonPreviewSection isDark={isDark} data={requestPreview} description="The preview request, and the confirmation request sent once you approve the replacement." />
    </div>
  );
}
