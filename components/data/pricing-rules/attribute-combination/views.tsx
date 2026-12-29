"use client";

import { useState } from "react";
import { tokens, Ic, PrimaryButton, Field, inputStyle, Spinner } from "../shared";
import { StatusBadge, Table, Note, money, adjustmentLabel, conditionLabel, api, selectStyle } from "./ui";
import type { ExpressionSet, LookupTable, PricingBreakdown, ValidationReport, ChangeSummary, CalculationMode } from "@/lib/pricing-rules/attribute-combination/types";
import { CALCULATION_MODE_LABELS } from "@/lib/pricing-rules/attribute-combination/types";
import { useAbpcApi } from "./apiBase";

export function ExpressionSetView({ es, isDark, procedureName, currency }: { es: ExpressionSet; isDark: boolean; procedureName: string; currency?: string | null }) {
  const t = tokens(isDark);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8, fontSize: 12.5, color: t.body }}>
        <div><b style={{ color: t.dim }}>Name</b><br />{es.name}</div>
        <div><b style={{ color: t.dim }}>Target product</b><br />{es.productName}</div>
        <div><b style={{ color: t.dim }}>Input attributes</b><br />{es.inputAttributes.map(i => i.name).join(", ") || "—"}{es.usesQuantity ? " + Quantity" : ""}</div>
        <div><b style={{ color: t.dim }}>Associated procedure</b><br />{procedureName}</div>
        <div><b style={{ color: t.dim }}>Validation</b><br /><StatusBadge status={es.validationStatus} isDark={isDark} /></div>
      </div>
      <div style={{ fontSize: 12, color: t.dim }}>{es.description}</div>
      <Table isDark={isDark} head={["Seq", "Step", "Expression", "Output", ""]} rows={es.steps.map(s => [
        String(s.sequence),
        s.kind === "lookup" ? <span key="k"><Ic n="table" s={12} /> {s.name}</span> : s.name,
        <code key="e" style={{ fontSize: 12, color: t.heading }}>{s.expressionText}</code>,
        s.kind === "expression" ? adjustmentLabel(s.output, currency) : "Row output from lookup table",
        s.kind === "expression" ? (
          <button key="b" onClick={() => setOpen(open === s.id ? null : s.id)} style={{ background: "none", border: "none", color: t.accent, cursor: "pointer", fontSize: 12 }}>{open === s.id ? "Hide" : "Details"}</button>
        ) : "",
      ])} />
      {es.steps.filter(s => s.kind === "expression" && s.id === open).map(s => s.kind === "expression" && (
        <div key={s.id} style={{ fontSize: 12, color: t.body, padding: 10, border: `1px dashed ${t.border}`, borderRadius: 10 }}>
          <div><b>Logic:</b> {s.logic}</div>
          <div><b>Conditions:</b> {s.conditions.map(conditionLabel).join(` ${s.logic} `)}</div>
          <div><b>Attribute Ids:</b> {s.conditions.filter(c => c.kind === "attribute").map(c => c.kind === "attribute" ? `${c.attributeName}: ${c.attributeDefinitionId ?? "matched by name"}` : "").join("; ") || "—"}</div>
        </div>
      ))}
    </div>
  );
}

export function LookupTablesView({ tables, isDark, currency }: { tables: LookupTable[]; isDark: boolean; currency?: string | null }) {
  const t = tokens(isDark);
  if (tables.length === 0) return <Note isDark={isDark}>No lookup table was needed. Every rule is a single comparison or a combination, so direct expressions are used. A lookup table is generated when one attribute has two or more single-value rules.</Note>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {tables.map(tb => (
        <div key={tb.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>{tb.name} <span style={{ fontWeight: 400, color: t.dim, fontSize: 11.5 }}>· version {tb.version} · {tb.rows.length} row(s)</span></div>
          <div style={{ fontSize: 12, color: t.dim }}>{tb.description}</div>
          <Table isDark={isDark} head={[...tb.inputAttributes.map(i => i.name), ...tb.outputColumns, "Seq"]} rows={tb.rows.map(r => [
            ...tb.inputAttributes.map(i => r.inputs[i.name]),
            r.output.direction === "charge" ? "Additional Charge" : "Discount",
            r.output.method === "percent" ? "Percent" : r.output.method === "override" ? "Override" : "Amount",
            r.output.method === "percent" ? `${r.output.value}%` : money(r.output.value, currency),
            String(r.sequence),
          ])} />
        </div>
      ))}
    </div>
  );
}

const AREA_LABEL: Record<string, string> = { attribute: "Attribute validation", expression: "Expression validation", lookup: "Lookup table validation", rule: "Pricing rule validation", dependency: "Dependency validation" };

export function ValidationView({ v, isDark }: { v: ValidationReport; isDark: boolean }) {
  const t = tokens(isDark);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {Object.entries(v.areas).map(([area, s]) => (
          <span key={area} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: t.body }}>{AREA_LABEL[area]} <StatusBadge status={s} isDark={isDark} /></span>
        ))}
      </div>
      {v.issues.map((i, k) => (
        <Note key={k} isDark={isDark} tone={i.severity === "error" ? "error" : "warn"}>
          {i.message}
          {i.availableValues && i.availableValues.length > 0 && <div style={{ color: t.dim, marginTop: 3 }}>Available: {i.availableValues.join(", ")}</div>}
        </Note>
      ))}
    </div>
  );
}

