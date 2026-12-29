"use client";

import { useMemo, useState, type ReactNode } from "react";
import { tokens, inputStyle, PrimaryButton, GhostButton, ErrorPanel, CodeBlock } from "@/components/data/quotes/shared";
import { Panel, useBillingData } from "@/components/data/billing/billingUi";
import { RecordPreviewScreen, RecordSuccessScreen } from "@/components/forms/RecordReview";
import { Notice } from "@/components/data/ramp/rampUi";
import { quoteApiPost, toErrorPanelData, type ErrorPanelDataLike } from "@/lib/quotes/client/apiClient";
import type { BillingNavTarget } from "@/lib/billing/client";
import {
  DEFAULT_BLUEPRINT_OPTIONS, emptyBlueprint, findStep, requestCount, validateBlueprint, GRAPH_LIMIT, blueprintGroups, stageIndex,
  type BlueprintIssue, type BlueprintStep, type DroBlueprint,
} from "@/lib/dro/blueprint";
import { useRecordNotify } from "@/components/notifications/useRecordNotify";
import { DRO_TEMPLATES } from "@/lib/dro/templates";
import { DRO_STEP_TYPES, droModuleForSobject } from "@/lib/dro/modules";
import { dependencyGraph } from "@/lib/dro/orchestration";
import type { DroBuilderOptions, DroCreatedRecord, DroResolution } from "@/lib/dro/types";
import { StageGraph, type GraphNode } from "./droUi";
import ConditionEditor from "./DroConditionEditor";
import { JsonPreviewSection, RecordAiPrompt, RecordFormBody, RecordFormFooter, RecordFormHeader, RecordFormShell, RecordSection } from "@/components/forms/RecordForm";

type Validation = { issues: BlueprintIssue[]; resolutions: DroResolution[]; requestPreview: unknown[] };
type CreateResult = { success: boolean; created: DroCreatedRecord[]; errors: string[]; issues: BlueprintIssue[]; technical?: unknown };

const nextKey = (bp: DroBlueprint) => { let i = bp.steps.length + 1; while (bp.steps.some(s => s.key === `s${i}`)) i++; return `s${i}`; };

/**
 * ORCHESTRATION PLAN BUILDER — the whole orchestration design in one place: describe it (AI), start from a template, or fill the form.
 * The blueprint is always editable; checks run as you type, "Validate with Salesforce" resolves every flow / integration / queue /
 * product name in the connected org and shows the exact request, and Create sends ONE all-or-nothing Composite request.
 */
