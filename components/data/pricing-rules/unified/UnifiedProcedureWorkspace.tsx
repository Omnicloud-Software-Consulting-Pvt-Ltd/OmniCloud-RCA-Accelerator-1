"use client";

import { useState } from "react";
import { Table, api } from "../attribute-combination/ui";
import { Z } from "@/lib/ui/overlay";
import RulesEditor, { rulesChanged } from "./RulesEditor";
import {
  RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordField, RecordAiPrompt,
  RecordPrimaryButton, RecordOutlineButton, RecordNotice, RecordInput, RecordTextarea, recordFormColors,
} from "@/components/forms/RecordForm";
import type { Analysis, CreateResult } from "@/lib/pricing-rules/unified/server/generator";
import { NATIVE_TECHNIQUES, describeAttributeRule, describeBands, describeRow, operationFormula, quantityText, type Operation, type Requirement } from "@/lib/pricing-rules/unified/model";

const BASE = "/api/pricing-rules/unified";
const STEPS = [{ id: "describe", label: "Describe" }, { id: "review", label: "Preview" }, { id: "create", label: "Create" }];
/** Same update as the Reusable Bundle card's "Price These Components Separately" (ProductRelatedComponent.DoesBundlePriceIncludeChild = false). */
const COMPONENT_PRICING = "/api/pricing-rules/bundle-shared/component-pricing";

/** A bundle component whose price is still included in its bundle's price (Salesforce prices that line at 0). */
type SeparateItem = { key: string; bundleId: string; bundleName: string; productId: string; productName: string; parentProductId?: string; parentName?: string; adjusted: boolean };
const separateKey = (parentId: string, productId: string) => `${parentId.slice(0, 15)}|${productId.slice(0, 15)}`;

/** Every included component of the bundles the requirement prices (each once, under the first bundle that lists it). */
function includedComponents(analysis: Analysis | null): SeparateItem[] {
  const seen = new Set<string>(); const out: SeparateItem[] = [];
  for (const r of analysis?.nativeRows ?? []) {
    const b = r.bundle; if (!b) continue;
    for (const x of b.included ?? []) {
      const key = separateKey(x.parentProductId ?? b.id, x.productId);
      const prev = out.find(o => o.key === key);
      if (prev) { prev.adjusted = prev.adjusted || x.adjusted; continue; }
      if (seen.has(key)) continue; seen.add(key);
      out.push({ key, bundleId: b.id, bundleName: b.name, productId: x.productId, productName: x.productName, parentProductId: x.parentProductId, parentName: x.parentName, adjusted: x.adjusted });
    }
  }
  return out;
}

/**
 * Unified Pricing Procedure Generator: business requirement → AI analysis (techniques, conditions, operations, order,
 * questions) → preview of the ONE procedure built from the org's default procedure → Create in Salesforce (validate,
 * deploy, verify, activate) only when the user clicks Create. Shared Record Form kit layout.
 */
