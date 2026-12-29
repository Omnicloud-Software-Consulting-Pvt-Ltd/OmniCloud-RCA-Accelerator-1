"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { tokens, Ic, Spinner } from "../shared";
import { Table, Note, api, money, selectStyle } from "../attribute-combination/ui";
import {
  RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordField,
  RecordPrimaryButton, RecordOutlineButton, RecordGhostButton, recordFormColors, recordInputStyle,
} from "@/components/forms/RecordForm";
import { BusyLine, CheckRow, ProcedureBadge, chipStyle } from "../attribute-combination/recordBits";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";
import { VARIABLES, FUNCTIONS, formulaFromWords, parseFormula } from "@/lib/pricing-rules/formula-pricing/formula";
import { MAX_SAVED_RULES, enabledRules, ruleGroupName, ruleSignature, validateRules, type FormulaRule } from "@/lib/pricing-rules/formula-pricing/design";
import { analyzeRules, describeFormula, previewLine } from "@/lib/pricing-rules/formula-pricing/analysis";
import type { FormulaWorkspace } from "@/lib/pricing-rules/formula-pricing/server/formulaProcedure";
import type { CombinedPlan, CombinedDeployResult } from "@/lib/pricing-rules/formula-pricing/server/combinedProcedure";
import QuoteRoutingSection from "./QuoteRoutingSection";
import FormulaPromptSection from "./FormulaPromptSection";

const BASE = "/api/pricing-rules/formula-pricing";
interface ProductHit { id: string; name: string; code: string | null }
type Review = Omit<CombinedPlan, "xml">;
type Deployed = Omit<CombinedDeployResult, "plan"> & { routing: { ready: boolean; steps: string[]; problems: string[] } | null; procedure: { apiName: string; label: string; versionNumber: number; existing: boolean; previousActive: { id: string; number: number } | null }; workspace: FormulaWorkspace };
type Status = "new" | "edited" | "live" | "saved" | "off";

