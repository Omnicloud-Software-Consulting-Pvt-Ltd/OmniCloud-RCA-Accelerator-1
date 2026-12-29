"use client";

import { useState, type ReactNode } from "react";
import ProductLookup from "../ProductLookup";
import { RecordGhostButton, RecordInput, RecordSelect, recordFormColors } from "@/components/forms/RecordForm";
import {
  NATIVE_TECHNIQUES, ROW_KINDS, SELLING_MODEL_TYPES, QTY_OPERATORS,
  type AttributeValueRule, type Band, type BundleComponentRule, type CustomOperation, type Operation, type RowKind, type Scope, type SellingModelType,
} from "@/lib/pricing-rules/unified/model";

/**
 * Editable pricing rules of a unified requirement (what the AI read from the prompt): per technique, the products and
 * their bands / attribute prices / component adjustments / formulas / discounts, with "Add product" to add more.
 * Works on a draft of the requirement's operations; "Apply changes" hands the draft back, and the caller re-checks it
 * against the org (no AI) so the preview and Create use exactly what is shown here.
 */

type Group = "volume" | "tier" | "attribute" | "bundle" | "formula" | "amountDiscount" | "percentDiscount" | "manualDiscount";
const GROUPS: { id: Group; label: string; add: string | null; hint: string }[] = [
  { id: "volume", label: NATIVE_TECHNIQUES.volume.label, add: "Add product", hint: "The whole line gets the band its quantity falls in." },
  { id: "tier", label: NATIVE_TECHNIQUES.tier.label, add: "Add product", hint: "Each unit is priced by the band it falls in." },
  { id: "attribute", label: NATIVE_TECHNIQUES.attribute.label, add: "Add product", hint: "Prices for attribute values of one product." },
  { id: "bundle", label: NATIVE_TECHNIQUES.bundle.label, add: "Add bundle", hint: "Adjustments for components inside one bundle." },
  { id: "formula", label: "Formula-based pricing", add: "Add product", hint: "Sets Net Unit Price with a formula." },
  { id: "amountDiscount", label: "Amount discount", add: "Add product", hint: "A fixed amount off." },
  { id: "percentDiscount", label: "Custom discount (%)", add: "Add product", hint: "A percentage off." },
  { id: "manualDiscount", label: NATIVE_TECHNIQUES.manualDiscount.label, add: null, hint: "Lets reps type a discount on each quote line." },
];

const groupOf = (o: Operation): Group | null =>
  o.type === "native"
    ? o.technique === "manualDiscount" ? "manualDiscount" : o.rows ? o.technique : null
    : o.op.kind;

