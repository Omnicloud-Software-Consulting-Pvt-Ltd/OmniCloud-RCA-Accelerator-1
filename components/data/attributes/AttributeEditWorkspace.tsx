"use client";

import { useEffect, useMemo, useState } from "react";
import { Ic, tokens, Spinner, ErrorPanel, GhostButton } from "@/components/data/quotes/shared";
import {
  RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordField, RecordInput, RecordSelect,
  RecordTextarea, RecordToggle, RecordNotice, RecordPrimaryButton, RecordOutlineButton, RecordGhostButton, JsonPreviewSection, recordFormColors,
} from "@/components/forms/RecordForm";
import { quoteApiGet, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord, buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { RecordPreviewScreen, RecordSuccessScreen } from "@/components/forms/RecordReview";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";
import type { AttributeDetail, AttributePicklistValueRow, AttributeProductConfig } from "@/lib/attributes/types";
import { Z } from "@/lib/ui/overlay";

interface EditFields {
  name: string;
  description: string;
  isActive: boolean;
  dataType: string;
  /** AttributeDefinition.DefaultValue — the attribute's own configured value. */
  defaultValue: string;
}

/** Editable copy of one ProductAttributeDefinition's configuration — all strings, "" = blank. */
interface EditableConfig {
  id: string;
  productName: string | null;
  defaultValue: string;
  minimumValue: string;
  maximumValue: string;
  stepValue: string;
}

const CONFIG_KEYS = ["defaultValue", "minimumValue", "maximumValue", "stepValue"] as const;
type ConfigKey = typeof CONFIG_KEYS[number];
const CONFIG_FIELD: Record<ConfigKey, string> = { defaultValue: "DefaultValue", minimumValue: "MinimumValue", maximumValue: "MaximumValue", stepValue: "StepValue" };
const CONFIG_LABEL: Record<ConfigKey, string> = { defaultValue: "Default", minimumValue: "Min", maximumValue: "Max", stepValue: "Step" };

function toEditableConfig(c: AttributeProductConfig): EditableConfig {
  return {
    id: c.id, productName: c.productName,
    defaultValue: c.defaultValue ?? "", minimumValue: c.minimumValue ?? "", maximumValue: c.maximumValue ?? "", stepValue: c.stepValue ?? "",
  };
}

/** Only the fields that differ from what Salesforce currently holds, per ProductAttributeDefinition. */
function configPatches(original: AttributeDetail, configs: EditableConfig[]) {
  const patches: ({ id: string } & Partial<Record<ConfigKey, string>>)[] = [];
  for (const c of configs) {
    const o = original.productConfigs.find(x => x.id === c.id);
    if (!o) continue;
    const patch: { id: string } & Partial<Record<ConfigKey, string>> = { id: c.id };
    for (const k of CONFIG_KEYS) if (c[k] !== (o[k] ?? "")) patch[k] = c[k];
    if (Object.keys(patch).length > 1) patches.push(patch);
  }
  return patches;
}

interface EditableValue extends AttributePicklistValueRow {
  status: "existing" | "pendingAdd" | "pendingRemove";
  /** Working display text — diffed against the original row's displayValue to detect a rename. */
  editedDisplayValue: string;
}

function toFields(a: AttributeDetail): EditFields {
  return { name: a.name, description: a.description ?? "", isActive: a.isActive, dataType: a.dataType ?? "", defaultValue: a.defaultValue ?? "" };
}

interface Changes {
  modified: string[];
  added: string[];
  removed: string[];
  renamed: { from: string; to: string }[];
}

function computeChanges(original: AttributeDetail, fields: EditFields, values: EditableValue[], configs: EditableConfig[]): Changes {
  const modified: string[] = [];
  if (fields.defaultValue !== (original.defaultValue ?? "")) modified.push("Default Value");
  for (const p of configPatches(original, configs)) {
    const name = configs.find(c => c.id === p.id)?.productName ?? p.id;
    modified.push(`${name} configuration`);
  }
  if (fields.name !== original.name) modified.push("Attribute Name");
  if (fields.description !== (original.description ?? "")) modified.push("Description");
  if (fields.isActive !== original.isActive) modified.push("Status");
  if (fields.dataType !== (original.dataType ?? "")) modified.push("Data Type");

  const added = values.filter(v => v.status === "pendingAdd").map(v => v.editedDisplayValue);
  const removed = values.filter(v => v.status === "pendingRemove").map(v => v.displayValue);
  const renamed = values
    .filter(v => v.status === "existing" && v.editedDisplayValue !== v.displayValue)
    .map(v => ({ from: v.displayValue, to: v.editedDisplayValue }));

  return { modified, added, removed, renamed };
}

/** The PATCH /api/sf/attributes/[id] body — only what changed. Used by Save and shown in the JSON Preview. */
function buildSaveBody(original: AttributeDetail, fields: EditFields, values: EditableValue[], configs: EditableConfig[]) {
  const patch: Record<string, unknown> = {};
  if (fields.name !== original.name) patch.name = fields.name;
  if (fields.description !== (original.description ?? "")) patch.description = fields.description;
  if (fields.isActive !== original.isActive) patch.isActive = fields.isActive;
  if (fields.dataType !== (original.dataType ?? "") && original.dataTypeEditable) patch.dataType = fields.dataType;
  if (fields.defaultValue !== (original.defaultValue ?? "")) patch.defaultValue = fields.defaultValue.trim();
  const productConfigs = configPatches(original, configs);

  const addValues = values.filter(v => v.status === "pendingAdd").map(v => v.editedDisplayValue);
  const removeValueIds = values.filter(v => v.status === "pendingRemove" && !v.id.startsWith("pending-")).map(v => v.id);
  const updateValues = values
    .filter(v => v.status === "existing" && v.editedDisplayValue !== v.displayValue)
    .map(v => ({ id: v.id, displayValue: v.editedDisplayValue }));
  return { patch: Object.keys(patch).length ? patch : undefined, addValues, removeValueIds, updateValues, productConfigs };
}

function hasAnyChanges(c: Changes): boolean {
  return c.modified.length > 0 || c.added.length > 0 || c.removed.length > 0 || c.renamed.length > 0;
}

/**
 * Edit Attribute — the task's "critical requirement." Loads the attribute's
 * CURRENT Salesforce configuration (never a blank Create form), lets the
 * user edit Name/Description/Status/Data Type (only if this org's schema
 * allows changing it — see AttributeDetail.dataTypeEditable) and manage
 * picklist values (add / rename / remove-with-confirmation), shows a
 * Modified/Added/Removed change summary, and guards navigation away with
 * unsaved changes. Save sends only what changed to PATCH
 * /api/sf/attributes/[id], which always updates the existing
 * AttributeDefinition — never creates a duplicate.
 */
export default function AttributeEditWorkspace({ isDark, attributeId, onCancel, onSaved }: {
  isDark: boolean; attributeId: string; onCancel: () => void; onSaved: () => void;
}) {
  const t = tokens(isDark);
  const notifySalesforceSuccess = useSalesforceSuccess();

  const [original, setOriginal] = useState<AttributeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ErrorPanelDataLike | null>(null);

  const [fields, setFields] = useState<EditFields | null>(null);
  const [values, setValues] = useState<EditableValue[]>([]);
  const [configs, setConfigs] = useState<EditableConfig[]>([]);
  const [newValueText, setNewValueText] = useState("");

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const [addValueError, setAddValueError] = useState<string | null>(null);
  const [showChangesPanel, setShowChangesPanel] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<EditableValue | null>(null);
  // Core CRM-style flow: form → Preview Record → Save Changes → "Attribute Updated".
  const [previewing, setPreviewing] = useState(false);
  const [savedChanges, setSavedChanges] = useState<Changes | null>(null);

  /** Applies a fresh, canonical Salesforce read into local state — the ONLY thing that decides what's shown, never an optimistic guess. Reused for the initial load and for re-syncing after a save. */
  const applyAttribute = (attribute: AttributeDetail) => {
    setOriginal(attribute);
    setFields(toFields(attribute));
    setConfigs(attribute.productConfigs.map(toEditableConfig));
    setValues(
      attribute.picklistValues
        .filter(v => v.isActive !== false)
        .map(v => ({ ...v, status: "existing" as const, editedDisplayValue: v.displayValue })),
    );
  };

  useEffect(() => {
    quoteApiGet<{ success: true; attribute: AttributeDetail }>("Load attribute", `/api/sf/attributes/${attributeId}`)
      .then(res => applyAttribute(res.attribute))
      .catch(err => setLoadError(toErrorPanelData(err, "Could not load this attribute")))
      .finally(() => setLoading(false));
  }, [attributeId]);

  const changes = useMemo(
    () => (original && fields ? computeChanges(original, fields, values, configs) : { modified: [], added: [], removed: [], renamed: [] }),
    [original, fields, values, configs],
  );
  const dirty = hasAnyChanges(changes);

  const setField = <K extends keyof EditFields>(key: K, value: EditFields[K]) => {
    setFields(prev => prev ? { ...prev, [key]: value } : prev);
  };

  const handleAddValue = () => {
    const text = newValueText.trim();
    if (!text) return;
    setAddValueError(null);
    const key = text.toLowerCase();
    const isDuplicate = values.some(v => v.status !== "pendingRemove" && (v.editedDisplayValue.trim().toLowerCase() === key || v.value.trim().toLowerCase() === key));
    if (isDuplicate) {
      setAddValueError(`"${text}" already exists on this attribute.`);
      return;
    }
    const maxSeq = values.reduce((m, v) => Math.max(m, v.sequence), 0);
    setValues(prev => [...prev, {
      id: `pending-${Date.now()}-${text}`, value: text, displayValue: text, sequence: maxSeq + 1, isActive: true,
      status: "pendingAdd", editedDisplayValue: text,
    }]);
    setNewValueText("");
  };

  const handleConfirmRemove = () => {
    if (!confirmRemove) return;
    setValues(prev => {
      if (confirmRemove.status === "pendingAdd") return prev.filter(v => v.id !== confirmRemove.id);
      return prev.map(v => v.id === confirmRemove.id ? { ...v, status: "pendingRemove" as const } : v);
    });
    setConfirmRemove(null);
  };

  const handleUndoRemove = (id: string) => {
    setValues(prev => prev.map(v => v.id === id ? { ...v, status: "existing" as const } : v));
  };

  const handleRenameValue = (id: string, text: string) => {
    setValues(prev => prev.map(v => v.id === id ? { ...v, editedDisplayValue: text } : v));
  };

  const handleSave = async () => {
    if (!original || !fields || !dirty) return;
    const changesBeingSaved = changes; // the canonical re-read below resets the diff, so keep what was sent for the "Attribute Updated" screen
    setSaving(true);
    setSaveError(null);
    setSaveWarning(null);

    try {
      const res = await fetch(`/api/sf/attributes/${attributeId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildSaveBody(original, fields, values, configs)),
      });
      const data: {
        success: boolean;
        errors?: { step: string; error: string }[];
        skipped?: { step: string; reason: string }[];
        attribute?: AttributeDetail | null;
      } = await res.json();

      // A partial/failed save still returns the CANONICAL post-attempt
      // Salesforce state (whatever actually landed) — always re-sync the
      // form to it so the user is never looking at stale optimistic state
      // that doesn't match what's really in Salesforce.
      if (data.attribute) applyAttribute(data.attribute);

      // Success is ONLY what the server confirmed by reading every written record back from
      // Salesforce — a non-2xx, success:false, or a missing canonical read is never shown as saved.
      if (!res.ok || !data.success) {
        const detail = data.errors?.length
          ? data.errors.map(e => e.error).join(" • ")
          : "Salesforce rejected one or more of these changes.";
        setSaveError(detail);
        return;
      }

      if (data.skipped?.length) {
        setSaveWarning(data.skipped.map(s => s.reason).join(" • "));
      }

      const instanceUrl = loadSession()?.instanceUrl;
      if (instanceUrl) {
        const record = toCreatedSalesforceRecord(instanceUrl, "AttributeDefinition", attributeId, fields.name);
        notifySalesforceSuccess({
          title: "Attribute Updated Successfully",
          message: `${record.recordName} was updated and verified in Salesforce.`,
          records: [record],
        });
      }
      // onSaved (back to Attribute History + refresh) now runs from the "Attribute Updated" screen's Back button.
      setSavedChanges(changesBeingSaved);
    } catch {
      setSaveError("Network error — could not reach Salesforce. Your changes were not saved — please try again.");
    } finally {
      setSaving(false);
    }
  };

  const requestLeave = () => { if (dirty) setConfirmLeave(true); else onCancel(); };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center h-full">
        <div className="flex items-center gap-2 text-[12.5px]" style={{ color: t.dim }}><Spinner isDark={isDark} /> Loading attribute…</div>
      </div>
    );
  }

  if (loadError || !original || !fields) {
    return (
      <div style={{ padding: 24 }}>
        <ErrorPanel isDark={isDark} error={loadError ?? { title: "Could not load this attribute", message: "Unknown error" }} />
        <div style={{ marginTop: 12 }}><GhostButton label="Back to Attribute History" icon="arrow-left" isDark={isDark} onClick={onCancel} /></div>
      </div>
    );
  }

  const c = recordFormColors(isDark);
  const requestPreview = {
    request: `PATCH /api/sf/attributes/${attributeId}`,
    body: buildSaveBody(original, fields, values, configs),
    salesforce: { sobject: "AttributeDefinition", id: attributeId },
  };

  const changeLines = (ch: Changes) => [
    ...ch.modified.map(m => ({ icon: "edit", text: `Modified: ${m}` })),
    ...ch.renamed.map(r => ({ icon: "edit", text: `Renamed value: ${r.from} → ${r.to}` })),
    ...ch.added.map(a => ({ icon: "plus", text: `Adds value: ${a}` })),
    ...ch.removed.map(r => ({ icon: "trash", text: `Removes value: ${r}` })),
  ];

  /* ── Attribute Updated ── */
  if (savedChanges) {
    const instanceUrl = loadSession()?.instanceUrl;
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Attribute"
        title="Attribute Updated"
        recordId={attributeId}
        recordName={fields.name}
        message={saveWarning ? <span style={{ color: "#F59E0B" }}>Updated and verified in Salesforce — note: {saveWarning}</span> : "Updated and verified in Salesforce (re-read after saving)."}
        salesforceUrl={instanceUrl ? buildSalesforceRecordUrl(instanceUrl, "AttributeDefinition", attributeId) : null}
        onReturn={onSaved}
        returnLabel="Back to Attribute History"
      >
        <RecordSection isDark={isDark} icon="activity" label="What was changed" columns={0}>
          <div className="text-[12px] flex flex-col gap-1" style={{ color: c.text }}>
            {changeLines(savedChanges).map(l => <div key={l.text} className="flex items-center gap-1.5"><span style={{ color: "#22C55E" }}><Ic n="check-circle" s={12} /></span>{l.text}</div>)}
          </div>
        </RecordSection>
      </RecordSuccessScreen>
    );
  }

  /* ── Preview Record ── */
  if (previewing) {
    const show = (v: unknown) => typeof v === "boolean" ? (v ? "Active" : "Inactive") : (v === "" || v == null ? "—" : String(v));
    const diff = (label: string, before: unknown, after: unknown, span: 1 | 2 = 1) =>
      before === after ? [] : [{ label, value: <span>{show(before)} → <b>{show(after)}</b></span>, span }];
    const fieldRows = [
      ...diff("Attribute Name", original.name, fields.name),
      ...(original.dataTypeEditable ? diff("Data Type", original.dataType ?? "", fields.dataType) : []),
      ...diff("Status", original.isActive, fields.isActive),
      ...diff("Default Value", original.defaultValue ?? "", fields.defaultValue),
      ...diff("Description", original.description ?? "", fields.description, 2),
      ...configPatches(original, configs).map(p => {
        const cfg = configs.find(x => x.id === p.id);
        const o = original.productConfigs.find(x => x.id === p.id);
        const parts = CONFIG_KEYS.filter(k => k in p).map(k => `${CONFIG_LABEL[k]}: ${o?.[k] ?? "—"} → ${p[k] || "—"}`);
        return { label: `${cfg?.productName ?? p.id} configuration`, value: parts.join(" · "), span: 2 as const };
      }),
    ];
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Attribute Update"
        recordName={fields.name || original.name}
        icon="edit"
        color="#7C83FF"
        fields={[{ label: "API Name", value: original.apiName ?? "—" }, ...fieldRows]}
        checks={[
          ...changeLines(changes).filter(l => l.icon !== "edit" || l.text.startsWith("Renamed")).map(l => ({ ok: l.icon !== "trash", icon: l.icon, text: l.text })),
          ...(original.isPicklist && original.picklistSharedCount > 1 && (changes.added.length + changes.removed.length + changes.renamed.length) > 0
            ? [{ ok: false, text: `This picklist is shared by ${original.picklistSharedCount} attributes — value changes apply to all of them.` }] : []),
          { ok: true, icon: "info", text: "Only the changed fields are sent; the existing AttributeDefinition is updated and re-read from Salesforce — never duplicated." },
        ]}
        saving={saving}
        savingLabel="Deploying Changes…"
        error={saveError ?? undefined}
        disabled={!dirty}
        onBack={() => { setPreviewing(false); setSaveError(null); }}
        onCancel={requestLeave}
        onCreate={() => { void handleSave(); }}
        createLabel="Deploy Changes"
      >
        <JsonPreviewSection isDark={isDark} data={requestPreview} description="Only the changed fields are sent; Salesforce is re-read after saving." />
      </RecordPreviewScreen>
    );
  }

  return (
    <RecordFormShell
      header={
        <RecordFormHeader
          isDark={isDark} icon="edit" color="#7C83FF" title="Edit Attribute" onCancel={requestLeave}
          subtitle={`${original.name} — editing the existing Salesforce attribute, not creating a new one.`}
          badges={<>
            <span className="text-[9px] font-bold px-2 py-0.5 rounded-full" style={{ color: isDark ? "#00D4FF" : "#0047AB", border: "1px solid rgba(0,212,255,0.3)" }}>EDITING</span>
            {dirty && <span className="text-[9px] font-bold px-2 py-0.5 rounded-full" style={{ color: "#F59E0B", border: "1px solid #F59E0B55" }}>UNSAVED CHANGES</span>}
          </>}
          progress={{ filled: fields.name.trim() ? 1 : 0, total: 1 }}
        />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={requestLeave} note={!dirty ? "No changes to save yet." : undefined}>
          <RecordPrimaryButton isDark={isDark} icon="eye" label="Preview Changes" disabled={!dirty} onClick={() => { setSaveError(null); setPreviewing(true); }} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        {saveError && <ErrorPanel isDark={isDark} error={{ title: "Could not save attribute changes", message: saveError }} />}
        {saveWarning && !saveError && <RecordNotice isDark={isDark} tone="warn">{saveWarning}</RecordNotice>}

        <RecordSection isDark={isDark} icon="cube" label="Basic Information" index={0}>
          <RecordField isDark={isDark} label="Attribute Name" required apiName="Name">
            <RecordInput isDark={isDark} value={fields.name} onChange={v => setField("name", v)} />
          </RecordField>
          <RecordField isDark={isDark} label="Data Type" apiName="DataType"
            hint={original.dataTypeEditable && original.validDataTypes.length > 0 ? undefined : "This org does not allow changing an existing attribute's data type."}>
            {original.dataTypeEditable && original.validDataTypes.length > 0
              ? <RecordSelect isDark={isDark} value={fields.dataType} onChange={v => setField("dataType", v)} options={original.validDataTypes} />
              : <RecordInput isDark={isDark} value={fields.dataType} onChange={() => {}} disabled />}
          </RecordField>
          <RecordField isDark={isDark} label="Status" apiName="IsActive">
            <RecordToggle isDark={isDark} value={fields.isActive} options={[{ label: "Active", value: true }, { label: "Inactive", value: false }]} onChange={v => setField("isActive", v)} />
          </RecordField>
          <RecordField isDark={isDark} label="API Name" apiName="DeveloperName" help={false}>
            <RecordInput isDark={isDark} value={original.apiName ?? "—"} onChange={() => {}} disabled mono />
          </RecordField>
          {!original.isPicklist && original.defaultValueEditable && (
            <RecordField isDark={isDark} label="Default Value" apiName="DefaultValue">
              {(fields.dataType ?? "").toLowerCase() === "checkbox"
                ? <RecordSelect isDark={isDark} value={fields.defaultValue} onChange={v => setField("defaultValue", v)} placeholder="— none —" options={["true", "false"]} />
                : <RecordInput isDark={isDark} value={fields.defaultValue} onChange={v => setField("defaultValue", v)} />}
            </RecordField>
          )}
          <RecordField isDark={isDark} label="Description" apiName="Description" span={2}>
            <RecordTextarea isDark={isDark} value={fields.description} onChange={v => setField("description", v)} rows={2} />
          </RecordField>
        </RecordSection>

        {original.isPicklist && (
          <RecordSection isDark={isDark} icon="list" index={1} columns={0}
            label={`Picklist Values (${values.filter(v => v.status !== "pendingRemove").length})`}
            description={original.picklistSharedCount > 1 ? <span style={{ color: "#F59E0B" }}>This picklist is shared by {original.picklistSharedCount} attributes — changing its values changes them for all of them.</span> : undefined}>
            <div className="flex gap-2" style={{ marginBottom: addValueError ? 6 : 12 }}>
              <div className="flex-1">
                <RecordInput isDark={isDark} value={newValueText} placeholder="New picklist value…"
                  onChange={v => { setNewValueText(v); if (addValueError) setAddValueError(null); }}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddValue(); } }} />
              </div>
              <RecordOutlineButton isDark={isDark} icon="plus" label="Add Value" onClick={handleAddValue} disabled={!newValueText.trim()} />
            </div>
            {addValueError && <p className="text-[11px] mb-3" style={{ color: c.error }}>{addValueError}</p>}

            {confirmRemove && (
              <div className="mb-3">
                <RecordNotice isDark={isDark} tone="error" action={<>
                  <RecordGhostButton isDark={isDark} small label="Cancel" onClick={() => setConfirmRemove(null)} />
                  <button onClick={handleConfirmRemove} className="text-[11px] font-bold px-3 py-1.5 rounded-lg" style={{ border: "none", background: "#FF4066", color: "white", cursor: "pointer" }}>Remove Value</button>
                </>}>
                  Remove &quot;{confirmRemove.displayValue}&quot; from this attribute?
                </RecordNotice>
              </div>
            )}

            <div className="rounded-lg overflow-hidden" style={{ border: c.cardBorder }}>
              <div className="text-[10.5px] font-semibold" style={{ display: "grid", gridTemplateColumns: "0.5fr 2fr 0.9fr", padding: "8px 14px", background: c.stripBg, color: c.label }}>
                <span>Seq</span><span>Display Value</span><span>Actions</span>
              </div>
              {values.length === 0 && <div className="text-[12px]" style={{ padding: 16, color: c.dim }}>No picklist values yet.</div>}
              {values.map((v, i) => {
                const removed = v.status === "pendingRemove";
                return (
                  <div key={v.id} className="text-[12px]" style={{ display: "grid", gridTemplateColumns: "0.5fr 2fr 0.9fr", padding: "8px 14px", borderTop: i > 0 ? c.stripBorder : undefined, color: c.text, alignItems: "center", opacity: removed ? 0.55 : 1 }}>
                    <span className="font-mono" style={{ color: c.dim }}>{v.sequence}</span>
                    {removed
                      ? <span style={{ fontWeight: 600, textDecoration: "line-through" }}>{v.displayValue}</span>
                      : <RecordInput isDark={isDark} value={v.editedDisplayValue} onChange={text => handleRenameValue(v.id, text)} style={{ padding: "6px 10px", fontWeight: v.status === "pendingAdd" ? 700 : 500 }} />}
                    <span className="flex items-center gap-2 pl-2">
                      {v.status === "pendingAdd" && <span style={{ fontSize: 9, color: "#22C55E" }}>NEW</span>}
                      {removed
                        ? <button onClick={() => handleUndoRemove(v.id)} className="text-[11px] font-semibold" style={{ color: isDark ? "#00D4FF" : "#0047AB", background: "transparent", border: "none", cursor: "pointer" }}>Undo</button>
                        : <button onClick={() => setConfirmRemove(v)} title="Remove Value" style={{ color: "#FF4066", background: "transparent", border: "none", cursor: "pointer" }}><Ic n="x" s={13} /></button>}
                    </span>
                  </div>
                );
              })}
            </div>
          </RecordSection>
        )}

        {configs.length > 0 && original.productConfigFields.length > 0 && (
          <RecordSection isDark={isDark} icon="package" index={2} columns={0} label={`Product Configuration (${configs.length})`}
            description="The value/range this attribute has on each product it's assigned to (Product Attribute Definition).">
            {(() => {
              const keys = CONFIG_KEYS.filter(k => original.productConfigFields.includes(CONFIG_FIELD[k]) && (k === "defaultValue" || ["number", "currency", "percent"].includes((original.dataType ?? "").toLowerCase())));
              const cols = `1.6fr ${keys.map(() => "1fr").join(" ")}`;
              return (
                <div className="rounded-lg overflow-hidden" style={{ border: c.cardBorder }}>
                  <div className="text-[10.5px] font-semibold" style={{ display: "grid", gridTemplateColumns: cols, gap: 8, padding: "8px 14px", background: c.stripBg, color: c.label }}>
                    <span>Product</span>{keys.map(k => <span key={k}>{CONFIG_LABEL[k]}</span>)}
                  </div>
                  {configs.map((cfg, i) => (
                    <div key={cfg.id} className="text-[12px]" style={{ display: "grid", gridTemplateColumns: cols, gap: 8, padding: "8px 14px", borderTop: i > 0 ? c.stripBorder : undefined, alignItems: "center", color: c.text }}>
                      <span style={{ fontWeight: 600 }}>{cfg.productName ?? cfg.id}</span>
                      {keys.map(k => (
                        <RecordInput key={k} isDark={isDark} value={cfg[k]} style={{ padding: "6px 8px" }}
                          onChange={val => setConfigs(prev => prev.map(x => x.id === cfg.id ? { ...x, [k]: val } : x))} />
                      ))}
                    </div>
                  ))}
                </div>
              );
            })()}
          </RecordSection>
        )}

        {dirty && (
          <RecordSection isDark={isDark} icon="activity" index={3} columns={0} label="Attribute Changes"
            right={<button onClick={() => setShowChangesPanel(v => !v)} className="text-[10.5px] font-semibold flex items-center gap-1" style={{ color: isDark ? "#00D4FF" : "#0047AB", background: "transparent", border: "none", cursor: "pointer" }}>
              <Ic n={showChangesPanel ? "chevron-down" : "chevron-right"} s={12} />{showChangesPanel ? "Hide" : "Show"}
            </button>}>
            {showChangesPanel ? (
              <div className="text-[12px] flex flex-col gap-2" style={{ color: c.text }}>
                {changes.modified.length > 0 && <div><span style={{ color: c.dim, fontWeight: 700 }}>Modified:</span> {changes.modified.map(m => <span key={m} style={{ marginLeft: 6, color: "#F59E0B" }}>• {m}</span>)}</div>}
                {changes.renamed.length > 0 && <div><span style={{ color: c.dim, fontWeight: 700 }}>Renamed:</span> {changes.renamed.map(r => <span key={`${r.from}-${r.to}`} style={{ marginLeft: 6, color: "#1E90FF" }}>{r.from} → {r.to}</span>)}</div>}
                {changes.added.length > 0 && <div><span style={{ color: c.dim, fontWeight: 700 }}>Added:</span> {changes.added.map(a => <span key={a} style={{ marginLeft: 6, color: "#22C55E" }}>+ {a}</span>)}</div>}
                {changes.removed.length > 0 && <div><span style={{ color: c.dim, fontWeight: 700 }}>Removed:</span> {changes.removed.map(r => <span key={r} style={{ marginLeft: 6, color: "#FF4066" }}>− {r}</span>)}</div>}
              </div>
            ) : <p className="text-[11px]" style={{ color: c.dim }}>{changes.modified.length + changes.renamed.length + changes.added.length + changes.removed.length} pending change(s).</p>}
          </RecordSection>
        )}

        <JsonPreviewSection isDark={isDark} data={requestPreview} description="Only the changed fields are sent; Salesforce is re-read after saving." />
      </RecordFormBody>

      {confirmLeave && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: Z.dialog }}>
          <div style={{ width: 380, borderRadius: 14, background: t.surface, border: `1px solid ${t.border}`, padding: 20 }}>
            <p style={{ fontSize: 14, fontWeight: 700, color: t.heading, marginBottom: 8 }}>Unsaved Changes</p>
            <p style={{ fontSize: 12.5, color: t.dim, marginBottom: 16 }}>You have unsaved attribute changes. Are you sure you want to leave?</p>
            <div className="flex justify-end gap-2">
              <GhostButton label="Stay" isDark={isDark} onClick={() => setConfirmLeave(false)} />
              <button onClick={() => { setConfirmLeave(false); onCancel(); }} style={{ padding: "8px 16px", borderRadius: 9, border: "none", background: "#FF4066", color: "white", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                Discard Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </RecordFormShell>
  );
}
