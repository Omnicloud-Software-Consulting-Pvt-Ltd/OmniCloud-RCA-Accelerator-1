"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Note, api, money } from "../attribute-combination/ui";
import { RecordAiPrompt, RecordPrimaryButton, RecordOutlineButton, RecordGhostButton, recordFormColors } from "@/components/forms/RecordForm";
import { ProcedureBadge, chipStyle } from "../attribute-combination/recordBits";
import { pricingPromptGuides } from "@/lib/ai/promptGuides/pricing";
import type { FormulaRule } from "@/lib/pricing-rules/formula-pricing/design";
import type { FormulaProposal, InterpretResult } from "@/lib/pricing-rules/formula-pricing/server/interpret";

const MAX_PROMPT = 4000;
const PLACEHOLDER = "Example: Apply a 10% discount when quantity is 10 or more. Otherwise retain the list price.";

/**
 * "Describe Your Pricing Strategy": plain language → the app proposes pricing rules, each shown as structured facts
 * (products, condition, pricing basis, inputs/output, type, amounts, order) read from the formula itself. The user ticks
 * the ones to add; they land in the formula list as unsaved changes. Nothing is saved or sent to Salesforce here.
 */
export default function FormulaPromptSection({ isDark, disabled, currency, onAdd }: {
  isDark: boolean; disabled: boolean; currency: string | null;
  onAdd: (rules: FormulaRule[], replace: boolean) => void;
}) {
  const c = recordFormColors(isDark);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InterpretResult | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  /** Product chosen for an ambiguous name: key `${row}|${asked}` → product. */
  const [choice, setChoice] = useState<Record<string, { id: string; name: string }>>({});
  const [added, setAdded] = useState<string | null>(null);
  const tooLong = prompt.length > MAX_PROMPT;

  const generate = async () => {
    if (tooLong) { setError(`The description is too long (${prompt.length} of ${MAX_PROMPT} characters).`); return; }
    setBusy(true); setError(null); setAdded(null);
    try {
      const r = await api<InterpretResult>("/api/pricing-rules/formula-pricing/interpret", { body: { prompt } });
      setResult(r); setChoice({});
      setPicked(new Set(r.proposals.map((p, i) => (ready(p, i, {}) ? i : -1)).filter(i => i >= 0)));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const reset = () => { setPrompt(""); setResult(null); setPicked(new Set()); setChoice({}); setAdded(null); setError(null); };

  /** Products a proposal resolves to (matched, or chosen by the user); null while any named product is unresolved. */
  function productsOf(p: FormulaProposal, row: number, ch: typeof choice): { id: string; name: string }[] | null {
    const out: { id: string; name: string }[] = [];
    for (const m of p.products) {
      const got = m.product ?? ch[`${row}|${m.asked}`];
      if (!got) return null;
      out.push({ id: got.id, name: got.name });
    }
    return out;
  }
  function ready(p: FormulaProposal, row: number, ch: typeof choice) { return p.valid && !p.needsProducts && productsOf(p, row, ch) !== null; }

  const selected = useMemo(() => (result?.proposals ?? []).map((p, i) => ({ p, i })).filter(({ p, i }) => picked.has(i) && ready(p, i, choice)), [result, picked, choice]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = (replace: boolean) => {
    const stamp = Date.now();
    const rules: FormulaRule[] = selected.map(({ p, i }) => ({ id: `ai-${stamp}-${i}`, name: p.name, formula: p.formula, products: productsOf(p, i, choice) ?? [], enabled: true, description: (p.description || p.meaning || "").slice(0, 300) || undefined }));
    onAdd(rules, replace);
    setAdded(`${rules.length} rule${rules.length === 1 ? "" : "s"} ${replace ? "now replace your list" : "added to your formulas"}: not saved yet. Review them below, then click Review & Activate.`);
  };
  const chip = chipStyle(isDark);
  const fact = (k: string, v: ReactNode) => (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: c.dim }}>{k}</span>
      <span className="text-[12.5px]" style={{ color: c.text }}>{v}</span>
    </div>
  );

  return (
    <RecordAiPrompt isDark={isDark} subject="pricing strategy" title="Describe Your Pricing Strategy"
      intro="Say how prices should work in plain words. The app turns it into pricing rules you can review before anything changes."
      prompt={prompt} onPromptChange={v => { setPrompt(v); setError(null); }} onGenerate={generate} generating={busy}
      generateLabel="Generate Formula" rows={5} guide={pricingPromptGuides.formulaBasedPricing} placeholder={PLACEHOLDER}
      status={
        <span className="flex items-center gap-3 flex-wrap">
          <span className="text-[10.5px]" style={{ color: tooLong ? c.error : c.dim }}>{prompt.length ? `${prompt.length}/${MAX_PROMPT}` : "Ctrl/⌘ + Enter"} · nothing changes until you review and activate</span>
          {(prompt || result) && <RecordGhostButton isDark={isDark} label="Clear" icon="x" small disabled={busy} onClick={reset} />}
        </span>
      }>
      {error && <Note isDark={isDark} tone="error">{error}</Note>}
      {result && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <ProcedureBadge tone={result.source === "ai" ? "ok" : "warn"} label={result.source === "ai" ? "Read by AI" : "Read without AI"} />
            <span className="text-[12px]" style={{ color: c.dim }}>
              {result.proposals.length ? `${result.proposals.length} pricing rule${result.proposals.length === 1 ? "" : "s"} found, in calculation order. Tick the ones to add.` : "No pricing rule could be read from the description. Try naming the product, the change (e.g. 10% off) and when it applies."}
              {result.source === "rules" && !result.aiAvailable ? " No AI key is set up for you (Settings), so a simpler reader was used: check each rule." : ""}
            </span>
          </div>

          {result.proposals.map((p, i) => {
            const ok = ready(p, i, choice);
            const a = p.analysis;
            return (
              <div key={i} className="rounded-lg p-4 flex flex-col gap-3" style={{ border: `1px solid ${ok ? (isDark ? "rgba(16,185,129,0.35)" : "rgba(16,185,129,0.45)") : "rgba(245,158,11,0.45)"}`, background: isDark ? "rgba(0,212,255,0.02)" : "rgba(246,250,255,0.6)" }}>
                <div className="flex items-start gap-3">
                  <input type="checkbox" aria-label={`Use ${p.name}`} disabled={!ok || disabled} checked={picked.has(i) && ok} style={{ marginTop: 3 }}
                    onChange={e => setPicked(s => { const n = new Set(s); if (e.target.checked) n.add(i); else n.delete(i); return n; })} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-mono" style={{ color: c.sectionIcon }}>#{p.order}</span>
                      <span className="text-[13px] font-semibold" style={{ color: c.sectionLabel }}>{p.name}</span>
                      {a.kind && <span style={chip}>{a.kind}</span>}
                      {p.valid ? (ok ? <span className="text-[11px]" style={{ color: "#10B981" }}>✓ Ready</span> : <span className="text-[11px]" style={{ color: "#F59E0B" }}>Choose the product</span>) : <span className="text-[11px]" style={{ color: c.error }}>Can&apos;t be used: {p.error}</span>}
                    </div>
                    {(p.meaning || p.description) && <div className="text-[12.5px] mt-1" style={{ color: c.text }}>{p.meaning}{p.description && p.description !== p.meaning ? <span style={{ color: c.dim }}> {p.description}</span> : null}</div>}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {fact("Applies to", p.appliesToAll ? <b>All products</b> : p.needsProducts ? <span style={{ color: "#F59E0B" }}>No product named. Add it and pick products in the editor.</span> : (
                    <span className="flex flex-col gap-1">
                      {p.products.map(m => m.product ? <span key={m.asked}>{m.product.name}{m.note ? <span style={{ color: c.dim }}> · {m.note}</span> : null}</span>
                        : m.status === "choose" ? (
                          <select key={m.asked} aria-label={`Product for ${m.asked}`} value={choice[`${i}|${m.asked}`]?.id ?? ""} style={{ fontSize: 12, padding: "3px 6px" }}
                            onChange={e => { const cand = m.candidates.find(x => x.id === e.target.value); setChoice(ch => { const n = { ...ch }; if (cand) n[`${i}|${m.asked}`] = { id: cand.id, name: cand.name }; else delete n[`${i}|${m.asked}`]; return n; }); }}>
                            <option value="">Pick for “{m.asked}”…</option>
                            {m.candidates.map(x => <option key={x.id} value={x.id}>{x.name}{x.code ? ` (${x.code})` : ""}</option>)}
                          </select>
                        ) : <span key={m.asked} style={{ color: "#F59E0B" }}>{m.note}</span>)}
                    </span>
                  ))}
                  {fact("Condition", a.conditions.length ? a.conditions.join("; ") : "Always")}
                  {fact("Starts from", a.basis ? <>{a.basis}{a.basis === "List Price" ? <span style={{ color: c.dim }}> (replaces earlier price changes)</span> : a.basis === "Net Unit Price" ? <span style={{ color: c.dim }}> (builds on earlier price changes)</span> : null}</> : "—")}
                  {fact("Sets", "Net Unit Price (line total follows)")}
                  {fact("Uses", a.inputs.join(", ") || "Fixed values")}
                  {fact("Quantity matters", a.quantityDependent ? "Yes" : "No")}
                  {fact("Amounts", [...a.percents.map(p => `${p > 0 ? "+" : ""}${p}%`), ...a.amounts.map(x => money(x, currency))].join(", ") || "—")}
                  {fact("Example*", p.example === null ? "—" : money(p.example, currency))}
                </div>
                <div className="text-[12px]" style={{ color: c.dim }}>Formula: <code style={{ color: c.text }}>Net Unit Price = {p.formula}</code></div>
              </div>
            );
          })}
          {result.proposals.length > 0 && <div className="text-[10.5px]" style={{ color: c.dim }}>* The formula on sample values: List Price 1,000 · Quantity 2 · Unit Cost 600. App calculation, not Salesforce.</div>}
          {result.notes.length > 0 && <Note isDark={isDark} tone="info">{result.notes.map(n => <div key={n}>{n}</div>)}</Note>}
          {result.unsupported.length > 0 && <Note isDark={isDark} tone="warn"><b>Can&apos;t be expressed as a formula:</b>{result.unsupported.map(n => <div key={n}>• {n}</div>)}</Note>}
          {result.proposals.length > 0 && (
            <div className="flex gap-2 flex-wrap items-center">
              <RecordPrimaryButton isDark={isDark} label={`Add ${selected.length} selected`} icon="plus" disabled={disabled || !selected.length} onClick={() => add(false)} />
              <RecordOutlineButton isDark={isDark} label="Replace my formulas with these" icon="refresh" disabled={disabled || !selected.length} onClick={() => add(true)} />
            </div>
          )}
          {added && <Note isDark={isDark} tone="ok">{added}</Note>}
        </div>
      )}
    </RecordAiPrompt>
  );
}
