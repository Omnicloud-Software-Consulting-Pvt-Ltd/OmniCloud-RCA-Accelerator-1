"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, inputStyle } from "../shared";
import { Note, StatusBadge, Table, adjustmentLabel, conditionLabel, selectStyle } from "./ui";
import AttributePricingGrid, { type GridAttribute } from "./AttributePricingGrid";
import { adjustmentText, conditionSignature, expressionText, sameAdjustment } from "@/lib/pricing-rules/attribute-combination/expression";
import { editableRules, type RequestedRule } from "@/lib/pricing-rules/attribute-combination/existing";
import type { RuleIntent } from "@/lib/pricing-rules/attribute-combination/validate";
import type { Adjustment, Condition, LogicOperator, RuleSpec } from "@/lib/pricing-rules/attribute-combination/types";

type Action = "increase" | "decrease" | "override" | "remove";
type Origin = "existing" | "prompt-change" | "prompt-new" | "added";
interface Row {
  key: string;
  id: string;
  origin: Origin;
  base: RuleSpec | null;
  logic: LogicOperator;
  conditions: Condition[];
  action: Action;
  method: "percent" | "amount";
  value: string;
  sequence: number;
  sourceText: string | null;
}

const ACTION_LABEL: Record<Action, string> = { increase: "Increase", decrease: "Decrease", override: "Override price", remove: "Remove" };

function fromAdjustment(a: Adjustment): Pick<Row, "action" | "method" | "value"> {
  if (a.method === "override") return { action: "override", method: "amount", value: String(a.value) };
  return { action: a.direction === "discount" ? "decrease" : "increase", method: a.method, value: String(a.value) };
}
function toAdjustment(r: Row): Adjustment | null {
  const value = Number(r.value);
  if (r.action === "remove" || !(value > 0)) return null;
  if (r.action === "override") return { direction: "charge", method: "override", value };
  return { direction: r.action === "decrease" ? "discount" : "charge", method: r.method, value };
}

/** Existing rules, with the prompt's changes laid over them (see editableRules). */
function initialRows(base: RuleSpec[], requested: RequestedRule[]): Row[] {
  return editableRules(base, requested).map(({ origin, base: b, rule }) => ({
    key: b ? b.id : `p_${rule.id}`, id: rule.id, origin, base: b, logic: rule.logic, conditions: structuredClone(rule.conditions),
    ...fromAdjustment(rule.adjustment), sequence: rule.sequence, sourceText: rule.sourceText,
  }));
}

/**
 * Shows a product's existing attribute adjustments and lets the user edit each one (adjustment, type, value and the
 * attribute values it matches), remove it, replace them all, or add pricing for more values. The result is the rule
 * list for the next version; it still goes through generation, validation, review and a separate activation.
 */
