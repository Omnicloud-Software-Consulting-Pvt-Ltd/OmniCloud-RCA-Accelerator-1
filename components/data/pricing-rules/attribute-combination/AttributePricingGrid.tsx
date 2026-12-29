"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, inputStyle } from "../shared";
import { Note, selectStyle } from "./ui";
import type { RuleIntent } from "@/lib/pricing-rules/attribute-combination/validate";

export interface GridAttribute { name: string; label: string; values: string[] }
type Action = "none" | "increase" | "decrease" | "override";
interface Cell { action: Action; method: "percent" | "amount"; value: string }

const blank: Cell = { action: "none", method: "percent", value: "" };
const ACTION_LABEL: Record<Action, string> = { none: "No change", increase: "Increase", decrease: "Decrease", override: "Override price" };

/**
 * Lists a product's attributes and their real values, and lets the user price any value: increase or decrease by a percent
 * or an amount, or override the price. Each priced value becomes one rule (the same shape the prompt interpreter produces),
 * so it goes through the same validation as prompt rules.
 */
export default function AttributePricingGrid({ isDark, attributes, title, intro, currencyLabel, submitLabel, cancelLabel, onSubmit, onCancel }: {
  isDark: boolean;
  attributes: GridAttribute[];
  title: string;
  intro: string;
  currencyLabel: string;
  submitLabel: string;
  cancelLabel: string;
  onSubmit: (intents: RuleIntent[]) => void;
  onCancel: () => void;
}) {
  const t = tokens(isDark);
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const key = (a: GridAttribute, v: string) => `${a.name}\u0000${v}`;
  const get = (a: GridAttribute, v: string) => cells[key(a, v)] ?? blank;
  const set = (a: GridAttribute, v: string, patch: Partial<Cell>) => setCells(c => ({ ...c, [key(a, v)]: { ...get(a, v), ...patch } }));

  const chosen = attributes.flatMap(a => a.values.map(v => ({ a, v, c: get(a, v) }))).filter(x => x.c.action !== "none");
  const invalid = chosen.filter(x => !(Number(x.c.value) > 0) || (x.c.action === "decrease" && x.c.method === "percent" && Number(x.c.value) > 100));

  const submit = () => {
    // Stable ids from the attribute and value (one rule per value), in the characters rule ids allow.
    const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 27);
    onSubmit(chosen.map(({ a, v, c }) => {
      const value = Number(c.value);
      const adjustment: RuleIntent["adjustment"] = c.action === "override"
        ? { direction: "charge", method: "override", value }
        : { direction: c.action === "decrease" ? "discount" : "charge", method: c.method, value };
      const text = c.action === "override" ? `override the price to ${currencyLabel}${value}` : `${c.action} by ${c.method === "percent" ? `${value}%` : `${currencyLabel}${value}`}`;
      return { id: `grid_${slug(a.name)}_${slug(v)}`, logic: "AND", conditions: [{ kind: "attribute", attribute: a.name, operator: "eq", values: [v] }], adjustment, action: "set", sourceText: `${a.label} is ${v}: ${text}`, problems: [] };
    }));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>{title}</div>
      <div style={{ fontSize: 12.5, color: t.body }}>{intro}</div>
      {attributes.map(a => (
        <div key={a.name} style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading }}>{a.label}</div>
          {a.values.map(v => {
            const c = get(a, v);
            return (
              <div key={v} style={{ display: "grid", gridTemplateColumns: "minmax(140px, 1.4fr) minmax(120px, 1fr) minmax(110px, 1fr) minmax(90px, 0.8fr)", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 12.5, color: t.body }}>{v}</span>
                <select value={c.action} onChange={e => set(a, v, { action: e.target.value as Action })} style={selectStyle(isDark)} aria-label={`${a.label} ${v} adjustment`}>
                  {(Object.keys(ACTION_LABEL) as Action[]).map(k => <option key={k} value={k}>{ACTION_LABEL[k]}</option>)}
                </select>
                {c.action === "increase" || c.action === "decrease" ? (
                  <select value={c.method} onChange={e => set(a, v, { method: e.target.value as "percent" | "amount" })} style={selectStyle(isDark)} aria-label={`${a.label} ${v} type`}>
                    <option value="percent">Percentage (%)</option>
                    <option value="amount">Amount ({currencyLabel || "fixed"})</option>
                  </select>
                ) : <span style={{ fontSize: 11.5, color: t.dim }}>{c.action === "override" ? `New price (${currencyLabel || "amount"})` : ""}</span>}
                {c.action !== "none" ? (
                  <input type="number" min="0" step="any" value={c.value} onChange={e => set(a, v, { value: e.target.value })} placeholder={c.action === "override" ? "Price" : c.method === "percent" ? "%" : "Amount"} style={inputStyle(t)} aria-label={`${a.label} ${v} value`} />
                ) : <span />}
              </div>
            );
          })}
        </div>
      ))}
      {invalid.length > 0 && <Note isDark={isDark} tone="warn">Enter a value greater than 0 for: {invalid.map(x => `${x.a.label} ${x.v}`).join(", ")}{invalid.some(x => x.c.action === "decrease" && x.c.method === "percent") ? " (a decrease can't be more than 100%)" : ""}.</Note>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <PrimaryButton label={`${submitLabel}${chosen.length ? ` (${chosen.length} rule${chosen.length === 1 ? "" : "s"})` : ""}`} icon="check" isDark={isDark} disabled={chosen.length === 0 || invalid.length > 0} onClick={submit} />
        <GhostButton label={cancelLabel} icon="x" isDark={isDark} onClick={onCancel} />
      </div>
    </div>
  );
}