const KIND_LABEL: Record<RowKind, string> = { Percentage: "% off", Amount: "Amount off", Override: "Exact price" };
const KIND_OPTIONS = ROW_KINDS.map(k => ({ value: k, label: KIND_LABEL[k] }));
const ATTR_EFFECTS = [
  { value: "charge|amount", label: "Adds amount" }, { value: "charge|percent", label: "Adds %" },
  { value: "discount|amount", label: "Amount off" }, { value: "discount|percent", label: "% off" }, { value: "charge|override", label: "Exact price" },
];
const SM_LABEL: Record<SellingModelType, string> = { OneTime: "One time", TermDefined: "Term", Evergreen: "Evergreen" };
const emptyScope = (names: string[] = []): Scope => ({ productNames: names, excludeProductNames: [], productFields: [], sellingModelTypes: [], quantity: null });
const newId = () => `edit-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const numStr = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "" : String(n));
const toNum = (v: string) => (v.trim() === "" ? Number.NaN : Number(v));

/** True when the draft differs from the operations last checked. */
export const rulesChanged = (draft: Operation[] | null, operations: Operation[]) => !!draft && JSON.stringify(draft) !== JSON.stringify(operations);

export default function RulesEditor({ isDark, operations, draft: draftIn, onDraft, busy, onApply }: {
  isDark: boolean; operations: Operation[]; draft: Operation[] | null; onDraft: (draft: Operation[] | null) => void; busy: boolean; onApply: (operations: Operation[]) => void;
}) {
  const c = recordFormColors(isDark);
  const draft = draftIn ?? operations;
  const setDraft = (fn: (d: Operation[]) => Operation[]) => onDraft(fn(draft));
  const [adding, setAdding] = useState<{ key: string; text: string } | null>(null);
  const dirty = rulesChanged(draftIn, operations);

  const update = (id: string, fn: (o: Operation) => Operation) => setDraft(d => d.map(o => (o.id === id ? fn(o) : o)));
  const remove = (id: string) => setDraft(d => d.filter(o => o.id !== id));
  const rowsOf = (o: Operation) => (o.type === "native" ? o.rows ?? {} : {});
  const setRows = (o: Operation, patch: Record<string, unknown>): Operation => (o.type === "native" ? { ...o, rows: { ...o.rows, ...patch } } : o);

  /** A new operation of this group for the picked product (or bundle), with editable starting values. */
  const newOperation = (g: Group, name: string): Operation | null => {
    const id = newId();
    // New bands copy the selling models an existing rule of the same technique uses (e.g. the term model for tier).
    const same = draft.find(o => o.type === "native" && o.technique === g && o.rows?.scope);
    const models = same?.type === "native" ? same.rows?.scope?.sellingModelTypes ?? [] : [];
    if (g === "volume" || g === "tier") return { id, type: "native", technique: g, description: "", name: `${name} ${g === "tier" ? "Tier" : "Volume"} Pricing`, rows: { scope: { ...emptyScope([name]), sellingModelTypes: models }, bands: [{ from: 1, to: null, kind: "Percentage", value: 0 }] } };
    if (g === "attribute") return { id, type: "native", technique: "attribute", description: "", name: `${name} Attribute Pricing`, rows: { attribute: { productName: name, rules: [{ conditions: [{ attribute: "", value: "" }], direction: "charge", method: "amount", value: 0 }] } } };
    if (g === "bundle") return { id, type: "native", technique: "bundle", description: "", name: `${name} Bundle Pricing`, rows: { bundle: { bundleName: name, components: [{ productName: "", parentName: null, kind: "Percentage", value: 0 }], whole: null } } };
    const op: CustomOperation = g === "formula" ? { kind: "formula", formula: "List Price" } : g === "amountDiscount" ? { kind: "amountDiscount", amount: 0, basis: "ListPrice" } : { kind: "percentDiscount", percent: 0, basis: "NetUnitPrice" };
    if (g === "formula" || g === "amountDiscount" || g === "percentDiscount") return { id, type: "custom", name: `${name} ${g === "formula" ? "Formula" : "Discount"}`, description: "", op, scope: emptyScope([name]) };
    return null;
  };

  /** Inline product search; `key` says what the picked name is added to. */
  const lookup = (key: string, onPick: (name: string) => void, placeholder = "Search products…") => adding?.key === key && (
    <div className="mt-2 flex items-center gap-2" style={{ maxWidth: 420 }}>
      <div className="flex-1">
        <ProductLookup isDark={isDark} value={adding.text} placeholder={placeholder}
          onChange={text => setAdding({ key, text })} onSelect={m => { onPick(m.name); setAdding(null); }} />
      </div>
      <RecordGhostButton isDark={isDark} small label="Cancel" icon="x" onClick={() => setAdding(null)} />
    </div>
  );
  const chips = (names: string[], onRemove: (n: string) => void) => names.map(n => (
    <span key={n} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] mr-1 mb-1" style={{ border: `1px solid ${c.dim}55`, color: c.text }}>
      {n}
      <button type="button" aria-label={`Remove ${n}`} onClick={() => onRemove(n)} style={{ background: "none", border: "none", color: c.dim, cursor: "pointer", padding: 0 }}>×</button>
    </span>
  ));
  const small = { width: 90 } as const;
  const cell = "px-1 py-1 align-top";
  const head = (labels: string[]) => <tr>{labels.map(l => <th key={l} className="px-1 py-1 text-left text-[10.5px] font-semibold uppercase" style={{ color: c.dim }}>{l}</th>)}</tr>;
  const removeBtn = (label: string, onClick: () => void) => <RecordGhostButton isDark={isDark} small label={label} icon="trash" onClick={onClick} />;
  const card = (o: Operation, title: ReactNode, body: ReactNode) => (
    <div key={o.id} className="rounded-lg p-3 mb-2" style={{ border: `1px solid ${c.dim}33` }}>
      <div className="flex items-center gap-2 mb-2">
        <div className="text-[12.5px] font-semibold flex-1" style={{ color: c.text }}>{title}</div>
        {removeBtn("Remove rule", () => remove(o.id))}
      </div>
      {body}
    </div>
  );

  const bandsEditor = (o: Operation) => {
    const r = rowsOf(o); const bands: Band[] = r.bands ?? []; const scope = r.scope ?? emptyScope();
    const setBands = (b: Band[]) => update(o.id, x => setRows(x, { bands: b }));
    const setBand = (i: number, patch: Partial<Band>) => setBands(bands.map((b, j) => (j === i ? { ...b, ...patch } : b)));
    const key = `${o.id}:products`;
    return card(o, o.type === "native" ? o.name || NATIVE_TECHNIQUES[o.technique].label : "", <>
      <div className="text-[11px] mb-1" style={{ color: c.dim }}>Products</div>
      <div className="flex flex-wrap items-center">
        {chips(scope.productNames, n => update(o.id, x => setRows(x, { scope: { ...scope, productNames: scope.productNames.filter(p => p !== n) } })))}
        {scope.productFields.map(f => <span key={f.field + f.value} className="text-[11.5px] mr-2" style={{ color: c.dim }}>{f.field} {f.operator === "notEquals" ? "≠" : "="} {f.value}</span>)}
        <RecordGhostButton isDark={isDark} small label="Add product" icon="plus" onClick={() => setAdding({ key, text: "" })} />
      </div>
      {lookup(key, name => update(o.id, x => setRows(x, { scope: { ...scope, productNames: [...new Set([...scope.productNames, name])] } })))}
      {scope.sellingModelTypes.length > 0 && <div className="text-[11px] mt-1" style={{ color: c.dim }}>Selling model: {scope.sellingModelTypes.map(t => SM_LABEL[t]).join(", ")}</div>}
      <table className="mt-2 w-full"><thead>{head(["From qty", "To qty (blank = and above)", "Adjustment", "Value", ""])}</thead><tbody>
        {bands.map((b, i) => (
          <tr key={i}>
            <td className={cell}><RecordInput isDark={isDark} type="number" min={1} value={numStr(b.from)} onChange={v => setBand(i, { from: toNum(v) })} style={small} /></td>
            <td className={cell}><RecordInput isDark={isDark} type="number" min={1} value={numStr(b.to)} onChange={v => setBand(i, { to: v.trim() === "" ? null : toNum(v) })} style={small} /></td>
            <td className={cell}><RecordSelect isDark={isDark} value={b.kind} options={KIND_OPTIONS} onChange={v => setBand(i, { kind: v as RowKind })} /></td>
            <td className={cell}><RecordInput isDark={isDark} type="number" min={0} value={numStr(b.value)} onChange={v => setBand(i, { value: toNum(v) })} style={small} /></td>
            <td className={cell}>{bands.length > 1 && removeBtn("Remove", () => setBands(bands.filter((_, j) => j !== i)))}</td>
          </tr>
        ))}
      </tbody></table>
      <RecordGhostButton isDark={isDark} small label="Add band" icon="plus" onClick={() => {
        const last = [...bands].sort((a, b) => a.from - b.from).at(-1);
        const from = last ? (last.to ?? last.from) + 1 : 1;
        setBands([...bands.map(b => (b === last && b.to === null ? { ...b, to: b.from } : b)), { from, to: null, kind: "Percentage", value: 0 }]);
      }} />
    </>);
  };

  const attributeEditor = (o: Operation) => {
    const a = rowsOf(o).attribute; if (!a) return null;
    const setRules = (rules: AttributeValueRule[]) => update(o.id, x => setRows(x, { attribute: { ...a, rules } }));
    const setRule = (i: number, patch: Partial<AttributeValueRule>) => setRules(a.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    return card(o, `${o.type === "native" ? o.name || "Attribute pricing" : ""} · ${a.productName}`, <>
      <table className="w-full"><thead>{head(["Attribute", "Value", "Effect", "Amount / %", ""])}</thead><tbody>
        {a.rules.map((r, i) => (
          <tr key={i}>
            <td className={cell}><RecordInput isDark={isDark} value={r.conditions.map(x => x.attribute).join(" + ")} placeholder="e.g. Size"
              onChange={v => setRule(i, { conditions: v.split("+").map((attr, k) => ({ attribute: attr.trim(), value: r.conditions[k]?.value ?? "" })) })} /></td>
            <td className={cell}><RecordInput isDark={isDark} value={r.conditions.map(x => x.value).join(" + ")} placeholder="e.g. Large"
              onChange={v => setRule(i, { conditions: v.split("+").map((val, k) => ({ attribute: r.conditions[k]?.attribute ?? "", value: val.trim() })) })} /></td>
            <td className={cell}><RecordSelect isDark={isDark} value={`${r.method === "override" ? "charge" : r.direction}|${r.method}`} options={ATTR_EFFECTS}
              onChange={v => { const [direction, method] = v.split("|"); setRule(i, { direction: direction as AttributeValueRule["direction"], method: method as AttributeValueRule["method"] }); }} /></td>
            <td className={cell}><RecordInput isDark={isDark} type="number" min={0} value={numStr(r.value)} onChange={v => setRule(i, { value: toNum(v) })} style={small} /></td>
            <td className={cell}>{a.rules.length > 1 && removeBtn("Remove", () => setRules(a.rules.filter((_, j) => j !== i)))}</td>
          </tr>
        ))}
      </tbody></table>
      <div className="text-[10.5px] mb-1" style={{ color: c.dim }}>For a combination, join attributes and values with “+” in the same order (e.g. Size + Color / Large + Red).</div>
      <RecordGhostButton isDark={isDark} small label="Add attribute price" icon="plus" onClick={() => setRules([...a.rules, { conditions: [{ attribute: "", value: "" }], direction: "charge", method: "amount", value: 0 }])} />
    </>);
  };

  const bundleEditor = (o: Operation) => {
    const b = rowsOf(o).bundle; if (!b) return null;
    const setComps = (components: BundleComponentRule[]) => update(o.id, x => setRows(x, { bundle: { ...b, components } }));
    const setComp = (i: number, patch: Partial<BundleComponentRule>) => setComps(b.components.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    const key = `${o.id}:component`;
    return card(o, `Bundle · ${b.bundleName}`, <>
      <table className="w-full"><thead>{head(["Component", "Inside sub-bundle (optional)", "Adjustment", "Value", ""])}</thead><tbody>
        {b.components.map((x, i) => (
          <tr key={i}>
            <td className={cell}><RecordInput isDark={isDark} value={x.productName} placeholder="Component product" onChange={v => setComp(i, { productName: v })} /></td>
            <td className={cell}><RecordInput isDark={isDark} value={x.parentName ?? ""} placeholder="(the bundle itself)" onChange={v => setComp(i, { parentName: v.trim() ? v : null })} /></td>
            <td className={cell}><RecordSelect isDark={isDark} value={x.kind} options={KIND_OPTIONS} onChange={v => setComp(i, { kind: v as RowKind })} /></td>
            <td className={cell}><RecordInput isDark={isDark} type="number" min={0} value={numStr(x.value)} onChange={v => setComp(i, { value: toNum(v) })} style={small} /></td>
            <td className={cell}>{b.components.length > 1 && removeBtn("Remove", () => setComps(b.components.filter((_, j) => j !== i)))}</td>
          </tr>
        ))}
      </tbody></table>
      {b.whole && <div className="text-[11.5px] mt-1" style={{ color: c.dim }}>Whole bundle: {KIND_LABEL[b.whole.kind]} {b.whole.value}</div>}
      <RecordGhostButton isDark={isDark} small label="Add component" icon="plus" onClick={() => setAdding({ key, text: "" })} />
      {lookup(key, name => setComps([...b.components.filter(x => x.productName.trim()), { productName: name, parentName: null, kind: "Percentage", value: 0 }]), "Search the component product…")}
    </>);
  };

  const customEditor = (o: Operation) => {
    if (o.type !== "custom") return null;
    const s = o.scope;
    const setScope = (patch: Partial<Scope>) => update(o.id, x => (x.type === "custom" ? { ...x, scope: { ...x.scope, ...patch } } : x));
    const setOp = (op: CustomOperation) => update(o.id, x => (x.type === "custom" ? { ...x, op } : x));
    const pKey = `${o.id}:products`, xKey = `${o.id}:exclude`;
    const q = s.quantity;
    return card(o, <RecordInput isDark={isDark} value={o.name} onChange={v => update(o.id, x => (x.type === "custom" ? { ...x, name: v } : x))} />, <>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        {o.op.kind === "formula" ? (
          <div className="flex-1" style={{ minWidth: 260 }}>
            <div className="text-[11px]" style={{ color: c.dim }}>Net Unit Price =</div>
            <RecordInput isDark={isDark} mono value={o.op.formula} onChange={v => setOp({ kind: "formula", formula: v })} placeholder="e.g. List Price * 0.75" />
          </div>
        ) : (
          <>
            <div className="text-[11px]" style={{ color: c.dim }}>{o.op.kind === "amountDiscount" ? "Amount off" : "% off"}</div>
            <RecordInput isDark={isDark} type="number" value={numStr(o.op.kind === "amountDiscount" ? o.op.amount : o.op.percent)} style={small}
              onChange={v => setOp(o.op.kind === "amountDiscount" ? { kind: "amountDiscount", amount: toNum(v), basis: o.op.basis } : { kind: "percentDiscount", percent: toNum(v), basis: o.op.kind === "percentDiscount" ? o.op.basis : "NetUnitPrice" })} />
            <div className="text-[11px]" style={{ color: c.dim }}>taken from</div>
            <RecordSelect isDark={isDark} value={o.op.basis} options={[{ value: "ListPrice", label: "List price" }, { value: "NetUnitPrice", label: "Already-discounted price" }]}
              onChange={v => setOp(o.op.kind === "amountDiscount" ? { ...o.op, basis: v as "ListPrice" | "NetUnitPrice" } : o.op.kind === "percentDiscount" ? { ...o.op, basis: v as "ListPrice" | "NetUnitPrice" } : o.op)} />
          </>
        )}
      </div>
      <div className="text-[11px] mb-1" style={{ color: c.dim }}>Products{!s.productNames.length && !s.productFields.length ? " (none = every product)" : ""}</div>
      <div className="flex flex-wrap items-center">
        {chips(s.productNames, n => setScope({ productNames: s.productNames.filter(p => p !== n) }))}
        {s.productFields.map(f => <span key={f.field + f.value} className="text-[11.5px] mr-2" style={{ color: c.dim }}>{f.field} {f.operator === "notEquals" ? "≠" : "="} {f.value}</span>)}
        <RecordGhostButton isDark={isDark} small label="Add product" icon="plus" onClick={() => setAdding({ key: pKey, text: "" })} />
      </div>
      {lookup(pKey, name => setScope({ productNames: [...new Set([...s.productNames, name])] }))}
      <div className="text-[11px] mt-2 mb-1" style={{ color: c.dim }}>Except</div>
      <div className="flex flex-wrap items-center">
        {chips(s.excludeProductNames, n => setScope({ excludeProductNames: s.excludeProductNames.filter(p => p !== n) }))}
        <RecordGhostButton isDark={isDark} small label="Exclude product" icon="plus" onClick={() => setAdding({ key: xKey, text: "" })} />
      </div>
      {lookup(xKey, name => setScope({ excludeProductNames: [...new Set([...s.excludeProductNames, name])] }))}
      <div className="flex flex-wrap items-center gap-3 mt-2">
        <span className="text-[11px]" style={{ color: c.dim }}>Selling models:</span>
        {SELLING_MODEL_TYPES.map(t => (
          <label key={t} className="text-[11.5px] flex items-center gap-1" style={{ color: c.text }}>
            <input type="checkbox" checked={s.sellingModelTypes.includes(t)} onChange={() => setScope({ sellingModelTypes: s.sellingModelTypes.includes(t) ? s.sellingModelTypes.filter(x => x !== t) : [...s.sellingModelTypes, t] })} />{SM_LABEL[t]}
          </label>
        ))}
        <span className="text-[11px]" style={{ color: c.dim }}>Quantity:</span>
        <RecordSelect isDark={isDark} value={q?.operator ?? ""} placeholder="Any" options={QTY_OPERATORS.map(x => ({ value: x, label: x === "between" ? "between" : x }))}
          onChange={v => setScope({ quantity: v ? { operator: v as NonNullable<Scope["quantity"]>["operator"], value: q?.value ?? 1, ...(v === "between" ? { to: q?.to ?? q?.value ?? 1 } : {}) } : null })} style={{ width: 100 }} />
        {q && <RecordInput isDark={isDark} type="number" min={0} value={numStr(q.value)} onChange={v => setScope({ quantity: { ...q, value: toNum(v) } })} style={small} />}
        {q?.operator === "between" && <><span className="text-[11px]" style={{ color: c.dim }}>and</span><RecordInput isDark={isDark} type="number" min={0} value={numStr(q.to)} onChange={v => setScope({ quantity: { ...q, to: toNum(v) } })} style={small} /></>}
      </div>
    </>);
  };

  const manualEditor = (o: Operation) => card(o, NATIVE_TECHNIQUES.manualDiscount.label, <div className="text-[11.5px]" style={{ color: c.dim }}>Reps can type a discount on any quote line. Remove this rule if they shouldn&apos;t.</div>);

  const editorFor = (g: Group, o: Operation) => (g === "volume" || g === "tier" ? bandsEditor(o) : g === "attribute" ? attributeEditor(o) : g === "bundle" ? bundleEditor(o)
    : g === "manualDiscount" ? manualEditor(o) : customEditor(o));

  return (
    <div>
      {GROUPS.map(g => {
        const ops = draft.filter(o => groupOf(o) === g.id);
        const key = `group:${g.id}`;
        const canAddManual = g.id === "manualDiscount" && !ops.length;
        return (
          <div key={g.id} className="mb-4">
            <div className="flex items-center gap-2 mb-1">
              <div className="text-[12.5px] font-semibold" style={{ color: c.text }}>{g.label}</div>
              <div className="text-[10.5px] flex-1" style={{ color: c.dim }}>{g.hint}</div>
              {g.add && <RecordGhostButton isDark={isDark} small label={g.add} icon="plus" onClick={() => setAdding({ key, text: "" })} />}
              {canAddManual && <RecordGhostButton isDark={isDark} small label="Allow manual discount" icon="plus" onClick={() => setDraft(d => [...d, { id: newId(), type: "native", technique: "manualDiscount", description: "Applies the discount the rep types on each quote line." }])} />}
            </div>
            {g.add && lookup(key, name => { const op = newOperation(g.id, name); if (op) setDraft(d => [...d, op]); }, g.id === "bundle" ? "Search the bundle…" : "Search products…")}
            {ops.length ? ops.map(o => editorFor(g.id, o)) : <div className="text-[11.5px]" style={{ color: c.dim }}>None.</div>}
          </div>
        );
      })}
      <div className="flex items-center gap-2 mt-2">
        <RecordGhostButton isDark={isDark} label="Apply changes" icon="check" disabled={!dirty || busy} onClick={() => onApply(draft)} />
        <RecordGhostButton isDark={isDark} label="Undo changes" icon="refresh" disabled={!dirty || busy} onClick={() => { onDraft(null); setAdding(null); }} />
        <span className="text-[11px]" style={{ color: dirty ? "#E8A33D" : c.dim }}>{dirty ? "You have changes. Apply them to update the preview before Create." : "The preview and Create use these rules."}</span>
      </div>
    </div>
  );
}