export default function ExistingAdjustmentsEditor({ isDark, sourceLabel, baseRules, requested, attributes, currency, currencyLabel, submitLabel, onSubmit, onCancel, busy }: {
  isDark: boolean;
  sourceLabel: string;
  baseRules: RuleSpec[];
  requested: RequestedRule[];
  attributes: GridAttribute[];
  currency: string | null;
  currencyLabel: string;
  submitLabel: string;
  onSubmit: (rules: RuleSpec[]) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const t = tokens(isDark);
  const [rows, setRows] = useState<Row[]>(() => initialRows(baseRules, requested));
  const [adding, setAdding] = useState(false);
  const patch = (key: string, p: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...p } : r)));
  const setConditionValue = (key: string, idx: number, v: string) => setRows(rs => rs.map(r => r.key !== key ? r : { ...r, conditions: r.conditions.map((c, i) => (i === idx && c.kind === "attribute" ? { ...c, values: [v] } : c)) }));

  const status = (r: Row): { label: string; tone: "Validated" | "Requires Attention" | "Generated" | "Failed" } => {
    if (r.action === "remove") return r.base ? { label: "Removed", tone: "Failed" } : { label: "Not added", tone: "Failed" };
    if (!r.base) return { label: r.origin === "prompt-new" ? "New (from prompt)" : "New", tone: "Generated" };
    const adj = toAdjustment(r);
    const changed = !adj || !sameAdjustment(adj, r.base.adjustment) || conditionSignature(r.logic, r.conditions) !== conditionSignature(r.base.logic, r.base.conditions);
    return changed ? { label: r.origin === "prompt-change" ? "Changed by prompt" : "Changed", tone: "Requires Attention" } : { label: "Unchanged", tone: "Validated" };
  };

  const active = rows.filter(r => r.action !== "remove");
  const bad = active.filter(r => !toAdjustment(r) || (r.action === "decrease" && r.method === "percent" && Number(r.value) > 100));
  const sigs = new Map<string, number>();
  for (const r of active) { const s = conditionSignature(r.logic, r.conditions); sigs.set(s, (sigs.get(s) ?? 0) + 1); }
  const dupes = [...sigs.entries()].filter(([, n]) => n > 1).length;
  const counts = rows.reduce((acc, r) => { const s = status(r).label; if (s.startsWith("Changed")) acc.changed++; else if (s === "Removed") acc.removed++; else if (s.startsWith("New")) acc.added++; else if (s === "Unchanged") acc.kept++; return acc; }, { changed: 0, removed: 0, added: 0, kept: 0 });

  const addFromGrid = (intents: RuleIntent[]) => {
    setRows(rs => {
      let seq = Math.max(0, ...rs.map(r => r.sequence));
      const taken = new Set(rs.map(r => r.id));
      const added = intents.map(it => {
        let id = it.id; for (let n = 2; taken.has(id); n++) id = `${it.id.slice(0, 60)}_${n}`;
        taken.add(id); seq += 10;
        const conditions: Condition[] = it.conditions.flatMap(c => c.kind === "attribute" ? [{ kind: "attribute" as const, attributeName: c.attribute, attributeDefinitionId: null, operator: "eq" as const, values: c.values }] : []);
        const adj = it.adjustment.method === "override" ? { action: "override" as const, method: "amount" as const } : { action: (it.adjustment.direction === "discount" ? "decrease" : "increase") as Action, method: (it.adjustment.method ?? "percent") as "percent" | "amount" };
        return { key: `a_${id}`, id, origin: "added" as const, base: null, logic: "AND" as const, conditions, ...adj, value: String(it.adjustment.value ?? ""), sequence: seq, sourceText: it.sourceText };
      });
      return [...rs, ...added];
    });
    setAdding(false);
  };

  const submit = () => onSubmit(active.map(r => {
    const adjustment = toAdjustment(r)!;
    return { id: r.id, sequence: r.sequence, logic: r.logic, conditions: r.conditions, adjustment, sourceText: r.sourceText, label: `${expressionText(r.logic, r.conditions)} → ${adjustmentText(adjustment)}` };
  }));

  const valueSelect = (r: Row, c: Condition, idx: number) => {
    if (c.kind !== "attribute" || c.operator !== "eq") return <span key={idx}>{conditionLabel(c)}</span>;
    const attr = attributes.find(a => a.name.toLowerCase() === c.attributeName.toLowerCase());
    if (!attr || attr.values.length === 0) return <span key={idx}>{conditionLabel(c)}</span>;
    const opts = attr.values.includes(c.values[0]) ? attr.values : [c.values[0], ...attr.values];
    return (
      <span key={idx} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
        {attr.label} =
        <select value={c.values[0]} disabled={r.action === "remove"} onChange={e => setConditionValue(r.key, idx, e.target.value)} style={selectStyle(isDark)} aria-label={`${attr.label} value`}>
          {opts.map(v => <option key={v} value={v}>{v}</option>)}
        </select>
      </span>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 12.5, color: t.body }}>Editing <b style={{ color: t.heading }}>{sourceLabel}</b>. Change any adjustment, type, value or the attribute value it applies to, or set it to Remove. Saving creates a new version; the current version keeps running until you activate the new one.</div>
      <Table isDark={isDark} head={["Applies when", "Currently", "Adjustment", "Type", "Value", "Status"]} rows={rows.map(r => {
        const st = status(r);
        return [
          <span key="c" style={{ display: "inline-flex", flexWrap: "wrap", gap: 6, alignItems: "center", opacity: r.action === "remove" ? 0.55 : 1 }}>
            {r.conditions.map((c, i) => <span key={i} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>{i > 0 && <b style={{ fontSize: 11 }}>{r.logic}</b>}{valueSelect(r, c, i)}</span>)}
          </span>,
          r.base ? adjustmentLabel(r.base.adjustment, currency) : "—",
          <select key="a" value={r.action} onChange={e => patch(r.key, { action: e.target.value as Action })} style={selectStyle(isDark)} aria-label="Adjustment">
            {(Object.keys(ACTION_LABEL) as Action[]).map(k => <option key={k} value={k}>{k === "remove" && !r.base ? "Don't add" : ACTION_LABEL[k]}</option>)}
          </select>,
          r.action === "increase" || r.action === "decrease"
            ? <select key="m" value={r.method} onChange={e => patch(r.key, { method: e.target.value as "percent" | "amount" })} style={selectStyle(isDark)} aria-label="Type"><option value="percent">Percentage (%)</option><option value="amount">Amount ({currencyLabel || "fixed"})</option></select>
            : <span key="m" style={{ fontSize: 11.5, color: t.dim }}>{r.action === "override" ? `New price (${currencyLabel || "amount"})` : "—"}</span>,
          r.action === "remove" ? "—" : <input key="v" type="number" min="0" step="any" value={r.value} onChange={e => patch(r.key, { value: e.target.value })} style={{ ...inputStyle(t), width: 100 }} aria-label="Value" />,
          <StatusBadge key="s" status={st.tone} label={st.label} isDark={isDark} />,
        ];
      })} />
      <div style={{ fontSize: 12, color: t.dim }}>{counts.kept} unchanged · {counts.changed} changed · {counts.removed} removed · {counts.added} new</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <GhostButton label="Add pricing for more values" icon="plus" isDark={isDark} onClick={() => setAdding(a => !a)} />
        <GhostButton label="Replace all existing" icon="refresh" isDark={isDark} onClick={() => { setRows(rs => rs.filter(r => r.base).map(r => ({ ...r, action: "remove" }))); setAdding(true); }} />
        <GhostButton label="Undo all edits" icon="x" isDark={isDark} onClick={() => { setRows(initialRows(baseRules, requested)); setAdding(false); }} />
      </div>
      {adding && (
        <div style={{ border: `1px dashed ${t.border}`, borderRadius: 10, padding: 10 }}>
          <AttributePricingGrid isDark={isDark} attributes={attributes} currencyLabel={currencyLabel} title="Add pricing" intro="Choose Increase, Decrease or Override price for the values to add. Each becomes a new rule in the list above." submitLabel="Add to the list" cancelLabel="Close" onSubmit={addFromGrid} onCancel={() => setAdding(false)} />
        </div>
      )}
      {bad.length > 0 && <Note isDark={isDark} tone="warn">Enter a value greater than 0 for every rule that isn&apos;t removed (a percentage decrease can&apos;t be more than 100%).</Note>}
      {dupes > 0 && <Note isDark={isDark} tone="warn">{dupes} attribute combination{dupes === 1 ? " is" : "s are"} priced more than once. Remove or change the duplicate rows.</Note>}
      {active.length === 0 && <Note isDark={isDark} tone="warn">Every rule is removed. Add pricing for at least one value, or cancel.</Note>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <PrimaryButton label={submitLabel} icon="check" isDark={isDark} disabled={busy || bad.length > 0 || dupes > 0 || active.length === 0} onClick={submit} />
        <GhostButton label="Cancel" icon="x" isDark={isDark} onClick={onCancel} />
      </div>
    </div>
  );
}
