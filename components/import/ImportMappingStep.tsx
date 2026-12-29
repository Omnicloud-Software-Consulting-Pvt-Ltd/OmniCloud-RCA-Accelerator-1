"use client";

import type { ReactNode } from "react";
import { Ic, tokens, ErrorPanel, type ErrorPanelData } from "@/components/data/quotes/shared";
import { JsonPreviewSection, RecordGhostButton, RecordNotice, RecordPrimaryButton, RecordSection, recordFormColors, recordInputStyle } from "@/components/forms/RecordForm";
import type { ImportFieldDef, ColumnMappingSuggestion } from "@/lib/import/columnMapping";

const NONE_VALUE = "__none__";

/**
 * Shared bulk-import Column Mapping step — originally built for Products
 * (components/data/products/import/ImportMappingStep.tsx, which now
 * delegates here), generalized to take an arbitrary `fields` list so
 * Quotes/Contracts/Orders reuse the same mapping table/status UI instead of
 * a per-module copy. Module-specific extras (e.g. a "skip existing"
 * checkbox) render via the `extraOptions` slot.
 */
export default function ImportMappingStep<K extends string>({
  isDark, headers, sampleRow, fields, mapping, suggestions, validating, error, extraOptions, continueLabel = "Validate & Preview",
  onChangeMapping, onContinue, onBack,
}: {
  isDark: boolean;
  headers: string[];
  sampleRow: Record<string, string> | null;
  fields: ImportFieldDef<K>[];
  mapping: Record<K, string | null>;
  suggestions: ColumnMappingSuggestion<K>[];
  validating: boolean;
  error: ErrorPanelData | null;
  extraOptions?: ReactNode;
  continueLabel?: string;
  onChangeMapping: (header: string, field: K | null) => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const t = tokens(isDark);
  const suggestionByHeader = new Map(suggestions.map(s => [s.header, s]));
  const mappedFields = new Set(Object.values(mapping).filter(Boolean));

  const missingRequired = fields.filter(f => f.required && !mapping[f.key]);
  const ambiguousHeaders = suggestions.filter(s => s.ambiguous);

  const c = recordFormColors(isDark);
  const requiredFields = fields.filter(f => f.required);

  return (
    <div className="px-6 py-6">
      <div className="max-w-3xl mx-auto flex flex-col gap-6">
        {missingRequired.length > 0 && (
          <RecordNotice isDark={isDark} tone="error">
            Required field{missingRequired.length > 1 ? "s" : ""} not mapped: {missingRequired.map(f => f.label).join(", ")}. Choose a column for {missingRequired.length > 1 ? "each of these" : "this"} below before continuing.
          </RecordNotice>
        )}
        {ambiguousHeaders.length > 0 && (
          <RecordNotice isDark={isDark} tone="warn">
            Ambiguous column{ambiguousHeaders.length > 1 ? "s" : ""}: {ambiguousHeaders.map(a => `"${a.header}"`).join(", ")} matched more than one field — pick the correct mapping manually.
          </RecordNotice>
        )}

        <RecordSection
          isDark={isDark} icon="table" label="Column Mapping" columns={0}
          right={requiredFields.length > 0
            ? <span className="text-[10px] font-mono" style={{ color: isDark ? "rgba(0,212,255,0.6)" : "rgba(0,71,171,0.7)" }}>{requiredFields.length - missingRequired.length}/{requiredFields.length} required mapped</span>
            : undefined}
          description="Match each uploaded column to a Salesforce field, or leave it as Do not import. Fields marked * are required."
        >
          <div className="rounded-lg overflow-hidden" style={{ border: c.cardBorder }}>
            <div className="text-[10.5px] font-semibold" style={{ display: "grid", gridTemplateColumns: "1.4fr 1.2fr 1.6fr 0.6fr", gap: 0, padding: "8px 14px", background: c.stripBg, color: c.label }}>
              <span>Uploaded Column</span>
              <span>Sample Value</span>
              <span>Mapped To</span>
              <span style={{ textAlign: "center" }}>Status</span>
            </div>
            {headers.map(header => {
              const suggestion = suggestionByHeader.get(header);
              const mappedField = mapping && (Object.entries(mapping).find(([, v]) => v === header)?.[0] as K | undefined);
              const sample = sampleRow?.[header] ?? "";
              const isAmbiguous = suggestion?.ambiguous ?? false;
              const statusIcon = mappedField
                ? { n: "check-circle", color: "#22C55E" }
                : isAmbiguous
                  ? { n: "alert", color: t.warn }
                  : { n: "x", color: c.dim };

              return (
                <div key={header} style={{ display: "grid", gridTemplateColumns: "1.4fr 1.2fr 1.6fr 0.6fr", gap: 8, padding: "8px 14px", borderTop: c.stripBorder, alignItems: "center" }}>
                  <span className="text-[12px] font-semibold" style={{ color: c.text, overflow: "hidden", textOverflow: "ellipsis" }}>{header}</span>
                  <span className="text-[11px]" style={{ color: c.dim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sample || "—"}</span>
                  <select
                    value={mappedField ?? NONE_VALUE}
                    onChange={e => onChangeMapping(header, e.target.value === NONE_VALUE ? null : (e.target.value as K))}
                    style={{ ...recordInputStyle(isDark), padding: "6px 10px", fontSize: 12, cursor: "pointer" }}
                  >
                    <option value={NONE_VALUE}>— Do not import —</option>
                    {fields.map(f => (
                      <option key={f.key} value={f.key} disabled={mappedFields.has(f.key) && mappedField !== f.key}>
                        {f.label}{f.required ? " *" : ""}
                      </option>
                    ))}
                  </select>
                  <span style={{ textAlign: "center", color: statusIcon.color }}>
                    <Ic n={statusIcon.n} s={14} />
                  </span>
                </div>
              );
            })}
          </div>
        </RecordSection>

        {extraOptions && <div>{extraOptions}</div>}

        {error && <ErrorPanel isDark={isDark} error={error} />}

        <JsonPreviewSection isDark={isDark} title="JSON Preview — Column Mapping" data={{ mapping }} description="Salesforce field → uploaded column. This mapping is used to validate and create the records." />

        <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
          <RecordGhostButton isDark={isDark} label="Back" icon="arrow-left" onClick={onBack} disabled={validating} />
          <RecordPrimaryButton isDark={isDark} label={continueLabel} busy={validating} busyLabel="Validating…" disabled={missingRequired.length > 0} onClick={onContinue} />
        </div>
      </div>
    </div>
  );
}