export default function UnifiedProcedureWorkspace({ isDark, onCancel }: { isDark: boolean; onCancel?: () => void }) {
  const c = recordFormColors(isDark);
  const [prompt, setPrompt] = useState("");
  const [analysis, setAnalysis] = useState<(Analysis & { source: string }) | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CreateResult | null>(null);
  // "Price components separately" step: opens on its own when a bundle rule names a bundle whose components are still
  // included in the bundle price. Components the user leaves unticked (and has no rule for) aren't asked about again.
  /** Components the user unticked (everything is ticked by default) and the list the pop-up was last closed for. */
  const [separateOff, setSeparateOff] = useState<Set<string>>(new Set());
  const [separateClosedFor, setSeparateClosedFor] = useState<string | null>(null);
  const [separateSkipped, setSeparateSkipped] = useState<Set<string>>(new Set());
  const [separateBusy, setSeparateBusy] = useState(false);
  const [separateError, setSeparateError] = useState<string | null>(null);
  const included = includedComponents(analysis);
  const needsSeparate = included.filter(x => x.adjusted || !separateSkipped.has(x.key));
  const needsKey = needsSeparate.map(x => x.key).join(",");
  const separateOpen = !!needsKey && !result && separateClosedFor !== needsKey;
  const ticked = (x: SeparateItem) => x.adjusted || !separateOff.has(x.key);
  const openSeparate = () => { setSeparateOff(new Set()); setSeparateError(null); setSeparateClosedFor(null); };

  /** Unapplied edits from "Edit pricing rules" (null = none). */
  const [draft, setDraft] = useState<Operation[] | null>(null);
  /** Which review sections are open; Procedure, Operations and the rule editor are always shown. */
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const fold = (k: string) => ({ open: !!open[k], onToggle: () => setOpen(o => ({ ...o, [k]: !o[k] })) });

  const run = async (label: string, body: Record<string, unknown>) => {
    setBusy(label); setError(null); setResult(null);
    try {
      const a = await api<Analysis & { source: string }>(`${BASE}/analyze`, { body });
      setAnalysis(a); setName(a.requirement.procedureName); setAnswers({}); setDraft(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const analyzePrompt = () => run("Analyzing", { prompt });
  const answerQuestions = () => analysis && run("Analyzing", { prompt, answers: analysis.requirement.questions.map((q, i) => ({ question: q, answer: answers[i] ?? "" })) });
  const recheck = (patch: Partial<Requirement>) => analysis && run("Checking", { requirement: { ...analysis.requirement, procedureName: name, ...patch } });
  /** Prices the ticked components separately (one update per bundle, only that bundle's own rows), then checks the requirement again. */
  const priceSeparately = async () => {
    const chosen = needsSeparate.filter(ticked);
    if (!chosen.length) { setSeparateError("Tick at least one component, or click Not now."); return; }
    setSeparateBusy(true); setSeparateError(null);
    try {
      for (const bundleId of [...new Set(chosen.map(x => x.bundleId))]) {
        const items = chosen.filter(x => x.bundleId === bundleId);
        await api(COMPONENT_PRICING, { body: { bundleId, components: items.map(x => ({ productId: x.productId, parentProductId: x.parentProductId ?? null })), confirm: true } });
      }
      setSeparateSkipped(s => new Set([...s, ...needsSeparate.filter(x => !ticked(x)).map(x => x.key)]));
      setSeparateClosedFor(chosen.map(x => x.key).join(","));
      await recheck({});
    } catch (e) { setSeparateError(e instanceof Error ? e.message : String(e)); } finally { setSeparateBusy(false); }
  };
  const skipSeparate = () => {
    setSeparateSkipped(s => new Set([...s, ...needsSeparate.filter(x => !x.adjusted).map(x => x.key)]));
    setSeparateClosedFor(needsSeparate.filter(x => x.adjusted).map(x => x.key).join(","));
  };
  const createNow = async () => {
    if (!analysis) return;
    setBusy("Creating"); setError(null);
    try { setResult(await api<CreateResult>(`${BASE}/create`, { body: { confirm: true, prompt, requirement: { ...analysis.requirement, procedureName: name } } })); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };

  const req = analysis?.requirement;
  const nameChanged = !!analysis && name.trim() !== analysis.requirement.procedureName;
  const rulesDirty = !!analysis && rulesChanged(draft, analysis.requirement.operations);
  const activeStep = result ? "create" : analysis ? "review" : "describe";
  const opLine = (o: Operation) => {
    if (o.type === "native") {
      const plan = analysis?.nativeRows.find(r => r.opId === o.id);
      if (plan && o.rows?.bands) return { what: `${o.name || NATIVE_TECHNIQUES[o.technique].label} (${NATIVE_TECHNIQUES[o.technique].label}, no formula)`, lines: plan.products.map(p => `${p.name} · ${p.sellingModels.map(m => m.name).join("/")}`).join(", ") || "No matching product (see Checks)", calc: describeBands(o.rows.bands) };
      if (plan && o.rows?.attribute) return { what: `${o.name || NATIVE_TECHNIQUES.attribute.label} (${NATIVE_TECHNIQUES.attribute.label}, no formula)`, lines: plan.attribute?.productName ?? o.rows.attribute.productName, calc: o.rows.attribute.rules.map(describeAttributeRule).join("; ") };
      if (plan && o.rows?.bundle) return { what: `${o.name || NATIVE_TECHNIQUES.bundle.label} (${NATIVE_TECHNIQUES.bundle.label}, no formula)`, lines: plan.bundle?.name ?? o.rows.bundle.bundleName, calc: [...o.rows.bundle.components.map(c => `${c.productName}${c.parentName ? ` (in ${c.parentName})` : ""}: ${describeRow(c)}`), ...(o.rows.bundle.whole ? [`whole bundle: ${describeRow(o.rows.bundle.whole)}`] : [])].join("; ") };
      return { what: NATIVE_TECHNIQUES[o.technique].label, lines: o.technique === "manualDiscount" ? "Lines where the rep types a discount" : "Products with rows in its price adjustment schedule", calc: o.description || "Salesforce standard calculation" };
    }
    const s = analysis?.scopes[o.id];
    const lines = [s?.products.length ? s.products.map(p => p.name).join(", ") : s?.problems.length ? "No matching product (see Checks)" : "Every product", s?.sellingModelTypes.length ? s.sellingModelTypes.join("/") : "", quantityText(s?.quantity ?? null), s?.excludedProducts?.length ? `except ${s.excludedProducts.map(p => p.name).join(", ")}` : ""].filter(Boolean).join(" · ");
    return { what: o.name, lines, calc: `Net Unit Price = ${operationFormula(o.op, o.scope.quantity)}` };
  };

  return (
    <RecordFormShell
      header={<RecordFormHeader isDark={isDark} icon="layers" title="Unified Pricing Procedure Generator" subtitle="One Salesforce pricing procedure from a business requirement" onCancel={onCancel} cancelLabel="Pricing Rules" steps={STEPS} activeStep={activeStep} />}
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onCancel} note={result?.active ? "Created and active in Salesforce" : "Nothing is created until you click Create in Salesforce"}>
          {analysis && nameChanged && <RecordOutlineButton isDark={isDark} label="Check name" icon="refresh" disabled={!!busy} onClick={() => recheck({})} />}
          <RecordPrimaryButton isDark={isDark} label="Create in Salesforce" icon="check" busy={busy === "Creating"} busyLabel="Creating…"
            disabled={!analysis || !analysis.canCreate || nameChanged || rulesDirty || !!busy || !!result?.active || separateOpen || separateBusy} onClick={createNow} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        <RecordAiPrompt isDark={isDark} subject="pricing requirement" prompt={prompt} onPromptChange={setPrompt} onGenerate={analyzePrompt}
          generating={busy === "Analyzing"} generateLabel="Analyze requirement" rows={5}
          placeholder="Describe how prices should be calculated: which techniques, which products or product groups, discounts, conditions and their order."
          status={<span className="text-[10.5px]" style={{ color: c.dim }}>The AI lists the techniques, conditions and operations in calculation order and asks when something is unclear. Nothing is created in Salesforce until you review the preview and click Create.</span>} />

        {error && <RecordNotice isDark={isDark} tone="error">{error}</RecordNotice>}
        {busy && busy !== "Creating" && <RecordNotice isDark={isDark}>{busy}…</RecordNotice>}

        {analysis && req && (
          <>
            {req.questions.length > 0 && (
              <RecordSection isDark={isDark} icon="info" label="Questions from the AI" columns={1} description="Answer them so the procedure prices exactly as intended. Nothing can be created while questions are open.">
                {req.questions.map((q, i) => (
                  <RecordField key={i} isDark={isDark} label={q} help={false}>
                    <RecordTextarea isDark={isDark} rows={2} value={answers[i] ?? ""} onChange={v => setAnswers(a => ({ ...a, [i]: v }))} />
                  </RecordField>
                ))}
                <div className="flex gap-2">
                  <RecordPrimaryButton isDark={isDark} label="Analyze with my answers" icon="refresh" disabled={!!busy || !Object.values(answers).some(a => a.trim())} onClick={answerQuestions} />
                  <RecordOutlineButton isDark={isDark} label="Continue without answering" icon="check" disabled={!!busy} onClick={() => recheck({ questions: [] })} />
                </div>
              </RecordSection>
            )}

            <RecordSection isDark={isDark} icon="layers" label="Procedure" columns={2}>
              <RecordField isDark={isDark} label="Procedure name" required help={false} hint={`API name: ${analysis.apiName}`} error={analysis.nameTaken ? "A procedure with this name already exists. Choose another name." : undefined}>
                <RecordInput isDark={isDark} value={name} onChange={setName} />
              </RecordField>
              <RecordField isDark={isDark} label="Built from" help={false}>
                <div className="text-[12px]" style={{ color: c.text }}>{analysis.defaultProcedure.label ?? analysis.defaultProcedure.apiName} (version {analysis.defaultProcedure.versionNumber}) · context {analysis.defaultProcedure.contextDefinition}</div>
              </RecordField>
              {req.summary && <RecordField isDark={isDark} label="What it does" span={2} help={false}><div className="text-[12px]" style={{ color: c.text }}>{req.summary}</div></RecordField>}
            </RecordSection>

            <RecordSection isDark={isDark} icon="list" label="Operations in calculation order" columns={1}>
              <Table isDark={isDark} head={["#", "Operation", "Lines", "Calculation"]} empty="No operations."
                rows={req.operations.map((o, i) => { const l = opLine(o); return [String(i + 1), l.what, l.lines, l.calc]; })} />
              {Object.values(analysis.scopes).flatMap(s => s.sources.filter(x => x.startsWith("The matching products"))).map((n, i) => <RecordNotice key={i} isDark={isDark} tone="warn">{n}</RecordNotice>)}
            </RecordSection>

            <RecordSection isDark={isDark} icon="edit" label="Edit pricing rules" columns={1}
              description="Change products, quantities, discounts, attribute prices, bundle components and formulas, or add products with Add product. Apply changes re-checks the preview (no AI); Create uses exactly these rules.">
              <RulesEditor isDark={isDark} operations={req.operations} draft={draft} onDraft={setDraft} busy={!!busy}
                onApply={operations => recheck({ operations })} />
            </RecordSection>

            {analysis.nativeRows.some(r => !r.problems.length) && (
              <RecordSection isDark={isDark} icon="layers" label="Pricing rows written on Create" columns={1} collapsible={fold("rows")}
                description="Native pricing instead of formulas: these rows go into the org's own tier / volume / attribute / bundle schedules (the ones the default procedure reads) before the procedure is deployed.">
                <Table isDark={isDark} head={["Rule", "Product / bundle", "Selling models", "Rows", "Existing rows replaced"]}
                  rows={analysis.nativeRows.filter(r => !r.problems.length).flatMap(r => r.attribute
                    ? [[r.title, r.attribute.productName, "All", r.summary, r.attribute.replaces ? String(r.attribute.replaces) : "—"]]
                    : r.bundle
                    ? [[r.title, r.bundle.name, "—", r.summary, r.bundle.replaces ? String(r.bundle.replaces) : "—"]]
                    : r.products.map(p => [r.title, p.name, p.sellingModels.map(m => m.name).join(", "), r.summary, p.replaces ? String(p.replaces) : "—"]))} />
              </RecordSection>
            )}

            {analysis.readiness.length > 0 && (
              <RecordSection isDark={isDark} icon="check-circle" label="Salesforce pricing data" columns={1} collapsible={fold("data")}>
                <Table isDark={isDark} head={["Technique", "In default procedure", "Status"]} rows={analysis.readiness.map(r => [r.label, r.inDefault ? "Yes" : "No", r.note])} />
              </RecordSection>
            )}

            {analysis.build.steps.length > 0 && (
              <RecordSection isDark={isDark} icon="layers" label="Procedure steps" columns={1} collapsible={fold("steps")} description="Copied from the default procedure unless marked New. Steps of techniques you didn't ask for are left out.">
                <Table isDark={isDark} head={["#", "Step", "Source", "What it does"]}
                  rows={analysis.build.steps.map(s => [String(s.sequence), s.label, s.origin === "custom" ? "New" : "Default", s.detail])} />
                {analysis.build.removed.length > 0 && <RecordNotice isDark={isDark}>Left out: {analysis.build.removed.map(r => `${r.label} (${NATIVE_TECHNIQUES[r.technique].label})`).join(", ")}.</RecordNotice>}
              </RecordSection>
            )}

            {(analysis.problems.length > 0 || req.notes.length > 0 || analysis.build.warnings.length > 0) && (
              <RecordSection isDark={isDark} icon="alert" label="Checks" columns={1} collapsible={fold("checks")}
                right={analysis.problems.length > 0 ? <span className="text-[11px] font-semibold" style={{ color: c.error }}>{analysis.problems.length} to fix</span> : undefined}>
                {analysis.problems.map((p, i) => <RecordNotice key={`p${i}`} isDark={isDark} tone="error">{p}</RecordNotice>)}
                {req.notes.map((n, i) => <RecordNotice key={`n${i}`} isDark={isDark} tone="warn">{n}</RecordNotice>)}
                {analysis.build.warnings.map((w, i) => <RecordNotice key={`w${i}`} isDark={isDark}>{w}</RecordNotice>)}
              </RecordSection>
            )}
            {needsSeparate.length > 0 && !separateOpen && !result && (
              <RecordNotice isDark={isDark} tone={needsSeparate.some(x => x.adjusted) ? "error" : "warn"}
                action={<RecordOutlineButton isDark={isDark} label="Price components separately" icon="check" disabled={!!busy || separateBusy} onClick={openSeparate} />}>
                {needsSeparate.length} bundle component{needsSeparate.length === 1 ? " is" : "s are"} still included in the bundle price, so Salesforce prices {needsSeparate.length === 1 ? "it" : "them"} at 0 and bundle rules can&apos;t change {needsSeparate.length === 1 ? "it" : "them"}.
              </RecordNotice>
            )}
            {analysis.canCreate && !result && <RecordNotice isDark={isDark} tone="success">Ready. Click Create in Salesforce to validate, deploy, check and activate this one procedure.</RecordNotice>}
          </>
        )}

        {busy === "Creating" && <RecordNotice isDark={isDark}>Creating in Salesforce: validating, deploying, checking and activating. This can take a few minutes…</RecordNotice>}
        {result && (
          <RecordSection isDark={isDark} icon="check-circle" label="Result" columns={1}>
            {[["Validated by Salesforce", result.validated] as const].map(([l, ok]) => (
              <div key={String(l)} className="text-[12px]" style={{ color: ok ? "#00C875" : c.dim }}>{ok ? "✓" : "–"} {String(l)}</div>
            ))}
            {(result.rowSteps ?? []).map((s, i) => (
              <div key={`r${i}`} className="text-[12px]" style={{ color: s.ok ? "#00C875" : "#E2445C" }}>{s.ok ? "✓" : "✗"} {s.label}{s.detail ? ` — ${s.detail}` : ""}</div>
            ))}
            {[["Deployed", result.deployed], ["Checked step by step", result.verified], ["Active", result.active]].map(([l, ok]) => (
              <div key={String(l)} className="text-[12px]" style={{ color: ok ? "#00C875" : c.dim }}>{ok ? "✓" : "–"} {String(l)}</div>
            ))}
            {result.url && <a className="text-[12px] underline" style={{ color: c.text }} href={result.url} target="_blank" rel="noreferrer">Open {result.apiName} in Salesforce</a>}
            {result.errors.map((e, i) => <RecordNotice key={`e${i}`} isDark={isDark} tone="error">{e}</RecordNotice>)}
            {result.warnings.map((w, i) => <RecordNotice key={`w${i}`} isDark={isDark} tone="warn">{w}</RecordNotice>)}
            {result.active && <RecordNotice isDark={isDark}>Quotes use this procedure only when they are routed to it (pricing procedure plan or a quote&apos;s procedure). The default procedure is unchanged.</RecordNotice>}
          </RecordSection>
        )}
      </RecordFormBody>
      {separateOpen && needsSeparate.length > 0 && (
        <div role="dialog" aria-modal="true" aria-label="Price components separately" className="fixed inset-0 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.45)", zIndex: Z.dialog }}>
          <div className="w-full max-w-2xl rounded-xl shadow-2xl flex flex-col max-h-[85vh]" style={{ background: isDark ? "#1b1f2a" : "#ffffff", color: c.text, border: `1px solid ${isDark ? "#2c3344" : "#e3e7ef"}` }}>
            <div className="px-5 pt-4 pb-2">
              <div className="text-[15px] font-semibold">Price components separately</div>
              <div className="text-[12px] mt-1" style={{ color: c.dim }}>
                These components are included in their bundle&apos;s price, so Salesforce prices them at 0 and the bundle pricing in this requirement can&apos;t change them. To continue, price them separately: each one is then charged on top of the bundle&apos;s own price. Only these bundles&apos; component settings change in Salesforce.
              </div>
            </div>
            <div className="px-5 py-2 overflow-auto">
              <Table isDark={isDark} head={["Price separately", "Component", "Inside", "Why"]}
                rows={needsSeparate.map(x => [
                  <input key="c" type="checkbox" aria-label={`Price ${x.productName} separately`} checked={ticked(x)} disabled={x.adjusted || separateBusy}
                    onChange={() => setSeparateOff(s => { const n = new Set(s); if (n.has(x.key)) n.delete(x.key); else n.add(x.key); return n; })} />,
                  x.productName,
                  x.parentName && x.parentName !== x.bundleName ? `${x.parentName} (in ${x.bundleName})` : x.bundleName,
                  x.adjusted ? "Required: your requirement has a bundle rule for it" : "Recommended: otherwise it is priced at 0",
                ])} />
              {separateError && <div className="mt-2"><RecordNotice isDark={isDark} tone="error">{separateError}</RecordNotice></div>}
            </div>
            <div className="px-5 py-3 flex justify-end gap-2" style={{ borderTop: `1px solid ${isDark ? "#2c3344" : "#e3e7ef"}` }}>
              <RecordOutlineButton isDark={isDark} label="Not now" icon="x" disabled={separateBusy} onClick={skipSeparate} />
              <RecordPrimaryButton isDark={isDark} label="Update" icon="check" busy={separateBusy} busyLabel="Updating…" disabled={separateBusy} onClick={priceSeparately} />
            </div>
          </div>
        </div>
      )}
    </RecordFormShell>
  );
}
