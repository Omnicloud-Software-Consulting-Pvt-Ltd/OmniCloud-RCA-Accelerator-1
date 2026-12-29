"use client";

import { useEffect, useMemo, useState } from "react";
import { Ic } from "@/components/data/dashboardShell";
import { FieldInput, LookupInput, type FieldDef } from "@/components/data/crm/CrmFieldInputs";
import { RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordPrimaryButton, RecordOutlineButton, RecordNotice } from "@/components/forms/RecordForm";
import { CRM_OBJECTS, lookupIdKey, type CrmLookupResult, type CrmObjectMeta } from "@/lib/crm/objects";
import type { CrmRecordForEdit, UpdateResult } from "@/lib/crm/server/records";
import { salesforceUrl, SOBJECT_OF, type CrmTableObject } from "./CrmRecordTable";

type Conversion = Extract<UpdateResult, { success: true }>["conversion"];

/**
 * Edit an existing Account / Contact / Lead / Opportunity / Case: the record is read from Salesforce into the same fields as the
 * Create form, and Save writes the changes back (PATCH /api/crm/[object]/records/[id]) with the same validation. Fields the org
 * doesn't have, or this user can't edit, are shown read-only. Leads: picking a converted status converts the lead on save.
 */
export default function CrmRecordEditor({ isDark, object, id, meta, onClose, onSaved }: {
  isDark: boolean; object: CrmTableObject; id: string; meta: CrmObjectMeta | null; onClose: () => void; onSaved: () => void;
}) {
  const spec = CRM_OBJECTS[object];
  const [record, setRecord] = useState<CrmRecordForEdit | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ changed: number; skipped: string[]; conversion?: Conversion } | null>(null);
  const [convertedStatuses, setConvertedStatuses] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/crm/${object}/records/${id}`).then(async r => {
      const d = await r.json();
      if (cancelled) return;
      if (!r.ok) { setLoadError(d.error ?? "Couldn't load the record"); return; }
      setRecord(d); setValues(d.values ?? {});
    }).catch(() => { if (!cancelled) setLoadError("Network error — could not reach Salesforce."); });
    if (object === "leads") fetch("/api/crm/leads/convert").then(r => r.ok ? r.json() : null).then(d => { if (!cancelled && d?.statuses) setConvertedStatuses(d.statuses); }).catch(() => {});
    return () => { cancelled = true; };
  }, [object, id]);

  const sections = useMemo(() => spec.sections.map(s => ({
    ...s,
    fields: s.fields.map((f): FieldDef => ({ ...f, options: meta?.options?.[f.id]?.length ? meta.options[f.id] : f.options, unavailable: record?.readOnly?.[f.id] })),
  })), [spec, meta, record]);

  const missing = sections.flatMap(s => s.fields).filter(f => f.required && !f.unavailable && !values[f.id]?.trim()).map(f => f.label);
  const converting = object === "leads" && !!values.status && convertedStatuses.some(s => s.toLowerCase() === values.status.trim().toLowerCase());
  const locked = !!record?.converted;

  const change = (fid: string, v: string) => setValues(prev => { const next = { ...prev, [fid]: v }; delete next[lookupIdKey(fid)]; return next; });
  const pick = (fid: string, r: CrmLookupResult | null) => setValues(prev => { const next = { ...prev }; if (r) { next[fid] = r.name; next[lookupIdKey(fid)] = r.id; } else { next[fid] = ""; delete next[lookupIdKey(fid)]; } return next; });

  const save = async () => {
    setSaving(true); setSaveError(null); setSaved(null);
    // Send every editable field (empty = clear it in Salesforce); read-only fields aren't sent at all.
    const body: Record<string, string> = {};
    for (const f of sections.flatMap(s => s.fields)) {
      if (f.unavailable) continue;
      body[f.id] = values[f.id] ?? "";
      if (f.lookup && values[lookupIdKey(f.id)]) body[lookupIdKey(f.id)] = values[lookupIdKey(f.id)];
    }
    try {
      const res = await fetch(`/api/crm/${object}/records/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: body }) });
      const d = await res.json();
      if (!res.ok) { setSaveError(d.error ?? "Salesforce rejected the changes."); return; }
      setSaved({ changed: d.changed?.length ?? 0, skipped: (d.skipped ?? []).map((s: { label: string; reason: string }) => `${s.label}: ${s.reason}`), conversion: d.conversion });
      onSaved();
      // Re-read so the form shows exactly what Salesforce now holds (and locks a lead that was just converted).
      const fresh = await fetch(`/api/crm/${object}/records/${id}`).then(r => r.ok ? r.json() : null);
      if (fresh) { setRecord(fresh); setValues(fresh.values ?? {}); }
    } catch { setSaveError("Network error — could not reach Salesforce."); }
    finally { setSaving(false); }
  };

  const sfUrl = salesforceUrl(SOBJECT_OF[object], id);
  const link = (sobject: string, rid: string | null, label: string) => {
    const url = rid ? salesforceUrl(sobject, rid) : null;
    return url ? <a key={sobject} href={url} target="_blank" rel="noreferrer" style={{ color: "#1E90FF", textDecoration: "underline", marginRight: 10 }}>{label}</a> : null;
  };

  return (
    <RecordFormShell
      header={
        <RecordFormHeader isDark={isDark} icon={<Ic n="edit" s={12} />} title={`Edit ${spec.singular}${record ? ": " + record.name : ""}`}
          subtitle={record ? `Created ${record.createdDate ? new Date(record.createdDate).toLocaleString() : "—"} · last modified ${record.lastModifiedDate ? new Date(record.lastModifiedDate).toLocaleString() : "—"}` : "Loading from Salesforce…"}
          onCancel={onClose} cancelLabel="Back to history" />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onClose} cancelLabel="Back to history"
          note={missing.length && !locked ? `Required: ${missing.join(", ")}` : converting ? "Saving converts this lead into an Account, Contact and Opportunity." : undefined}>
          {sfUrl && <RecordOutlineButton isDark={isDark} label="Open in Salesforce" icon="external-link" onClick={() => window.open(sfUrl, "_blank", "noopener")} />}
          <RecordPrimaryButton isDark={isDark} label={converting ? "Save & Convert" : "Save Changes"} icon="save" busy={saving} busyLabel="Saving…" disabled={!record || locked || saving || missing.length > 0} onClick={save} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        {loadError && <RecordNotice isDark={isDark} tone="error">{loadError}</RecordNotice>}
        {locked && record?.converted && (
          <RecordNotice isDark={isDark} tone="info">
            This lead is converted — Salesforce doesn&apos;t allow editing converted leads. Open what it became:{" "}
            {link("Account", record.converted.accountId, "Account")}{link("Contact", record.converted.contactId, "Contact")}{link("Opportunity", record.converted.opportunityId, "Opportunity")}
          </RecordNotice>
        )}
        {saveError && <RecordNotice isDark={isDark} tone="error">{saveError}</RecordNotice>}
        {saved && (
          <RecordNotice isDark={isDark} tone="success">
            {saved.conversion
              ? <>Saved and converted in Salesforce → {saved.conversion.records.map(r => <span key={r.id}>{link(r.sobject, r.id, `${r.sobject} ${r.name}`)}</span>)}</>
              : <>Saved in Salesforce ({saved.changed} field{saved.changed === 1 ? "" : "s"} written). The history list is refreshed.</>}
            {saved.skipped.length > 0 && <div style={{ marginTop: 4 }}>Not saved: {saved.skipped.join("; ")}</div>}
          </RecordNotice>
        )}
        {record && sections.map((section, si) => (
          <RecordSection key={section.id} isDark={isDark} index={si} icon={<Ic n={section.icon} s={14} />} label={section.label}>
            {section.fields.map(field => {
              const f = locked ? { ...field, unavailable: field.unavailable ?? "Converted leads can't be edited." } : field;
              return f.lookup ? (
                <LookupInput key={f.id} field={f} isDark={isDark} value={values[f.id] ?? ""} pickedId={values[lookupIdKey(f.id)] ?? ""}
                  onType={v => change(f.id, v)} onPick={r => pick(f.id, r)}
                  accountId={object === "cases" && f.lookup === "Contact" ? values[lookupIdKey("accountName")] || null : null} />
              ) : (
                <FieldInput key={f.id} field={f} isDark={isDark} value={values[f.id] ?? ""} onChange={v => change(f.id, v)} />
              );
            })}
          </RecordSection>
        ))}
      </RecordFormBody>
    </RecordFormShell>
  );
}
