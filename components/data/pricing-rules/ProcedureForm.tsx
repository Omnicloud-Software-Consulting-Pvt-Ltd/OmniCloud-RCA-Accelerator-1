"use client";

import ProductLookup, { type ProductLookupMatch } from "./ProductLookup";
import { RecordSection, RecordField, RecordInput, RecordTextarea, recordFormColors } from "@/components/forms/RecordForm";
import type { ProcedureFormData } from "@/lib/pricing-rules/types";

/**
 * §Reset — the Attribute-Based-only sections (Product Information / Base Price / Attribute Pricing
 * table / Deployment Validation Summary) have been removed along with the rest of that implementation.
 * This is now a plain shared shell — Procedure Details + a "not implemented yet" notice — used
 * identically by all four pricing types until a new implementation is built for one of them.
 * Laid out with the Record Form kit (same sections/fields as the CRM create form).
 */
export default function ProcedureForm({
  isDark,
  form,
  errors,
  onChange,
  onSelectProduct,
}: {
  isDark: boolean;
  form: ProcedureFormData;
  errors: Partial<Record<keyof ProcedureFormData, string>>;
  onChange: (field: keyof ProcedureFormData, value: string) => void;
  onSelectProduct?: (match: ProductLookupMatch) => void;
}) {
  const c = recordFormColors(isDark);

  return (
    <>
      <RecordSection isDark={isDark} icon="sliders" label="Procedure Details" index={0}>
        <RecordField isDark={isDark} label="Procedure Name" required error={errors.procedureName}>
          <RecordInput isDark={isDark} value={form.procedureName} onChange={v => onChange("procedureName", v)} placeholder="e.g. Widget Pro Pricing" />
        </RecordField>
        <RecordField isDark={isDark} label="API Name" hint="Optional — auto-generated from the Procedure Name if left blank.">
          <RecordInput isDark={isDark} value={form.apiName} onChange={v => onChange("apiName", v)} placeholder="e.g. Widget_Pro_Pricing" mono />
        </RecordField>
        <RecordField isDark={isDark} label="Product Name" required span={2} error={errors.productName}>
          <ProductLookup
            isDark={isDark}
            value={form.productName}
            onChange={value => onChange("productName", value)}
            onSelect={match => onSelectProduct?.(match)}
            placeholder="Search for a product…"
          />
        </RecordField>
        <RecordField isDark={isDark} label="Description" span={2}>
          <RecordTextarea isDark={isDark} value={form.description} onChange={v => onChange("description", v)} rows={3} />
        </RecordField>
      </RecordSection>

      <RecordSection isDark={isDark} icon="info" label="Pricing Configuration" index={1} columns={1}>
        <div style={{ fontSize: 12.5, color: c.dim }}>
          This pricing type&apos;s configuration builder isn&apos;t available yet in this build.
        </div>
      </RecordSection>
    </>
  );
}