const STEPS = [{ id: "describe", label: "Describe" }, { id: "review", label: "Review" }, { id: "activate", label: "Activate" }, { id: "quotes", label: "Use on quotes" }];
const newId = () => `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const same = (a: FormulaRule, b: FormulaRule) => a.name.trim() === b.name.trim() && ruleSignature(a) === ruleSignature(b) && (a.enabled !== false) === (b.enabled !== false) && (a.description ?? "") === (b.description ?? "");
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

/**
 * Formula-Based Pricing. Describe the pricing in plain words (AI) or edit rules directly; every rule lives in ONE
 * Salesforce pricing procedure per org (the org's default pricing + your formula groups). Review & Activate makes a new
 * version of that same procedure — validated, checked and only then activated. Previews are labelled by who calculated
 * them: this app (preview), Salesforce in memory (check), or the quote's saved prices.
 */
export default function FormulaPricingWorkspace({ isDark, onCancel }: { isDark: boolean; onCancel?: () => void }) {
  const t = tokens(isDark);
  const c = recordFormColors(isDark);
  const [ws, setWs] = useState<FormulaWorkspace | null>(null);
  const [rules, setRules] = useState<FormulaRule[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [screen, setScreen] = useState<"form" | "review" | "done">("form");
  const [review, setReview] = useState<Review | null>(null);
  const [done, setDone] = useState<Deployed | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    api<{ currency: string | null }>("/api/quotes/currency").then(r => { if (!off) setCurrency(r.currency); }).catch(() => { if (!off) setCurrency(null); });
    api<FormulaWorkspace>(BASE).then(w => { if (!off) { setWs(w); setRules(w.saved.rules); } }).catch(e => { if (!off) setError(e instanceof Error ? e.message : String(e)); });
    return () => { off = true; };
  }, []);
  const load = (w: FormulaWorkspace) => { setWs(w); setRules(w.saved.rules); };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };

  /* ── State of every rule ── */
  const savedById = useMemo(() => new Map((ws?.saved.rules ?? []).map(r => [r.id, r])), [ws]);
  const liveById = useMemo(() => new Map((ws?.liveRules ?? []).map(r => [r.id, r])), [ws]);
  const statusOf = (r: FormulaRule): Status => {
    const s = savedById.get(r.id);
    if (!s) return "new";
    if (!same(s, r)) return "edited";
    if (r.enabled === false) return "off";
    const l = liveById.get(r.id);
    return l && l.enabled !== false && same(l, r) ? "live" : "saved";
  };
  const removed = (ws?.saved.rules ?? []).filter(s => !rules.some(r => r.id === s.id));
  const orderChanged = !!ws && rules.filter(r => savedById.has(r.id)).map(r => r.id).join() !== ws.saved.rules.filter(s => rules.some(r => r.id === s.id)).map(s => s.id).join();
  const dirty = rules.some(r => ["new", "edited"].includes(statusOf(r))) || removed.length > 0 || orderChanged;
  const problems = useMemo(() => (rules.length ? validateRules(rules) : []), [rules]);
  const analysis = useMemo(() => analyzeRules(rules), [rules]);
  const overriddenBy = useMemo(() => new Map(analysis.overrides.map(o => [o.ruleId, o])), [analysis]);
  const dupIds = useMemo(() => new Set(analysis.duplicates.flatMap(d => d.ids.slice(1))), [analysis]);
  // What activating would change compared with the ACTIVE version (by stable rule id).
  const live = ws?.liveRules ?? null;
  const liveOrder = (live ? enabledRules(live) : []).map(r => r.id).join();
  const diff = useMemo(() => {
    const L = new Map((live ?? []).filter(r => r.enabled !== false).map(r => [r.id, r]));
    const on = enabledRules(rules);
    return {
      added: on.filter(r => !L.has(r.id)),
      changed: on.filter(r => L.has(r.id) && !same(L.get(r.id)!, r)),
      removed: [...L.values()].filter(l => !on.some(r => r.id === l.id)),
      reordered: !!live && on.filter(r => L.has(r.id)).map(r => r.id).join() !== enabledRules(live).filter(l => on.some(r => r.id === l.id)).map(l => l.id).join(),
    };
  }, [rules, live]);
  const needsActivation = !!ws && rules.length > 0 && (!ws.canonical?.activeVersion || !live || diff.added.length + diff.changed.length + diff.removed.length > 0 || diff.reordered || liveOrder === "");

  /* ── Edits (all local until Save draft / Review & Activate) ── */
  const patch = (id: string, p: Partial<FormulaRule>) => setRules(rs => rs.map(r => (r.id === id ? { ...r, ...p } : r)));
  const move = (id: string, d: -1 | 1) => setRules(rs => { const i = rs.findIndex(r => r.id === id); const j = i + d; if (i < 0 || j < 0 || j >= rs.length) return rs; const x = [...rs]; [x[i], x[j]] = [x[j], x[i]]; return x; });
  const remove = (id: string) => { setRules(rs => rs.filter(r => r.id !== id)); if (selected === id) setSelected(null); };
  const duplicate = (id: string) => {
    const src = rules.find(r => r.id === id); if (!src) return;
    // A new logical rule (own id), switched off so it can't run the same formula twice until it is changed.
    const copy: FormulaRule = { ...structuredClone(src), id: newId(), name: `${src.name} (copy)`.slice(0, 80), enabled: false, createdAt: undefined, updatedAt: undefined };
    setRules(rs => { const i = rs.findIndex(r => r.id === id); const x = [...rs]; x.splice(i + 1, 0, copy); return x; });
    setSelected(copy.id);
  };
  const addBlank = () => { const r: FormulaRule = { id: newId(), name: "", formula: "", products: [], enabled: true }; setRules(rs => [...rs, r]); setSelected(r.id); };

  const saveDraft = () => run("Saving the draft", async () => {
    const w = await api<FormulaWorkspace>(`${BASE}/rules`, { body: { rules } });
    load(w); setNotice("Draft saved in your Salesforce org's app data. Quote prices don't change until you Review & Activate.");
  });
  const openReview = () => run("Saving and preparing the review", async () => {
    setNotice(null);
    const w = await api<FormulaWorkspace>(`${BASE}/rules`, { body: { rules } });
    load(w);
    setReview(await api<Review>(`${BASE}/preview`, { body: {} }));
    setScreen("review");
  });
  const activate = () => run("Updating Salesforce (validate → deploy → check → activate; a few minutes)", async () => {
    const r = await api<Deployed>(`${BASE}/deploy`, { body: { confirm: true } });
    setDone(r); load(r.workspace); setScreen("done");
  });

  const canonical = ws?.canonical ?? null;
  const lastSync = ws?.saved.lastSync ?? null;
  const appliesTo = (r: FormulaRule) => (r.products.length ? r.products.map(p => p.name).join(", ") : "All products");
  const statusChip = (s: Status) => {
    const m: Record<Status, [string, string]> = {
      new: ["New · not saved", "#F59E0B"], edited: ["Edited · not saved", "#F59E0B"], saved: ["Saved · not active yet", "#F59E0B"],
      live: ["✓ Active in Salesforce", "#10B981"], off: ["Off", "#94A3B8"],
    };
    return <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ color: m[s][1], border: `1px solid ${m[s][1]}55`, background: `${m[s][1]}14` }}>{m[s][0]}</span>;
  };
  const validation = (r: FormulaRule, i: number): ReactNode => {
    const f = r.formula.trim() ? parseFormula(r.formula) : null;
    if (!r.name.trim()) return <span style={{ color: c.error }}>Needs a name</span>;
    if (!f) return <span style={{ color: c.error }}>Needs a formula</span>;
    if (!f.ok) return <span style={{ color: c.error }} title={f.error}>Invalid formula</span>;
    if (r.enabled !== false && dupIds.has(r.id)) return <span style={{ color: c.error }}>Duplicate of #{analysis.duplicates.find(d => d.ids.includes(r.id))!.positions[0]}</span>;
    const o = overriddenBy.get(r.id);
    if (o) return <span style={{ color: "#F59E0B" }} title={`#${o.byPosition} ${o.byName} starts again from ${describeFormula(rules[o.byPosition - 1].formula).basis} for ${o.products.join(", ")}, so this rule's result is replaced.`}>⚠ Replaced by #{o.byPosition}</span>;
    void i;
    return <span style={{ color: "#10B981" }}>✓ Valid</span>;
  };

  /* ── Review screen: what Activate will change in Salesforce ── */
  if (screen === "review" && review) {
    const updating = !!busy && busy.startsWith("Updating");
    const saved = ws?.saved.rules ?? rules;
    const on = enabledRules(saved);
    const changes = [
      ...diff.added.map(r => `Add: ${r.name} (${appliesTo(r)})`),
      ...diff.changed.map(r => `Update: ${r.name}`),
      ...diff.removed.map(r => `Remove: ${r.name}`),
      ...(diff.reordered ? ["Change the calculation order"] : []),
    ];
    return (
      <RecordPreviewScreen
        isDark={isDark} objectLabel="Formula Pricing" recordName={review.label} icon="code" color="#1E90FF"
        fields={[
          ...reviewFields([
            ["Pricing procedure", `${review.label} (${review.apiName}): the only formula procedure in this org`],
            ["Change", review.existing ? `New version ${review.versionNumber}${review.previousActive ? ` replaces active version ${review.previousActive.number} (kept for rollback)` : ""}` : `Created once, as version ${review.versionNumber}`],
            ["Formula groups", `${on.length} (one per active formula, in this order)`],
            ["Default pricing", `${review.default.apiName} v${review.default.activeVersion.number}: ${review.build.copiedSteps} steps copied unchanged; the default itself is not changed`],
            ["Formulas run", `After step ${review.build.insertAfter?.sequence ?? "?"} (${review.build.insertAfter?.elements.join(", ") ?? ""}), before subscription and total steps`],
            ["Safety", "Salesforce validates it first, it's deployed inactive and checked step by step, then activated"],
          ]),
          { label: "Changes compared with the active version", span: 2 as const, value: changes.length ? changes.join("; ") : review.existing ? "No formula changes: rebuilds the same formulas on the current default procedure" : "First version" },
        ]}
        checksTitle="BEFORE YOU ACTIVATE"
        checks={[
          { ok: true, icon: "info", text: "After activation, quote routing is set up automatically: when you add a product that has a formula to a quote, the quote is routed to this procedure and Salesforce prices it with the formula. Quotes without formula products keep the default pricing." },
          { ok: true, icon: "info", text: "If it's off, this turns on the org setting \"Exclude Default and Sales Transaction Type Pricing Procedures\" (required so Salesforce doesn't re-price formula quotes with the default afterwards)." },
          ...analysis.overrides.map(o => ({ ok: true, icon: "alert", text: `#${o.position} ${o.ruleName} is replaced by #${o.byPosition} ${o.byName} for ${o.products.join(", ")}: the later rule starts again from ${describeFormula(rules[o.byPosition - 1]?.formula ?? "").basis}. If you meant to combine them, make the later one use Net Unit Price.` })),
          ...(review.extras.length ? [{ ok: true, icon: "info", text: `Also found in this org and NOT used: ${review.extras.join(", ")}.` }] : []),
          ...review.problems.map(p => ({ ok: false, text: p })),
        ]}
        saving={updating} error={error} disabled={review.problems.length > 0}
        createLabel="Activate in Salesforce" savingLabel="Updating Salesforce…" note={updating ? "Validate → deploy inactive → check → activate. This can take a few minutes." : undefined}
        onBack={() => { setError(null); setScreen("form"); }} onCreate={activate} onCancel={onCancel}
      >
        <RecordSection isDark={isDark} icon="list" label="Formula groups in calculation order" columns={0}>
          <Table isDark={isDark} head={["#", "Formula", "Applies to", "Net Unit Price =", "Starts from", "Step group"]}
            rows={on.map((r, i) => [i + 1, r.name, appliesTo(r), <code key="f">{r.formula}</code>, describeFormula(r.formula).basis ?? "—", <code key="g" style={{ fontSize: 11 }}>{ruleGroupName(r)}</code>])} />
        </RecordSection>
      </RecordPreviewScreen>
    );
  }

  /* ── Result screen ── */
  if (screen === "done" && done) {
    const ok = done.active && done.singleActive && done.verification.ok;
    const tick = (good: boolean | null, text: string, sub?: string) => (
      <div className="flex items-start gap-2.5 py-2" style={{ borderBottom: `1px solid ${isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.12)"}` }}>
        <span style={{ color: good ? "#10B981" : good === false ? "#F59E0B" : c.dim, fontSize: 16, lineHeight: "18px" }}>{good ? "✓" : good === false ? "!" : "–"}</span>
        <div className="text-[12.5px] text-left" style={{ color: c.text }}><b>{text}</b>{sub && <div style={{ color: c.dim }}>{sub}</div>}</div>
      </div>
    );
    return (
      <RecordSuccessScreen
        isDark={isDark} objectLabel="Formula Pricing" recordId={done.workspace.canonical?.expressionSetId ?? null} recordName={`${done.procedure.label} v${done.procedure.versionNumber}`}
        title={ok ? "Formulas Active in Salesforce" : "Not Activated: Check Below"}
        message={ok ? `${enabledRules(done.workspace.saved.rules).length} formula groups are live in version ${done.procedure.versionNumber}.` : "Quotes still use the previous active version."}
        salesforceUrl={done.workspace.canonical?.url ?? null}
        createAnotherLabel="Back to formulas" onCreateAnother={() => { setDone(null); setReview(null); setError(null); setScreen("form"); }}
        onReturn={onCancel} returnLabel="Back to Pricing Rules"
      >
        <div className="flex flex-col gap-4 text-left">
          <RecordSection isDark={isDark} icon="check-circle" label="What happened in Salesforce" columns={0}>
            {tick(!!done.snapshot, "Rollback snapshot taken", done.snapshot?.previousActive ? `Previous active version ${done.snapshot.previousActive.versionNumber} recorded with its formulas and plan routing.` : "No earlier version.")}
            {tick(done.validated, "Validated by Salesforce (check-only)")}
            {tick(done.deployed, `Version ${done.procedure.versionNumber} deployed inactive`)}
            {tick(done.deployed ? done.verification.ok : null, "Checked against the default procedure", done.verification.ok ? "Every default step unchanged; exactly the expected formula groups; no duplicates." : done.verification.problems.join(" "))}
            {tick(done.deployed && done.verification.ok ? done.active : null, `Version ${done.procedure.versionNumber} activated`)}
            {tick(done.active ? done.singleActive : null, "Only one active version", done.procedure.previousActive ? `Version ${done.procedure.previousActive.number} switched off and kept for rollback.` : undefined)}
            {tick(done.deployed ? done.defaultUnchanged : null, "Default pricing procedure unchanged")}
            {done.routing && tick(done.routing.ready, "Quote routing ready", done.routing.ready
              ? [...done.routing.steps, "Quotes with these products are routed to this procedure automatically when the products are added."].join(" ")
              : done.routing.problems.join(" ") || "Open “Quote routing setup and saved quote prices” to finish it.")}
            {done.warnings.map(w => <Note key={w} isDark={isDark} tone="warn">{w}</Note>)}
          </RecordSection>
          {ok && (
            <RecordSection isDark={isDark} icon="arrow-right" label="Next: price a quote" columns={0}>
              <div className="text-[12.5px]" style={{ color: c.text }}>Quotes → open or create a quote → add a product that has a formula. Salesforce prices the line with <b>{done.procedure.label}</b> and the Line Items tab shows the price and the formula that set it. For a quote that already has these products: <b>Overview</b> → <b>Pricing Procedure</b>: choose <b>{done.procedure.label}</b> → <b>Save &amp; price</b>.</div>
            </RecordSection>
          )}
          {error && <Note isDark={isDark} tone="error">{error}</Note>}
        </div>
      </RecordSuccessScreen>
    );
  }

  /* ── Main page ── */
  const sel = rules.find(r => r.id === selected) ?? null;
  const activeStep = !rules.length || dirty ? "describe" : needsActivation ? "activate" : "quotes";
  const badge = !ws ? null : dirty ? <ProcedureBadge tone="warn" label="Unsaved changes" /> : needsActivation ? <ProcedureBadge tone="warn" label="Not active yet" /> : rules.length ? <ProcedureBadge tone="ok" label="Active in Salesforce" /> : null;
  const fact = (k: string, v: ReactNode) => (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: c.dim }}>{k}</span>
      <span className="text-[12.5px]" style={{ color: c.text }}>{v}</span>
    </div>
  );

  return (
    <RecordFormShell
      header={
        <RecordFormHeader isDark={isDark} icon={<Ic n="code" s={12} />} title="Formula-Based Pricing"
          subtitle="Describe your pricing; Salesforce applies it on top of your org's default pricing"
          onCancel={onCancel} cancelLabel="Pricing Rules" steps={STEPS} activeStep={activeStep} badges={badge} />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onCancel}
          note={!ws ? undefined : problems.length ? <span style={{ color: c.error }} title={problems.join(" ")}>Fix before saving: {problems[0]}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}</span>
            : dirty ? <span style={{ color: "#F59E0B" }}>Unsaved changes</span>
              : needsActivation ? <span style={{ color: "#F59E0B" }}>Saved, not active in Salesforce yet</span>
                : rules.length ? <span style={{ color: "#10B981" }}>✓ Everything is active in Salesforce</span> : "No formulas yet"}>
          <RecordOutlineButton isDark={isDark} label="Save draft" icon="save" disabled={!ws || !!busy || !dirty || problems.length > 0} onClick={saveDraft} />
          <RecordPrimaryButton isDark={isDark} label="Review & Activate" icon="eye" busy={busy === "Saving and preparing the review"} busyLabel="Preparing…" disabled={!ws || !!busy || !rules.length || problems.length > 0 || (!dirty && !needsActivation)} onClick={openReview} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        {/* A. Describe Your Pricing Strategy (primary) */}
        {ws && (
          <FormulaPromptSection isDark={isDark} disabled={!!busy} currency={currency}
            onAdd={(added, replace) => { setRules(rs => (replace ? added : [...rs.filter(r => r.name.trim() || r.formula.trim()), ...added])); setSelected(added[0]?.id ?? null); }} />
        )}
        {ws?.saved.foreignOrgId && <Note isDark={isDark} tone="warn">The formula data stored in this org was written for another Salesforce org (a sandbox copy?). It is ignored; the list starts empty here.</Note>}

        {/* E. Overview: every formula, its status and validation */}
        <RecordSection isDark={isDark} icon="list" label={`Your formulas (${rules.length})`} columns={0} index={1}
          right={ws && <RecordOutlineButton isDark={isDark} label="Add formula" icon="plus" disabled={!!busy || rules.length >= MAX_SAVED_RULES} onClick={addBlank} />}
          description="Formulas run top to bottom. A formula that starts from Net Unit Price builds on the ones above it; one that starts from List Price replaces them. Select a formula to edit it.">
          {!ws && !error ? <div className="flex items-center gap-2 text-[12px]" style={{ color: c.dim }}><Spinner isDark={isDark} size={12} /> Reading your formulas and Salesforce…</div>
            : !rules.length ? <div className="text-[12.5px]" style={{ color: c.dim }}>No formulas yet. Describe your pricing above, or click Add formula.</div> : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
                  <thead><tr>{["#", "Formula", "Products", "Type", "Last modified", "Status", "Validation", ""].map(h => <th key={h} style={{ textAlign: "left", fontSize: 10.5, color: c.dim, fontWeight: 600, textTransform: "uppercase", padding: "6px 8px", borderBottom: `1px solid ${isDark ? "rgba(0,212,255,0.12)" : "rgba(0,71,171,0.15)"}` }}>{h}</th>)}</tr></thead>
                  <tbody>
                    {rules.map((r, i) => {
                      const d = describeFormula(r.formula);
                      const on = selected === r.id;
                      const td: CSSProperties = { padding: "8px", fontSize: 12.5, color: c.text, verticalAlign: "top", borderBottom: `1px solid ${isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.08)"}`, opacity: r.enabled === false ? 0.6 : 1 };
                      return (
                        <tr key={r.id} onClick={() => setSelected(on ? null : r.id)} style={{ cursor: "pointer", background: on ? (isDark ? "rgba(30,144,255,0.10)" : "rgba(30,144,255,0.07)") : undefined }}>
                          <td style={{ ...td, fontFamily: "monospace", color: c.sectionIcon }}>{i + 1}</td>
                          <td style={td}><b>{r.name || "Untitled"}</b>{r.description ? <div style={{ color: c.dim, fontSize: 11.5 }}>{r.description}</div> : null}</td>
                          <td style={td}>{appliesTo(r)}</td>
                          <td style={td}>{d.kind ?? "—"}</td>
                          <td style={{ ...td, whiteSpace: "nowrap" }}>{when(r.updatedAt)}</td>
                          <td style={td}>{statusChip(statusOf(r))}</td>
                          <td style={td}>{validation(r, i)}</td>
                          <td style={{ ...td, whiteSpace: "nowrap" }} onClick={e => e.stopPropagation()}>
                            <span className="flex gap-1">
                              <IconBtn isDark={isDark} title="Move up" disabled={!!busy || i === 0} onClick={() => move(r.id, -1)}>↑</IconBtn>
                              <IconBtn isDark={isDark} title="Move down" disabled={!!busy || i === rules.length - 1} onClick={() => move(r.id, 1)}>↓</IconBtn>
                              <IconBtn isDark={isDark} title="Duplicate as a new rule (starts switched off)" disabled={!!busy || rules.length >= MAX_SAVED_RULES} onClick={() => duplicate(r.id)}>⧉</IconBtn>
                              <IconBtn isDark={isDark} title="Delete" danger disabled={!!busy} onClick={() => remove(r.id)}>✕</IconBtn>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          {removed.length > 0 && <div className="mt-2"><Note isDark={isDark} tone="warn">Deleted, not saved yet: {removed.map(r => r.name).join(", ")}.</Note></div>}
          {problems.length > 0 && <div className="mt-2"><Note isDark={isDark} tone="error">{problems.map(p => <div key={p}>{p}</div>)}</Note></div>}
          {analysis.overrides.length > 0 && (
            <div className="mt-2"><Note isDark={isDark} tone="warn">
              {analysis.overrides.map(o => <div key={o.ruleId}>#{o.position} <b>{o.ruleName}</b> has no effect on {o.products.join(", ")}: #{o.byPosition} {o.byName} runs later and starts again from {describeFormula(rules[o.byPosition - 1].formula).basis}.</div>)}
            </Note></div>
          )}
        </RecordSection>

        {/* C. Editor for the selected formula */}
        {sel && <RuleEditor key={sel.id} isDark={isDark} rule={sel} position={rules.indexOf(sel) + 1} count={rules.length} disabled={!!busy} currency={currency} onChange={p => patch(sel.id, p)} onClose={() => setSelected(null)} />}

        {/* D. Preview */}
        {ws && rules.length > 0 && <PreviewPanel isDark={isDark} rules={rules} currency={currency} />}

        <BusyLine isDark={isDark} label={busy} />
        {error && <Note isDark={isDark} tone="error">{error}</Note>}
        {notice && <Note isDark={isDark} tone="info">{notice}</Note>}

        {/* The ONE pricing procedure all formulas belong to */}
        {ws && (
          <RecordSection isDark={isDark} icon="layers" label="Salesforce pricing procedure" columns={0} index={6}
            right={canonical?.url ? <a href={canonical.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 600, fontSize: 12 }}>Open in Salesforce ↗</a> : null}
            description="All formulas belong to ONE pricing procedure: your org's default pricing plus one formula group per active formula. Each activation creates a new version of it; earlier versions are kept for rollback.">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {fact("Procedure", canonical ? <>{canonical.label} <span style={{ color: c.dim }}>({canonical.apiName})</span></> : "Not created yet (created on your first activation)")}
              {fact("Active version", canonical?.activeVersion ? `v${canonical.activeVersion.number}` : canonical ? <span style={{ color: "#F59E0B" }}>None active</span> : "—")}
              {fact("Formula groups", live ? enabledRules(live).length : canonical?.activeVersion ? "Unknown (built outside this app)" : "—")}
              {fact("Status", canonical?.activeVersion ? (needsActivation ? <span style={{ color: "#F59E0B" }}>Active; your latest changes aren&apos;t in it yet</span> : <span style={{ color: "#10B981" }}>✓ Active and up to date</span>) : "Not active")}
              {fact("Last synchronization", lastSync ? <span style={{ color: lastSync.ok ? "#10B981" : "#F59E0B" }}>{lastSync.ok ? "✓" : "!"} {when(lastSync.at)}{lastSync.versionNumber ? ` · v${lastSync.versionNumber}` : ""}</span> : "—")}
              {fact("Last validation", lastSync ? (lastSync.ok ? <span style={{ color: "#10B981" }}>✓ Passed</span> : <span style={{ color: "#F59E0B" }}>{lastSync.message}{lastSync.problems.length ? ` ${lastSync.problems.join(" ")}` : ""}</span>) : "—")}
            </div>
            {canonical && canonical.extras.length > 0 && <div className="mt-3"><Note isDark={isDark} tone="warn">Other combined formula procedures exist in this org and are NOT used by the app: {canonical.extras.join(", ")}. An admin can deactivate them.</Note></div>}
            {ws.legacy && <div className="mt-2 text-[11.5px]" style={{ color: c.dim }}>An older formulas-only procedure ({ws.legacy.label}{ws.legacy.activeVersion ? `, v${ws.legacy.activeVersion} active` : ""}) is no longer updated or used by quotes. An admin can deactivate it in Setup → Pricing Procedures.</div>}
          </RecordSection>
        )}

        {/* Version history + rollback */}
        {ws && canonical && canonical.versions.length > 0 && <VersionHistory isDark={isDark} ws={ws} disabled={!!busy || dirty} onChanged={w => { load(w); setNotice("Rolled back. The formula list now matches the active version."); }} />}

        {/* Quote routing setup + saved quote pricing */}
        {ws && (
          <details>
            <summary className="text-[12.5px] cursor-pointer py-2" style={{ color: t.accent, fontWeight: 600 }}>Quote routing setup and saved quote prices</summary>
            <QuoteRoutingSection isDark={isDark} index={8} formulasDirty={dirty} />
          </details>
        )}
      </RecordFormBody>
    </RecordFormShell>
  );
}

function IconBtn({ isDark, title, disabled, danger, onClick, children }: { isDark: boolean; title: string; disabled?: boolean; danger?: boolean; onClick: () => void; children: ReactNode }) {
  const c = recordFormColors(isDark);
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick}
      style={{ ...chipStyle(isDark), borderRadius: 7, padding: "2px 8px", color: danger ? c.error : undefined, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.45 : 1 }}>{children}</button>
  );
}

/* ── C. Formula configuration editor ── */
function RuleEditor({ isDark, rule, position, count, disabled, currency, onChange, onClose }: {
  isDark: boolean; rule: FormulaRule; position: number; count: number; disabled: boolean; currency: string | null;
  onChange: (p: Partial<FormulaRule>) => void; onClose: () => void;
}) {
  const c = recordFormColors(isDark);
  const input = recordInputStyle(isDark);
  const [words, setWords] = useState("");
  const [wordsNote, setWordsNote] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ProductHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const parsed = rule.formula.trim() ? parseFormula(rule.formula) : null;
  const d = describeFormula(rule.formula);
  const chip = chipStyle(isDark);
  const small: CSSProperties = { ...chip, borderRadius: 7, padding: "3px 8px", cursor: disabled ? "not-allowed" : "pointer" };

  const fromWords = () => {
    const r = formulaFromWords(words);
    if (!r) { setWordsNote("Couldn't read that. Try \"18% markup\", \"10% off when quantity is at least 5\", \"cost plus 25%\", or use the AI prompt at the top."); return; }
    setWordsNote(r.meaning);
    onChange({ formula: r.formula, name: rule.name || words.slice(0, 60) });
  };
  const search = async () => {
    setSearching(true);
    try { setHits((await api<{ products: ProductHit[] }>(`${BASE}/products?q=${encodeURIComponent(q)}`)).products); } catch { setHits([]); } finally { setSearching(false); }
  };

  return (
    <RecordSection isDark={isDark} icon="edit" label={`Edit formula #${position} of ${count}`} columns={0} index={2}
      right={<RecordGhostButton isDark={isDark} label="Close" icon="x" small onClick={onClose} />}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <RecordField isDark={isDark} label="1. Formula name" required help={false}>
            <input placeholder="e.g. Bulk laptop discount" value={rule.name} disabled={disabled} onChange={e => onChange({ name: e.target.value })} style={input} />
          </RecordField>
          <RecordField isDark={isDark} label="10. Status" help={false} hint={rule.enabled === false ? "Off: kept in the list, not built into Salesforce." : "On: built into the pricing procedure on the next activation."}>
            <CheckRow isDark={isDark} checked={rule.enabled !== false} onChange={v => onChange({ enabled: v })} disabled={disabled}>Enabled</CheckRow>
          </RecordField>
          <RecordField isDark={isDark} label="4. Business condition / description" span={2} help={false}>
            <input placeholder="e.g. Enterprise bundles: 10% off from 10 units" value={rule.description ?? ""} disabled={disabled} onChange={e => onChange({ description: e.target.value || undefined })} style={input} />
          </RecordField>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[11.5px] font-semibold" style={{ color: c.sectionLabel }}>2–3. Products</span>
          <div className="flex gap-1.5 flex-wrap items-center text-[12px]" style={{ color: c.text }}>
            {rule.products.length === 0 ? <b>All products</b> : rule.products.map(p => (
              <span key={p.id} style={chip} title={p.id}>{p.name}<button style={{ border: "none", background: "transparent", color: c.dim, cursor: "pointer", padding: 0, marginLeft: 4 }} disabled={disabled} onClick={() => onChange({ products: rule.products.filter(x => x.id !== p.id) })} aria-label={`Remove ${p.name}`}>×</button></span>
            ))}
          </div>
          <div className="flex gap-2 items-center">
            <input placeholder="Limit to products: search name or code" value={q} disabled={disabled} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void search(); }} style={{ ...input, flex: 1 }} />
            <RecordGhostButton isDark={isDark} label="Search" icon="search" disabled={disabled || searching} onClick={() => void search()} />
            {searching && <Spinner isDark={isDark} size={12} />}
          </div>
          {hits && (hits.length === 0 ? <div className="text-[11px]" style={{ color: c.dim }}>No active products found.</div> : (
            <div className="flex gap-1 flex-wrap">
              {hits.filter(h => !rule.products.some(p => p.id === h.id)).map(h => (
                <button key={h.id} style={small} disabled={disabled} onClick={() => onChange({ products: [...rule.products, { id: h.id, name: h.name }] })}>+ {h.name}{h.code ? ` (${h.code})` : ""}</button>
              ))}
            </div>
          ))}
        </div>

        <RecordField isDark={isDark} label="5. Formula: Net Unit Price =" required help={false} error={parsed && !parsed.ok ? parsed.error : undefined}
          hint={parsed?.ok ? `✓ Valid. Values: ${VARIABLES.map(v => v.label).join(", ")}. Functions: ${FUNCTIONS.join(", ")}.` : undefined}>
          <input placeholder="e.g. IF(Quantity >= 10, List Price * 0.9, List Price)" value={rule.formula} disabled={disabled} onChange={e => onChange({ formula: e.target.value })} style={{ ...input, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }} />
          <div className="flex gap-1 flex-wrap mt-2">
            {VARIABLES.map(v => <button key={v.tag} style={small} disabled={disabled} title={v.description} onClick={() => onChange({ formula: `${rule.formula}${rule.formula && !/[\s(]$/.test(rule.formula) ? " " : ""}${v.label}` })}>{v.label}</button>)}
          </div>
        </RecordField>
        <div className="flex gap-2 items-center flex-wrap">
          <input placeholder="Or describe just this formula, e.g. 10% off when quantity is at least 5" value={words} disabled={disabled} onChange={e => setWords(e.target.value)} onKeyDown={e => { if (e.key === "Enter") fromWords(); }} style={{ ...input, flex: 1, minWidth: 240 }} />
          <RecordOutlineButton isDark={isDark} label="Turn into formula" icon="sparkles" disabled={disabled || !words.trim()} onClick={fromWords} />
        </div>
        {wordsNote && <div className="text-[11.5px]" style={{ color: c.dim }}>{wordsNote}</div>}

        {d.ok && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg p-3" style={{ background: isDark ? "rgba(0,212,255,0.03)" : "rgba(246,250,255,0.9)", border: `1px solid ${isDark ? "rgba(0,212,255,0.10)" : "rgba(0,71,171,0.12)"}` }}>
            <Fact isDark={isDark} k="8. Pricing basis" v={`${d.basis}${d.buildsOnEarlier ? " (builds on earlier steps)" : d.basis === "List Price" ? " (replaces earlier price changes)" : ""}`} />
            <Fact isDark={isDark} k="9. Calculation order" v={`#${position} of ${count} (use ↑ ↓ in the list)`} />
            <Fact isDark={isDark} k="Condition" v={d.conditions.join("; ") || "Always"} />
            <Fact isDark={isDark} k="Type" v={`${d.kind}${d.percents.length ? ` (${d.percents.map(p => `${p > 0 ? "+" : ""}${p}%`).join(", ")})` : ""}${d.amounts.length ? ` · ${d.amounts.map(a => money(a, currency)).join(", ")}` : ""}`} />
          </div>
        )}

        <details>
          <summary className="text-[12px] cursor-pointer" style={{ color: c.sectionLabel, fontWeight: 600 }}>Advanced settings (Salesforce mapping)</summary>
          <div className="mt-2 flex flex-col gap-2 text-[12px]" style={{ color: c.text }}>
            <Table isDark={isDark} head={["", "Value"]} rows={[
              ["Salesforce formula", parsed?.ok ? <code key="f">{parsed.tags}</code> : "—"],
              ["6. Input variable mapping", d.ok ? (parseFormula(rule.formula) as { variables: string[] }).variables.map(tag => `${VARIABLES.find(v => v.tag === tag)?.label ?? tag} → ${tag}`).join(" · ") || "None (fixed values)" : "—"],
              ["7. Output variable mapping", "Net Unit Price → NetUnitPrice; then ItemNetTotalPrice = NetUnitPrice × LineItemQuantity"],
              ["Product filter", rule.products.length ? rule.products.map(p => `Product = ${p.id}`).join(" OR ") + " AND ItemPricingSource ≠ LastTransaction" : "ItemPricingSource ≠ LastTransaction (every product)"],
              ["Step group", <code key="g">{ruleGroupName(rule)}</code>],
              ["Rule id (stable)", <code key="i">{rule.id}</code>],
            ]} />
          </div>
        </details>
      </div>
    </RecordSection>
  );
}