export default function DroPlanBuilder({ isDark, onNavigate }: { isDark: boolean; onNavigate: (t: BillingNavTarget) => void }) {
  const t = tokens(isDark);
  const opts = useBillingData<DroBuilderOptions>("Load builder options", "/api/dro/builder/options");
  const o = opts.data?.options ?? DEFAULT_BLUEPRINT_OPTIONS;
  const [bp, setBp] = useState<DroBlueprint | null>(null);
  const [prompt, setPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNotes, setAiNotes] = useState<string[]>([]);
  const [error, setError] = useState<ErrorPanelDataLike | null>(null);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [validating, setValidating] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<CreateResult | null>(null);
  const note = useRecordNotify();

  const local = useMemo(() => (bp ? validateBlueprint(bp, o) : []), [bp, o]);
  const errors = local.filter(i => i.severity === "error");
  const serverErrors = validation?.issues.filter(i => i.severity === "error") ?? [];

  const edit = (f: (b: DroBlueprint) => DroBlueprint) => { setBp(b => (b ? f(structuredClone(b)) : b)); setValidation(null); setResult(null); };
  const start = (b: DroBlueprint, notes: string[] = []) => { setBp(b); setAiNotes(notes); setValidation(null); setResult(null); setError(null); };

  async function generate() {
    setAiBusy(true); setError(null);
    try {
      const r = await quoteApiPost<{ blueprint: DroBlueprint; notes: string[]; validation: Validation }>("Design orchestration with AI", "/api/dro/builder/ai", { prompt });
      start(r.blueprint, r.notes); setValidation(r.validation);
    } catch (e) { setError(toErrorPanelData(e, "AI design failed")); }
    finally { setAiBusy(false); }
  }
  async function validate() {
    if (!bp) return;
    setValidating(true); setError(null);
    try { setValidation(await quoteApiPost<Validation>("Validate orchestration", "/api/dro/builder/validate", { blueprint: bp })); }
    catch (e) { setError(toErrorPanelData(e, "Validation failed")); }
    finally { setValidating(false); }
  }
  async function create() {
    if (!bp) return;
    setCreating(true); setError(null);
    try {
      const r = await quoteApiPost<CreateResult>("Create orchestration", "/api/dro/builder/create", { blueprint: bp, confirm: true });
      setResult(r);
      // Success → Record Created screen; a rejected create stays on the Preview Record screen with Salesforce's errors.
      if (r.success) setConfirm(false);
      if (r.success) {
        const grp = r.created.find(c => c.sobject === "FulfillmentStepDefinitionGroup");
        note.success("Orchestration Created Successfully", `${blueprintGroups(bp).map(g => g.name).join(" → ")} and ${r.created.length - blueprintGroups(bp).length} related records (steps, dependencies, scenarios, rules) were created in Salesforce.`, [...(grp ? [grp] : []), ...r.created.filter(c => c !== grp)].map(c => ({ sobject: c.sobject, id: c.id, name: c.label })), "Dynamic Revenue Orchestrator");
      } else note.error("Orchestration Not Created", [...r.errors, ...r.issues.filter(i => i.severity === "error").map(i => i.message)].join(" "), [], "Dynamic Revenue Orchestrator");
    }
    catch (e) { setError(toErrorPanelData(e, "Create failed")); note.error("Orchestration Not Created", e instanceof Error ? e.message : String(e), [], "Dynamic Revenue Orchestrator"); }
    finally { setCreating(false); }
  }

  if (!bp) {
    return (
      <RecordFormShell style={{ flex: 1, minHeight: 0 }} header={<RecordFormHeader isDark={isDark} icon="layers" color="#7C83FF" title="New Orchestration Plan" subtitle="Describe it to the AI, start from a template, or build it by hand — nothing is created until you validate and confirm" />}>
      <RecordFormBody>
        <RecordAiPrompt isDark={isDark} subject="fulfillment flow" prompt={prompt} onPromptChange={setPrompt} onGenerate={generate} generating={aiBusy} generateLabel="Design with AI" rows={6} placeholder={DRO_TEMPLATES[0].prompt}
          status={<span style={{ fontSize: 10.5, color: t.dim }}>Nothing is created until you review, validate and confirm.</span>}>
          <div style={{ fontSize: 11.5, color: t.body }}>Say what happens after an order is placed, in order — who or what does each step, what waits for what, which products and order actions it applies to, how long steps should take and how failures are retried. Name the real flows, integrations and queues from your org; the AI never invents them.</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {DRO_TEMPLATES.map(x => <button key={x.id} onClick={() => setPrompt(x.prompt)} style={{ fontSize: 11.5, padding: "4px 10px", borderRadius: 999, border: `1px solid ${t.border}`, background: t.surface, color: t.body, cursor: "pointer" }}>Example: {x.label}</button>)}
          </div>
        </RecordAiPrompt>
        {error && <ErrorPanel isDark={isDark} error={error} />}
        <RecordSection isDark={isDark} index={1} columns={0} label="Or start from a template" icon="layers">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 10 }}>
            {DRO_TEMPLATES.map(x => (
              <button key={x.id} onClick={() => start(x.blueprint())} style={{ textAlign: "left", display: "flex", flexDirection: "column", gap: 4, padding: 12, borderRadius: 12, border: `1px solid ${t.border}`, background: t.surfaceAlt, color: t.body, cursor: "pointer" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>{x.label}</span>
                <span style={{ fontSize: 11.5, color: t.dim }}>{x.summary}</span>
              </button>
            ))}
            <button onClick={() => start({ ...emptyBlueprint(), steps: [{ key: "s1", name: "", stepType: "ManualTask", scope: "Plan" }] })} style={{ textAlign: "left", display: "flex", flexDirection: "column", gap: 4, padding: 12, borderRadius: 12, border: `1px dashed ${t.borderBright}`, background: t.surface, color: t.body, cursor: "pointer" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>Blank — build it by hand</span>
              <span style={{ fontSize: 11.5, color: t.dim }}>Fill every field yourself.</span>
            </button>
          </div>
        </RecordSection>
        <JsonPreviewSection isDark={isDark} data={{ request: "POST /api/dro/builder/ai", body: { prompt } }} />
      </RecordFormBody>
      </RecordFormShell>
    );
  }

  const stepOptions = bp.steps.map(s => ({ value: s.key, label: s.name || `(step ${s.key})` }));
  const graph = dependencyGraph(bp.steps.map(s => s.key), bp.dependencies.map(d => ({ from: findStep(bp, d.dependsOn)?.key ?? d.dependsOn, to: findStep(bp, d.step)?.key ?? d.step })));
  const stages = blueprintGroups(bp);
  const multi = stages.length > 1;
  const stageLabel = (i: number) => `Stage ${i + 1}: ${stages[i]?.name || "(unnamed)"}`;
  const nodes = new Map<string, GraphNode>(bp.steps.map(s => [s.key, { id: s.key, title: s.name || s.key, subtitle: `${DRO_STEP_TYPES.find(x => x.value === s.stepType)?.label ?? s.stepType}${multi ? ` · ${stages[stageIndex(bp, s.stage)]?.name ?? ""}` : ""}` }]));
  const stageSelect = (value: string | null | undefined, onChange: (v: string | null) => void, label: string, allLabel?: string) => (
    <select aria-label={label} value={(() => { const idx = value?.trim() ? stageIndex(bp, value) : allLabel ? -1 : 0; return idx < 0 || (idx === 0 && !allLabel) ? "" : stages[idx]?.name ?? ""; })()} onChange={e => onChange(e.target.value || null)} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "0 1 auto" }}>
      {allLabel && <option value="">{allLabel}</option>}
      {stages.map((g, i) => <option key={i} value={i === 0 && !allLabel ? "" : g.name}>{stageLabel(i)}</option>)}
    </select>
  );
  const issuesAt = (prefix: string, exact = false) => [...local, ...(validation?.issues ?? [])].filter(i => i.path === prefix || (!exact && i.path.startsWith(`${prefix}.`)));
  const sel = (value: string | null | undefined, onChange: (v: string) => void, values: string[], label: string, allowEmpty = true) => (
    <select aria-label={label} value={value ?? ""} onChange={e => onChange(e.target.value)} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "0 1 auto" }}>
      {allowEmpty && <option value="">—</option>}
      {values.map(v => <option key={v} value={v}>{v}</option>)}
    </select>
  );
  const text = (value: string | null | undefined, onChange: (v: string) => void, label: string, placeholder?: string, list?: string) => (
    <input aria-label={label} list={list} value={value ?? ""} placeholder={placeholder} onChange={e => onChange(e.target.value)} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "1 1 170px", minWidth: 120 }} />
  );
  const num = (value: number | null | undefined, onChange: (v: number | null) => void, label: string) => (
    <input aria-label={label} type="number" min={0} step={1} value={value ?? ""} onChange={e => onChange(e.target.value === "" ? null : Number(e.target.value))} style={{ ...inputStyle(t), padding: "6px 8px", width: 80 }} />
  );
  const setStep = (i: number, patch: Partial<BlueprintStep>) => edit(b => { b.steps[i] = { ...b.steps[i], ...patch }; return b; });
  // "Runs only when …" — plain product / action rules; the app turns them into Salesforce's condition on Create.
  const conditionEditor = (s: BlueprintStep, i: number) => (
    <div style={{ paddingLeft: 28 }}>
      <ConditionEditor isDark={isDark} value={s.condition} onChange={c => setStep(i, { condition: c })} productsListId="dro-plan-products" label={`Step ${i + 1} condition`} />
    </div>
  );
  const issueLine = (path: string, exact = false) => { const xs = issuesAt(path, exact); return xs.length ? <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>{xs.map((x, i) => <span key={i} style={{ fontSize: 11, color: x.severity === "error" ? t.error : t.warn }}>{x.message}</span>)}</div> : null; };
  const row = (children: ReactNode, key: string | number) => <div key={key} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", padding: "6px 0", borderBottom: `1px solid ${t.border}` }}>{children}</div>;
  const startOver = () => { setBp(null); setValidation(null); setResult(null); setAiNotes([]); setConfirm(false); };
  const stepName = (k: string) => findStep(bp, k)?.name || k;
  const listRows = (rows: ReactNode[]) => <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5, color: t.body }}>{rows}</div>;

  /* ── Record Created ── */
  if (result?.success) {
    const grp = result.created.find(c => c.sobject === "FulfillmentStepDefinitionGroup");
    const grpKey = grp ? droModuleForSobject(grp.sobject) : null;
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Orchestration Plan"
        recordId={grp?.id ?? null}
        recordName={stages.map(g => g.name).join(" → ")}
        message={`${result.created.length} records (groups, steps, dependencies, scenarios, rules) created in Salesforce in one all-or-nothing transaction.`}
        onCreateAnother={startOver}
        createAnotherLabel="+ Build Another Plan"
        extraActions={grp?.id && grpKey ? <GhostButton isDark={isDark} label="Open Step Definition Group" icon="eye" onClick={() => onNavigate({ billing: { moduleKey: grpKey, view: "detail", id: grp.id! } })} /> : undefined}
      >
        <Panel isDark={isDark} title={`Created records (${result.created.length})`} icon="list" padding={0}>
          {result.created.map(c => {
            const key = droModuleForSobject(c.sobject);
            return (
              <div key={c.referenceId} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 16px", borderBottom: `1px solid ${t.border}`, fontSize: 12.5 }}>
                <span style={{ color: t.dim, minWidth: 210 }}>{c.sobject}</span>
                {key && c.id
                  ? <button onClick={() => onNavigate({ billing: { moduleKey: key, view: "detail", id: c.id! } })} style={{ background: "none", border: "none", padding: 0, color: t.accent, cursor: "pointer", fontWeight: 700 }}>{c.label}</button>
                  : <span style={{ color: t.heading, fontWeight: 700 }}>{c.label}</span>}
                {c.id && <code style={{ marginLeft: "auto", fontSize: 11, color: t.dim }}>{c.id}</code>}
              </div>
            );
          })}
        </Panel>
      </RecordSuccessScreen>
    );
  }

  /* ── Preview Record ── */
  if (confirm) {
    const failed = result && !result.success ? [...result.errors, ...result.issues.filter(i => i.severity === "error").map(i => i.message)] : [];
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Orchestration Plan"
        recordName={stages.map(g => g.name).join(" → ") || bp.group.name}
        icon="layers"
        color="#7C83FF"
        fields={[
          { label: multi ? `Stages (${stages.length} groups)` : "Step definition group", value: stages.map(g => `${g.name}${g.usageType ? ` (${g.usageType})` : ""}`).join(" → "), span: 2 },
          { label: "Steps", value: String(bp.steps.length) },
          { label: "Dependencies", value: String(bp.dependencies.length) },
          { label: "Fulfillment scenarios", value: String(bp.scenarios.length) },
          { label: "Decomposition rules", value: String((bp.decompositions ?? []).length) },
          { label: "Jeopardy rules", value: String(bp.jeopardyRules.length) },
          { label: "Fallout rules", value: String(bp.falloutRules.length) },
          ...(bp.workspace?.name ? [{ label: "Workspace", value: bp.workspace.name }] : []),
          { label: "Records in one transaction", value: `${validation?.requestPreview.length ?? requestCount(bp)} / ${GRAPH_LIMIT}` },
        ]}
        checks={[
          ...(validation?.resolutions ?? []).map(r => ({ ok: r.status === "found" || r.status === "exists", text: r.message })),
          { ok: serverErrors.length === 0 && !!validation, text: validation ? (serverErrors.length === 0 ? "Salesforce names resolved." : serverErrors.map(e => e.message).join(" · ")) : "Validate with Salesforce first." },
          { ok: true, icon: "info", text: "Everything (including any missing fulfillment products for decomposition rules) is created in one all-or-nothing transaction. Scenarios take effect for new orders immediately; jeopardy and fallout rules apply org-wide to their step type." },
        ]}
        checksTitle="VALIDATION CHECKS"
        saving={creating}
        disabled={errors.length > 0 || !validation || serverErrors.length > 0}
        error={error ? <><strong>{error.title}:</strong> {error.message}</> : failed.length ? failed.join(" · ") : undefined}
        onBack={() => { if (!creating) { setConfirm(false); setError(null); } }}
        onCancel={startOver}
        onCreate={() => { void create(); }}
      >
        <Panel isDark={isDark} title={`Steps (${bp.steps.length})`} icon="list">
          {listRows(bp.steps.map((s, i) => (
            <div key={s.key}><b style={{ color: t.heading }}>{i + 1}. {s.name || s.key}</b> · {DRO_STEP_TYPES.find(x => x.value === s.stepType)?.label ?? s.stepType}{s.scope ? ` · ${s.scope}` : ""}{multi ? ` · ${stages[stageIndex(bp, s.stage)]?.name ?? ""}` : ""}{s.flowDefinitionName ? ` · flow ${s.flowDefinitionName}` : ""}{s.integrationDefinition ? ` · ${s.integrationDefinition}` : ""}{s.assignedTo ? ` · ${s.assignedTo}` : ""}</div>
          )))}
        </Panel>
        {bp.dependencies.length > 0 && (
          <Panel isDark={isDark} title={`Dependencies (${bp.dependencies.length})`} icon="git-branch">
            {listRows(bp.dependencies.map((d, i) => <div key={i}><b style={{ color: t.heading }}>{stepName(d.step)}</b> waits for <b style={{ color: t.heading }}>{stepName(d.dependsOn)}</b>{d.scope ? ` · ${d.scope}` : ""}</div>))}
          </Panel>
        )}
        {bp.scenarios.length > 0 && (
          <Panel isDark={isDark} title={`Fulfillment scenarios (${bp.scenarios.length})`} icon="git-branch">
            {listRows(bp.scenarios.map((s, i) => <div key={i}><b style={{ color: t.heading }}>{s.name || `Scenario ${i + 1}`}</b> · {s.product ?? s.productClassification ?? "any product"} · {s.actions.join(", ") || "—"}{multi && s.stage ? ` · ${s.stage}` : ""}</div>))}
          </Panel>
        )}
        {((bp.decompositions ?? []).length > 0 || bp.jeopardyRules.length > 0 || bp.falloutRules.length > 0) && (
          <Panel isDark={isDark} title="Rules" icon="shield">
            {listRows([
              ...(bp.decompositions ?? []).map((d, i) => <div key={`d${i}`}>Decomposition: <b style={{ color: t.heading }}>{d.source}</b> → <b style={{ color: t.heading }}>{d.destination}</b>{d.priority !== null && d.priority !== undefined ? ` · priority ${d.priority}` : ""}</div>),
              ...bp.jeopardyRules.map((r, i) => <div key={`j${i}`}>Jeopardy: {r.stepType} should take {r.estimatedDuration ?? "—"} {r.estimatedDurationUnit} · in jeopardy after another {r.jeopardyThreshold ?? "—"} {r.jeopardyThresholdUnit}</div>),
              ...bp.falloutRules.map((r, i) => <div key={`f${i}`}>Fallout: {r.stepType}{r.errorCode ? ` · ${r.errorCode}` : ""} · {r.retryPolicy ?? "no retry"} · {r.retriesAllowed ?? 0} retries{r.falloutQueue ? ` · queue ${r.falloutQueue}` : ""}</div>),
            ])}
          </Panel>
        )}
        {validation && validation.requestPreview.length > 0 && <CodeBlock isDark={isDark} data={validation.requestPreview} label="Exact Composite request that Create will send" />}
        {error && <ErrorPanel isDark={isDark} error={error} />}
        {result && !result.success && result.technical ? <CodeBlock isDark={isDark} data={result.technical} label="Salesforce request & response" /> : null}
      </RecordPreviewScreen>
    );
  }

  return (
    <RecordFormShell style={{ flex: 1, minHeight: 0 }}
      header={<RecordFormHeader isDark={isDark} icon="layers" color="#7C83FF" title={bp.group.name ? `Orchestration Plan — ${bp.group.name}` : "New Orchestration Plan"}
        subtitle={`${multi ? `${stages.length} stages · ` : ""}${bp.steps.length} steps · ${bp.dependencies.length} dependencies · ${bp.scenarios.length} scenarios · ${requestCount(bp)}/${GRAPH_LIMIT} records in one all-or-nothing transaction`}
        onCancel={startOver} cancelLabel="Start over"
        progress={{ filled: [!!bp.group.name.trim(), bp.steps.length > 0 && bp.steps.every(s => !!s.name.trim()), bp.scenarios.length > 0].filter(Boolean).length, total: 3 }} />}
      footer={<RecordFormFooter isDark={isDark} onCancel={startOver} cancelLabel="Start over">
        <GhostButton isDark={isDark} label={validating ? "Validating…" : "Validate with Salesforce"} icon="check" disabled={validating || errors.length > 0} onClick={validate} />
        <PrimaryButton isDark={isDark} label={creating ? "Creating…" : "Create in Salesforce"} icon="send" disabled={creating || errors.length > 0 || !validation || serverErrors.length > 0 || !!result?.success} onClick={() => { setError(null); setConfirm(true); }} />
      </RecordFormFooter>}>
    <RecordFormBody>
      <datalist id="dro-flows">{(opts.data?.flows ?? []).filter(f => f.active).map(f => <option key={f.apiName} value={f.apiName}>{f.label}</option>)}</datalist>
      <datalist id="dro-integrations">{(opts.data?.integrations ?? []).map(x => <option key={x.id} value={x.name ?? ""} />)}</datalist>
      <datalist id="dro-queues">{(opts.data?.queues ?? []).map(x => <option key={x.id} value={x.name ?? ""} />)}</datalist>
      <datalist id="dro-plan-products">{[...new Set([...bp.scenarios.map(x => x.product), ...(bp.decompositions ?? []).map(x => x.destination)].filter((x): x is string => !!x?.trim()))].map(x => <option key={x} value={x} />)}</datalist>
      {aiNotes.length > 0 && <Notice isDark={isDark} tone="info"><b>AI notes:</b> {aiNotes.join(" · ")}</Notice>}
      {opts.error && <ErrorPanel isDark={isDark} error={opts.error} />}

      <Panel isDark={isDark} title={multi ? "Stages (one step definition group per stage)" : "Step definition group"} icon="layers"
        right={<GhostButton isDark={isDark} label="Add stage" icon="plus" onClick={() => edit(b => { (b.stages ??= []).push({ name: "", usageType: b.group.usageType ?? "Fulfillment" }); return b; })} />}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {multi && <span style={{ fontSize: 11.5, color: t.dim, width: 60 }}>Stage 1</span>}
            {text(bp.group.name, v => edit(b => { b.group.name = v; return b; }), "Group name", "e.g. Hardware Fulfillment")}
            {sel(bp.group.usageType, v => edit(b => { b.group.usageType = v || "Fulfillment"; return b; }), o.usageTypes, "Usage type", false)}
          </div>
          {issueLine("group.name")}
          {(bp.stages ?? []).map((g, i) => (
            <div key={i} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontSize: 11.5, color: t.dim, width: 60 }}>Stage {i + 2}</span>
                {text(g.name, v => edit(b => {
                  const old = b.stages![i].name;
                  b.stages![i].name = v;
                  // Keep steps / scenarios pointing at the renamed stage.
                  for (const st of b.steps) if (old && st.stage?.trim().toLowerCase() === old.trim().toLowerCase()) st.stage = v;
                  for (const sc of b.scenarios) if (old && sc.stage?.trim().toLowerCase() === old.trim().toLowerCase()) sc.stage = v;
                  return b;
                }), `Stage ${i + 2} name`, "Stage (group) name")}
                {sel(g.usageType, v => edit(b => { b.stages![i].usageType = v || "Fulfillment"; return b; }), o.usageTypes, `Stage ${i + 2} usage type`, false)}
                <GhostButton isDark={isDark} label="Remove stage" icon="trash" danger onClick={() => edit(b => {
                  const gone = b.stages![i].name.trim().toLowerCase();
                  b.stages!.splice(i, 1);
                  // Its steps move to stage 1; scenarios tied to it apply to every stage again.
                  for (const st of b.steps) if (st.stage?.trim().toLowerCase() === gone) st.stage = null;
                  for (const sc of b.scenarios) if (sc.stage?.trim().toLowerCase() === gone) sc.stage = null;
                  return b;
                })} />
              </div>
              {issueLine(`stages.${i}`)}
            </div>
          ))}
          {multi && <span style={{ fontSize: 11.5, color: t.dim }}>Each stage is its own step definition group (a lane in the workspace). Put each step in its stage below; dependencies can link steps in different stages. Everything is created in one all-or-nothing transaction.</span>}
        </div>
      </Panel>

      <Panel isDark={isDark} title="Steps (fulfillment step definitions)" icon="list" right={<GhostButton isDark={isDark} label="Add step" icon="plus" onClick={() => edit(b => { b.steps.push({ key: nextKey(b), name: "", stepType: "ManualTask", scope: "Plan" }); return b; })} />}>
        {bp.steps.map((s, i) => (
          <div key={s.key} style={{ display: "flex", flexDirection: "column", gap: 4, padding: "8px 0", borderBottom: `1px solid ${t.border}` }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, color: t.dim, width: 22 }}>{i + 1}.</span>
              {multi && stageSelect(s.stage, v => setStep(i, { stage: v }), `Step ${i + 1} stage`)}
              {text(s.name, v => setStep(i, { name: v }), `Step ${i + 1} name`, "Step name")}
              {sel(s.stepType, v => setStep(i, { stepType: v }), o.stepTypes, `Step ${i + 1} type`, false)}
              {sel(s.scope, v => setStep(i, { scope: v || null }), o.scopes, `Step ${i + 1} scope`)}
              {s.stepType === "AutoTask" && text(s.flowDefinitionName, v => setStep(i, { flowDefinitionName: v || null }), `Step ${i + 1} flow`, "Flow API name", "dro-flows")}
              {s.stepType === "Callout" && text(s.integrationDefinition, v => setStep(i, { integrationDefinition: v || null }), `Step ${i + 1} integration`, "Integration provider definition", "dro-integrations")}
              {s.stepType === "ManualTask" && text(s.assignedTo, v => setStep(i, { assignedTo: v || null }), `Step ${i + 1} assigned to`, "Queue or user", "dro-queues")}
              {s.stepType === "ManualTask" && sel(s.taskAllocationType, v => setStep(i, { taskAllocationType: v || null }), o.allocationTypes, `Step ${i + 1} allocation`)}
              <GhostButton isDark={isDark} label="Move up" disabled={i === 0} onClick={() => edit(b => { [b.steps[i - 1], b.steps[i]] = [b.steps[i], b.steps[i - 1]]; return b; })} />
              <GhostButton isDark={isDark} label="Remove" icon="trash" danger onClick={() => edit(b => { b.steps.splice(i, 1); b.dependencies = b.dependencies.filter(d => findStep(b, d.step) && findStep(b, d.dependsOn)); return b; })} />
            </div>
            <span style={{ fontSize: 11, color: t.dim, paddingLeft: 28 }}>{DRO_STEP_TYPES.find(x => x.value === s.stepType)?.description}</span>
            {conditionEditor(s, i)}
            <div style={{ paddingLeft: 28 }}>{issueLine(`steps.${i}`)}</div>
          </div>
        ))}
        {issueLine("steps", true)}
      </Panel>

      <Panel isDark={isDark} title="Orchestration dependencies" icon="git-branch" right={<GhostButton isDark={isDark} label="Add dependency" icon="plus" disabled={bp.steps.length < 2} onClick={() => edit(b => { b.dependencies.push({ step: b.steps[1]?.key ?? "", dependsOn: b.steps[0]?.key ?? "", scope: "Plan" }); return b; })} />}>
        {bp.dependencies.map((d, i) => row(<>
          <select aria-label={`Dependency ${i + 1} step`} value={findStep(bp, d.step)?.key ?? ""} onChange={e => edit(b => { b.dependencies[i].step = e.target.value; return b; })} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "0 1 auto" }}>{stepOptions.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
          <span style={{ fontSize: 12, color: t.dim }}>waits for</span>
          <select aria-label={`Dependency ${i + 1} depends on`} value={findStep(bp, d.dependsOn)?.key ?? ""} onChange={e => edit(b => { b.dependencies[i].dependsOn = e.target.value; return b; })} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "0 1 auto" }}>{stepOptions.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
          {sel(d.scope, v => edit(b => { b.dependencies[i].scope = v || null; return b; }), o.scopes, `Dependency ${i + 1} scope`)}
          <GhostButton isDark={isDark} label="Remove" icon="trash" danger onClick={() => edit(b => { b.dependencies.splice(i, 1); return b; })} />
          {issueLine(`dependencies.${i}`)}
        </>, i))}
        {issueLine("dependencies", true)}
        <div style={{ marginTop: 10 }}><StageGraph isDark={isDark} layers={graph.layers} cycle={graph.cycle} nodes={nodes} upstream={graph.upstream} /></div>
      </Panel>

      <Panel isDark={isDark} title="Fulfillment scenarios (when this group runs)" icon="git-branch" right={<GhostButton isDark={isDark} label="Add scenario" icon="plus" onClick={() => edit(b => { b.scenarios.push({ name: "", product: null, actions: ["Add"] }); return b; })} />}>
        {bp.scenarios.map((s, i) => row(<>
          {text(s.name, v => edit(b => { b.scenarios[i].name = v; return b; }), `Scenario ${i + 1} name`, "Scenario name")}
          {text(s.product, v => edit(b => { b.scenarios[i].product = v || null; return b; }), `Scenario ${i + 1} product`, "Product name")}
          <span style={{ fontSize: 11.5, color: t.dim }}>or</span>
          {text(s.productClassification, v => edit(b => { b.scenarios[i].productClassification = v || null; return b; }), `Scenario ${i + 1} classification`, "Product classification")}
          {multi && stageSelect(s.stage, v => edit(b => { b.scenarios[i].stage = v; return b; }), `Scenario ${i + 1} stage`, "All stages")}
          {o.actions.map(a => (
            <label key={a} style={{ fontSize: 12, color: t.body, display: "inline-flex", gap: 4, alignItems: "center" }}>
              <input type="checkbox" checked={s.actions.includes(a)} onChange={e => edit(b => { const set = new Set(b.scenarios[i].actions); if (e.target.checked) set.add(a); else set.delete(a); b.scenarios[i].actions = o.actions.filter(x => set.has(x)); return b; })} /> {a}
            </label>
          ))}
          <GhostButton isDark={isDark} label="Remove" icon="trash" danger onClick={() => edit(b => { b.scenarios.splice(i, 1); return b; })} />
          {issueLine(`scenarios.${i}`)}
        </>, i))}
        {issueLine("scenarios", true)}
      </Panel>

      <Panel isDark={isDark} title="Product decomposition (commercial → fulfillment products)" icon="git-branch" right={<GhostButton isDark={isDark} label="Add decomposition rule" icon="plus" onClick={() => edit(b => { (b.decompositions ??= []).push({ source: b.decompositions?.[0]?.source ?? "", destination: "", priority: 1 }); return b; })} />}>
        {!(bp.decompositions ?? []).length && <div style={{ fontSize: 12, color: t.dim }}>None — orders are fulfilled line by line as sold, and no fulfillment orders are created. Add a rule to split a commercial product into the technical products the back office delivers; the scenarios above should then name those fulfillment products.</div>}
        {(bp.decompositions ?? []).map((d, i) => row(<>
          {text(d.source, v => edit(b => { b.decompositions![i].source = v; return b; }), `Decomposition ${i + 1} source`, "Commercial product (sold)")}
          <span style={{ fontSize: 12, color: t.dim }}>decomposes into</span>
          {text(d.destination, v => edit(b => { b.decompositions![i].destination = v; return b; }), `Decomposition ${i + 1} destination`, "Fulfillment product (created if missing)")}
          <span style={{ fontSize: 12, color: t.dim }}>priority</span>
          {num(d.priority, v => edit(b => { b.decompositions![i].priority = v; return b; }), `Decomposition ${i + 1} priority`)}
          {text(d.name, v => edit(b => { b.decompositions![i].name = v || null; return b; }), `Decomposition ${i + 1} name`, "Rule name (optional)")}
          <GhostButton isDark={isDark} label="Remove" icon="trash" danger onClick={() => edit(b => { b.decompositions!.splice(i, 1); return b; })} />
          {issueLine(`decompositions.${i}`)}
        </>, i))}
        {issueLine("decompositions", true)}
      </Panel>

      <Panel isDark={isDark} title="Exception handling — jeopardy rules" icon="clock" right={<GhostButton isDark={isDark} label="Add jeopardy rule" icon="plus" onClick={() => edit(b => { b.jeopardyRules.push({ stepType: "Callout", estimatedDuration: 2, estimatedDurationUnit: "Hours", jeopardyThreshold: 30, jeopardyThresholdUnit: "Minutes" }); return b; })} />}>
        {bp.jeopardyRules.length === 0 && <div style={{ fontSize: 12, color: t.dim }}>None — steps are never flagged as late. Jeopardy rules apply org-wide to every step of that type.</div>}
        {bp.jeopardyRules.map((r, i) => row(<>
          {sel(r.stepType, v => edit(b => { b.jeopardyRules[i].stepType = v; return b; }), o.stepTypes, `Jeopardy ${i + 1} step type`, false)}
          <span style={{ fontSize: 12, color: t.dim }}>should take</span>
          {num(r.estimatedDuration, v => edit(b => { b.jeopardyRules[i].estimatedDuration = v; return b; }), `Jeopardy ${i + 1} duration`)}
          {sel(r.estimatedDurationUnit, v => edit(b => { b.jeopardyRules[i].estimatedDurationUnit = v; return b; }), o.durationUnits, `Jeopardy ${i + 1} duration unit`, false)}
          <span style={{ fontSize: 12, color: t.dim }}>in jeopardy after another</span>
          {num(r.jeopardyThreshold, v => edit(b => { b.jeopardyRules[i].jeopardyThreshold = v; return b; }), `Jeopardy ${i + 1} threshold`)}
          {sel(r.jeopardyThresholdUnit, v => edit(b => { b.jeopardyRules[i].jeopardyThresholdUnit = v; return b; }), o.durationUnits, `Jeopardy ${i + 1} threshold unit`, false)}
          <GhostButton isDark={isDark} label="Remove" icon="trash" danger onClick={() => edit(b => { b.jeopardyRules.splice(i, 1); return b; })} />
          {issueLine(`jeopardyRules.${i}`)}
        </>, i))}
      </Panel>

      <Panel isDark={isDark} title="Exception handling — fallout & retry rules" icon="alert" right={<GhostButton isDark={isDark} label="Add fallout rule" icon="plus" onClick={() => edit(b => { b.falloutRules.push({ stepType: "Callout", errorCode: null, retryPolicy: "Immediate", retriesAllowed: 3, retryIntervals: null, falloutQueue: null }); return b; })} />}>
        {bp.falloutRules.length === 0 && <div style={{ fontSize: 12, color: t.dim }}>None — failed callouts / auto tasks aren&apos;t retried automatically or routed to a queue.</div>}
        {bp.falloutRules.map((r, i) => row(<>
          {sel(r.stepType, v => edit(b => { b.falloutRules[i].stepType = v; return b; }), ["Callout", "AutoTask"], `Fallout ${i + 1} step type`, false)}
          {text(r.errorCode, v => edit(b => { b.falloutRules[i].errorCode = v || null; return b; }), `Fallout ${i + 1} error code`, "Error code (any)")}
          {sel(r.retryPolicy, v => edit(b => { b.falloutRules[i].retryPolicy = v || null; return b; }), o.retryPolicies, `Fallout ${i + 1} retry policy`)}
          <span style={{ fontSize: 12, color: t.dim }}>retries</span>
          {num(r.retriesAllowed, v => edit(b => { b.falloutRules[i].retriesAllowed = v; return b; }), `Fallout ${i + 1} retries`)}
          {text(r.retryIntervals, v => edit(b => { b.falloutRules[i].retryIntervals = v || null; return b; }), `Fallout ${i + 1} intervals`, "Intervals e.g. 3,5,7")}
          {text(r.falloutQueue, v => edit(b => { b.falloutRules[i].falloutQueue = v || null; return b; }), `Fallout ${i + 1} queue`, "Fallout queue", "dro-queues")}
          <GhostButton isDark={isDark} label="Remove" icon="trash" danger onClick={() => edit(b => { b.falloutRules.splice(i, 1); return b; })} />
          {issueLine(`falloutRules.${i}`)}
        </>, i))}
      </Panel>

      <Panel isDark={isDark} title="Fulfillment workspace (optional)" icon="layout">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {text(bp.workspace?.name, v => edit(b => { b.workspace = v ? { name: v, description: b.workspace?.description ?? null } : null; return b; }), "Workspace name", "Workspace name (leave empty to skip)")}
        </div>
      </Panel>

      <Panel isDark={isDark} title="Validate & create" icon="check-circle">
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {errors.length > 0 ? <Notice isDark={isDark} tone="warn">{errors.length} problem{errors.length === 1 ? "" : "s"} to fix (shown next to the fields).</Notice> : <Notice isDark={isDark} tone="ok">The app&apos;s checks pass. Validate with Salesforce to resolve the names against your org.</Notice>}
          {validation && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {validation.resolutions.map((r, i) => <div key={i} style={{ fontSize: 12, color: r.status === "found" ? t.body : t.error }}>{r.status === "found" ? "✓" : "✗"} {r.message}</div>)}
              {serverErrors.length === 0 ? <Notice isDark={isDark} tone="ok">Salesforce names resolved; ready to create {validation.requestPreview.length} records in one transaction.</Notice> : <Notice isDark={isDark} tone="error">{serverErrors.map(e => e.message).join(" · ")}</Notice>}
              {validation.requestPreview.length > 0 && <CodeBlock isDark={isDark} data={validation.requestPreview} label="Exact Composite request that Create will send" />}
            </div>
          )}
          {error && <ErrorPanel isDark={isDark} error={error} />}
          {result && !result.success && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <Notice isDark={isDark} tone="error">{[...result.errors, ...result.issues.filter(i => i.severity === "error").map(i => i.message)].join(" · ")}</Notice>
              {result.technical ? <CodeBlock isDark={isDark} data={result.technical} label="Salesforce request & response" /> : null}
            </div>
          )}
        </div>
      </Panel>

      <JsonPreviewSection isDark={isDark} data={{
        validate: { request: "POST /api/dro/builder/validate", body: { blueprint: bp } },
        create: { request: "POST /api/dro/builder/create", body: { blueprint: bp, confirm: true } },
        ...(validation?.requestPreview.length ? { salesforceComposite: validation.requestPreview } : {}),
      }} />
    </RecordFormBody>

    </RecordFormShell>
  );
}