export function ChangeSummaryView({ s, isDark }: { s: ChangeSummary; isDark: boolean }) {
  const t = tokens(isDark);
  const block = (title: string, items: string[], color: string) => (
    <div style={{ minWidth: 200, flex: 1 }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, color, textTransform: "uppercase", letterSpacing: 0.3 }}>{title} ({items.length})</div>
      <ul style={{ margin: "4px 0 0", paddingLeft: 16, fontSize: 12, color: t.body }}>{items.length ? items.map((x, i) => <li key={i}>{x}</li>) : <li style={{ color: t.dim, listStyle: "none", marginLeft: -16 }}>None</li>}</ul>
    </div>
  );
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
      {block("Retained", s.retained, t.dim)}
      {block("Updated", s.updated.map(u => `${u.label} (was ${u.from}, now ${u.to})`), t.warn)}
      {block("Added", s.added, "#10B981")}
      {block("Removed", s.removed, t.error)}
      {block("Conflicts resolved", s.conflictsResolved, t.accent)}
    </div>
  );
}

export function BreakdownTable({ b, isDark, currency }: { b: PricingBreakdown; isDark: boolean; currency?: string | null }) {
  const t = tokens(isDark);
  const rows: React.ReactNode[][] = [["Base price (List Price)", "", money(b.basePrice, currency)]];
  for (const c of b.components) {
    rows.push([
      <span key="l">{c.lookupTableName ? `${c.lookupTableName}: ` : ""}{c.expressionText} <span style={{ color: t.dim }}>· {adjustmentLabel(c.adjustment, currency)}{c.adjustment.method === "percent" && c.applied ? ` of ${money(c.basis, currency)}` : ""}</span></span>,
      c.applied ? `Seq ${c.sequence}` : <span key="s" style={{ color: t.warn }}>{c.skippedReason}</span>,
      c.applied ? <span key="a" style={{ color: c.amount < 0 ? "#10B981" : t.heading }}>{c.amount >= 0 ? "+" : "−"}{money(Math.abs(c.amount), currency)}</span> : "—",
    ]);
  }
  if (b.components.length === 0) rows.push([<span key="n" style={{ color: t.dim }}>No rule matches this line&apos;s attributes</span>, "", money(0, currency)]);
  rows.push([<b key="a">Adjusted unit price</b>, "", <b key="v">{money(b.adjustedUnitPrice, currency)}</b>]);
  if (b.lineDiscountPercent) rows.push([`Line discount (existing, ${b.lineDiscountPercent}%)`, "", `−${money(b.lineDiscountAmount, currency)}`]);
  rows.push([<b key="f">Final unit price</b>, "", <b key="fv" style={{ color: t.accent }}>{money(b.finalUnitPrice, currency)}</b>]);
  rows.push([`Line total (× ${b.quantity})`, "", money(b.finalTotalPrice, currency)]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <Table isDark={isDark} head={["Pricing component", "Applied", "Amount"]} rows={rows} />
      <div style={{ fontSize: 11.5, color: t.dim }}>Calculation: {CALCULATION_MODE_LABELS[b.calculationMode as CalculationMode]}</div>
      {b.errors.map((e, i) => <Note key={i} isDark={isDark} tone="error">{e}</Note>)}
    </div>
  );
}

/** What-if pricing with a saved version: pick attribute values, quantity, and base price. Nothing is written. */
export function Simulator({ isDark, procedureId, version, attributes, basePrice, currency }: {
  isDark: boolean; procedureId: string; version?: number; attributes: { name: string; values: string[] }[]; basePrice: number | null; currency?: string | null;
}) {
  const t = tokens(isDark);
  const { base: apiBase } = useAbpcApi();
  const [values, setValues] = useState<Record<string, string>>({});
  const [qty, setQty] = useState("1");
  const [base, setBase] = useState(basePrice !== null ? String(basePrice) : "");
  const [result, setResult] = useState<PricingBreakdown | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ breakdown: PricingBreakdown }>(`${apiBase}/simulate`, { body: { procedureId, version, attributes: values, quantity: Number(qty) || 0, basePrice: Number(base) || 0 } });
      setResult(r.breakdown);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
        {attributes.map(a => (
          <Field key={a.name} label={a.name} isDark={isDark}>
            {a.values.length ? (
              <select value={values[a.name] ?? ""} onChange={e => setValues(v => ({ ...v, [a.name]: e.target.value }))} style={selectStyle(isDark)}>
                <option value="">(not set)</option>
                {a.values.map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            ) : <input value={values[a.name] ?? ""} onChange={e => setValues(v => ({ ...v, [a.name]: e.target.value }))} style={inputStyle(t)} />}
          </Field>
        ))}
        <Field label="Quantity" isDark={isDark}><input type="number" min={0} value={qty} onChange={e => setQty(e.target.value)} style={inputStyle(t)} /></Field>
        <Field label="Base unit price" isDark={isDark}><input type="number" min={0} value={base} onChange={e => setBase(e.target.value)} style={inputStyle(t)} /></Field>
      </div>
      <div><PrimaryButton label={busy ? "Calculating…" : "Calculate"} icon="activity" isDark={isDark} onClick={run} disabled={busy} /> {busy && <Spinner isDark={isDark} size={14} />}</div>
      {err && <Note isDark={isDark} tone="error">{err}</Note>}
      {result && <BreakdownTable b={result} isDark={isDark} currency={currency} />}
    </div>
  );
}