function Fact({ isDark, k, v }: { isDark: boolean; k: string; v: ReactNode }) {
  const c = recordFormColors(isDark);
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: c.dim }}>{k}</span>
      <span className="text-[12.5px]" style={{ color: c.text }}>{v}</span>
    </div>
  );
}

/* ── D. Preview: app preview vs Salesforce check vs saved quote prices ── */
function PreviewPanel({ isDark, rules, currency }: { isDark: boolean; rules: FormulaRule[]; currency: string | null }) {
  const c = recordFormColors(isDark);
  const input = recordInputStyle(isDark);
  const products = useMemo(() => [...new Map(rules.flatMap(r => r.products).map(p => [p.id.slice(0, 15), p])).values()], [rules]);
  const [productId, setProductId] = useState<string>("");
  const [qty, setQty] = useState(1);
  const [list, setList] = useState(1000);
  const [net, setNet] = useState<string>("");
  const [cost, setCost] = useState(600);
  const pid = productId || products[0]?.id || "";
  const res = useMemo(() => previewLine(rules, { productId: pid === "*" ? null : pid || null, quantity: qty, listPrice: list, netUnitPrice: net.trim() ? Number(net) : null, unitCost: cost }), [rules, pid, qty, list, net, cost]);
  const label = (k: string) => <span className="text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: c.dim }}>{k}</span>;

  return (
    <RecordSection isDark={isDark} icon="activity" label="Preview" columns={0} index={3}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2 flex-wrap"><ProcedureBadge tone="neutral" label="1 · App preview" /><span className="text-[12px]" style={{ color: c.dim }}>Calculated in this app from your current (draft) formulas. Not a Salesforce result.</span></div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <label className="flex flex-col gap-1 col-span-2 sm:col-span-1">{label("Product")}
            <select value={pid} onChange={e => setProductId(e.target.value)} style={selectStyle(isDark)}>
              {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="*">Any other product</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">{label("Quantity")}<input type="number" min={0} value={qty} onChange={e => setQty(Number(e.target.value) || 0)} style={input} /></label>
          <label className="flex flex-col gap-1">{label("List Price")}<input type="number" value={list} onChange={e => setList(Number(e.target.value) || 0)} style={input} /></label>
          <label className="flex flex-col gap-1">{label("Net Unit Price before formulas")}<input type="number" placeholder="= List Price" value={net} onChange={e => setNet(e.target.value)} style={input} /></label>
          <label className="flex flex-col gap-1">{label("Unit Cost")}<input type="number" value={cost} onChange={e => setCost(Number(e.target.value) || 0)} style={input} /></label>
        </div>
        <Table isDark={isDark} head={["Step", "Formula", "Inputs", "Net Unit Price after it"]}
          rows={[
            ["Start", "Price after the org's standard pricing", "—", money(res.startUnitPrice, currency)],
            ...res.steps.map((s, i) => [i + 1, s.name, Object.entries(s.inputs).map(([k, v]) => `${k} ${k === "Quantity" ? v : money(v, currency)}`).join(" · ") || "—", s.error ? <span key="e" style={{ color: c.error }}>{s.error}</span> : money(s.result, currency)]),
          ]} empty="No formula applies to this product." />
        <div className="text-[13px]" style={{ color: c.text }}>Final unit price <b>{money(res.finalUnitPrice, currency)}</b> · Line total <b>{money(res.lineTotal, currency)}</b> <span style={{ color: c.dim }}>(× {qty}; term lines are then multiplied by the term in Salesforce)</span></div>

        <div className="flex items-center gap-2 flex-wrap pt-2" style={{ borderTop: `1px solid ${isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.10)"}` }}><ProcedureBadge tone="ok" label="2 · On quotes" /><span className="text-[12px]" style={{ color: c.dim }}>The real result: a quote whose Pricing Procedure is set to the formula procedure, priced and saved in Salesforce. Set it from the quote&apos;s Overview → Pricing Procedure.</span></div>
      </div>
    </RecordSection>
  );
}

/* ── Version history + rollback ── */
function VersionHistory({ isDark, ws, disabled, onChanged }: { isDark: boolean; ws: FormulaWorkspace; disabled: boolean; onChanged: (w: FormulaWorkspace) => void }) {
  const t = tokens(isDark);
  const c = recordFormColors(isDark);
  const canonical = ws.canonical!;
  const [target, setTarget] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const records = new Map((ws.saved.combined ?? []).filter(r => r.apiName === canonical.apiName).map(r => [r.versionNumber, r]));
  const rollback = async () => {
    if (target === null) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<{ active: boolean; warnings: string[] }>(`${BASE}/routing`, { body: { action: "rollback", versionNumber: target, confirm: true } });
      if (!r.active) throw new Error(r.warnings.join(" ") || "The version couldn't be activated.");
      onChanged(await api<FormulaWorkspace>(BASE)); setTarget(null); setConfirm(false);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <details>
      <summary className="text-[12.5px] cursor-pointer py-2" style={{ color: t.accent, fontWeight: 600 }}>Version history and rollback ({canonical.versions.length} versions)</summary>
      <RecordSection isDark={isDark} icon="clock" label={`${canonical.label}: versions`} columns={0} index={7}>
        <div className="flex flex-col gap-3">
          <Table isDark={isDark} head={["Version", "Status", "Created", "Formulas", ""]} rows={canonical.versions.map(v => {
            const rec = records.get(v.number);
            return [`v${v.number}`, v.active ? <span key="a" style={{ color: "#10B981" }}>✓ Active</span> : "Inactive", rec ? when(rec.at) : when(v.lastModified),
              rec ? enabledRules(rec.rules).map(r => r.name).join(", ") : <span key="u" style={{ color: c.dim }}>No app record</span>,
              v.active ? "" : <RecordGhostButton key="r" isDark={isDark} label="Restore…" icon="refresh" small disabled={disabled || busy} onClick={() => { setTarget(v.number); setConfirm(false); }} />];
          })} />
          {disabled && <div className="text-[11.5px]" style={{ color: c.dim }}>Save or discard your changes before restoring a version.</div>}
          {target !== null && (
            <div className="flex flex-col gap-2">
              <CheckRow isDark={isDark} checked={confirm} onChange={setConfirm}>Make version {target} the active one again. Quotes set to this procedure are priced with it from their next pricing; the formula list is restored to what that version contains.</CheckRow>
              <div className="flex gap-2"><RecordPrimaryButton isDark={isDark} label={`Restore version ${target}`} icon="refresh" disabled={!confirm || busy} busy={busy} busyLabel="Restoring…" onClick={rollback} /><RecordGhostButton isDark={isDark} label="Cancel" icon="x" onClick={() => setTarget(null)} /></div>
            </div>
          )}
          {err && <Note isDark={isDark} tone="error">{err}</Note>}
        </div>
      </RecordSection>
    </details>
  );
}
