"use client";

/**
 * Create flow for the Attribute-Based Pricing Procedure Combination. Laid out like the other pricing-procedure create
 * screens (Tier-, Volume- and Attribute-Based): a header, a "describe this pricing procedure" card with the Prompt
 * Guide and Example Prompts, then one results card that walks from product discovery to review, save and activation.
 */
import { useMemo, useState, type ReactNode } from "react";
import { RecordPreviewScreen, RecordSuccessScreen, type ReviewCheck } from "@/components/forms/RecordReview";
import { tokens, Ic, Section, PrimaryButton, GhostButton, Field, inputStyle, Spinner, EmptyState } from "../shared";
import { Note, api, money, adjustmentLabel, conditionLabel, selectStyle } from "./ui";
import { ExpressionSetView, LookupTablesView, ValidationView, ChangeSummaryView, Simulator } from "./views";
import AttributePricingGrid, { type GridAttribute } from "./AttributePricingGrid";
import ExistingAdjustmentsEditor from "./ExistingAdjustmentsEditor";
import {
  PipelineChips, GuideTier, GuideGroup, GuideNote, GuidanceBox, WarnPanel, SuggestionButton,
  StepChecklist, SummaryRow, ProgressList, PlanTable, type CheckItem, type ProgressStatus,
} from "./createUi";
import type { AnalyzeResult, DraftResult } from "@/lib/pricing-rules/attribute-combination/server/service";
import type { RuleIntent } from "@/lib/pricing-rules/attribute-combination/validate";
import type { RowDecision } from "@/lib/pricing-rules/attribute-combination/existing";
import { CALCULATION_MODE_LABELS, type AttributeComboProcedure, type CalculationMode, type RuleSpec, type ValidationReport } from "@/lib/pricing-rules/attribute-combination/types";
import { useAbpcApi } from "./apiBase";
import { RecordAiPrompt, RecordGhostButton, RecordSection, JsonPreviewSection, recordFormColors } from "@/components/forms/RecordForm";


const PIPELINE_STEPS = [
  "Prompt", "Identify Product", "Verify Product exists in Salesforce", "Discover Product Attributes",
  "Check Existing Adjustments", "Validate Attribute Values", "Build Pricing Rules", "Review & Save", "Activate",
];
const REQUIRED_GROUPS = [
  { heading: "Product", points: ["The name of the product being priced, as it exists in Salesforce.", "A Salesforce Product ID is NOT required."] },
];
const RECOMMENDED_GROUPS = [
  { heading: "Attribute values", points: ["Values such as 256 GB, 512 GB, 1 TB, 16 GB RAM, 4K. Short forms are matched to the product's real values.", "Leave them out to see every attribute and value of the product and price them in a table."] },
  { heading: "Pricing adjustments", points: ["Increase or decrease by a percentage (\"add 15%\", \"10% discount\").", "Increase or decrease by an amount (\"₹25 extra\").", "Override the price (\"set the price to ₹900\").", "Combinations: \"If storage is 512 GB and RAM is 16 GB, apply a 5% discount.\""] },
];
const OPTIONAL_ITEMS = ["Quantity conditions (\"more than 10 laptops\")", "How matching rules combine (sequential, additive or priority) — chosen on the review step", "Procedure name and description"];

const EXAMPLE_PROMPTS = [
  { label: "Example 1 — Percentages and amounts", prompt: "Create a laptop based pricing procedure where if it's 256 GB then 10% discount, if it's 512 GB add 15% additional charge, and when it's 1 TB then 25 rupees extra." },
  { label: "Example 2 — Product only (list its attributes)", prompt: "Create attribute based pricing procedure for Laptop." },
  { label: "Example 3 — Attribute combination", prompt: "Create an attribute-based pricing configuration for Laptop. If the SSD is 512 GB and RAM is 16 GB, apply a 5% discount. If it has 16 GB RAM, apply an additional ₹2,000." },
  { label: "Example 4 — Override price", prompt: "Create attribute based pricing for Monitor. For 4K display, set the price to ₹900." },
];
const PROMPT_PLACEHOLDER = "Example: Create a laptop based pricing procedure where if it's 256 GB then 10% discount, if it's 512 GB add 15% additional charge, and when it's 1 TB then 25 rupees extra.";

type Analyzed = Extract<AnalyzeResult, { stage: "analyzed" }>;
type Choice = { mode: "new" } | { mode: "update" | "add"; procedureId: string };
/** Attributes that can be priced: usable, with a list of real values. */
function pricableAttributes(r: Analyzed): GridAttribute[] {
  return r.attributes.filter(a => a.usable && a.values.length > 0).map(a => ({ name: a.name, label: a.label, values: a.values }));
}
/** Lower-cased attribute names/labels the analyzed rules already use. */
function mentionedAttributes(r: Analyzed): Set<string> {
  const s = new Set<string>();
  for (const i of r.intents) for (const c of i.conditions) if (c.kind === "attribute") s.add(c.attribute.toLowerCase());
  for (const res of r.resolutions) for (const c of res.rule?.conditions ?? []) if (c.kind === "attribute") s.add(c.attributeName.toLowerCase());
  for (const a of r.attributes) if (s.has(a.name.toLowerCase()) || s.has(a.label.toLowerCase())) { s.add(a.name.toLowerCase()); s.add(a.label.toLowerCase()); }
  return s;
}

type ProcSummary = Analyzed["existing"]["procedures"][number];
interface EditSource { key: string; label: string; rules: RuleSpec[]; calculationMode: CalculationMode; procedure: ProcSummary | null }
/** Existing adjustments the user can edit: each saved procedure, and Salesforce adjustments created outside this module. */
function editSources(r: Analyzed): EditSource[] {
  const procs = [...r.existing.procedures].sort((a, b) => Number(b.status === "Active") - Number(a.status === "Active"));
  const out: EditSource[] = procs.map(p => ({ key: p.id, label: `${p.name} (v${p.latestVersion}${p.activeVersion ? `, v${p.activeVersion} active` : ""})`, rules: p.rules, calculationMode: p.calculationMode, procedure: p }));
  const imp = r.existing.nativeImport;
  if (imp && imp.rules.length) out.push({ key: "__salesforce__", label: `Salesforce attribute adjustments created outside this module (${imp.rules.length})`, rules: imp.rules, calculationMode: imp.calculationMode, procedure: null });
  return out;
}

const adjType = (r: RuleSpec) => (r.adjustment.method === "override" ? "Override Price" : r.adjustment.method === "percent" ? "Percentage" : "Fixed");

type SfStep = { status: ProgressStatus; detail?: string; url?: string | null };
type ActivationResult = { activated: boolean; needsConfirmation: boolean; message?: string; validation: ValidationReport; procedure?: AttributeComboProcedure; activeProcedures?: { name: string }[] };

export default function ConfigureFlow({ isDark, onOpenProcedure, frame, onReturn }: {
  isDark: boolean; onOpenProcedure: (id: string) => void;
  /** Wraps the form view in the host's frame (header, tabs, footer). The Preview Record / Record Created screens replace the whole frame. */
  frame?: (body: ReactNode) => ReactNode;
  /** "Back to Pricing Rules" on the Record Created screen. */
  onReturn?: () => void;
}) {
  const { base: BASE, shared, procedureName, title } = useAbpcApi();
  const t = tokens(isDark);
  /** form → Preview Record (one preview for the whole Save → Activate → Create in Salesforce chain) → Record Created. */
  const [screen, setScreen] = useState<"form" | "preview" | "success">("form");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [pre, setPre] = useState<Exclude<AnalyzeResult, Analyzed> | null>(null);
  const [analysis, setAnalysis] = useState<Analyzed | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, RowDecision>>({});
  const [draft, setDraft] = useState<DraftResult | null>(null);
  const [rules, setRules] = useState<RuleSpec[]>([]);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<CalculationMode>("sequential");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saved, setSaved] = useState<AttributeComboProcedure | null>(null);
  const [activation, setActivation] = useState<ActivationResult | null>(null);
  /** Progress of "Create in Salesforce" (attribute adjustment records, then the pricing procedure). */
  const [sf, setSf] = useState<{ adjustments: SfStep; procedure: SfStep; error: string | null } | null>(null);
  /** Create in Salesforce is blocked only by classification-inherited attributes: what to copy to the product, and who else shares the classification. */
  const [inheritedFix, setInheritedFix] = useState<{ attributes: { name: string; wantPriceImpacting: boolean }[]; siblings: string[] } | null>(null);
  /** "all": the prompt had no adjustment, so every attribute is listed. "ask": rules exist; offer the attributes they don't cover. "rest": the user said yes. */
  const [grid, setGrid] = useState<{ mode: "all" | "ask" | "rest"; attributes: GridAttribute[] } | null>(null);
  const [askedAboutRest, setAskedAboutRest] = useState(false);
  /** The product already has adjustments: "ask" = do you want to edit them?, "editing" = editor open, "edited" = edits are in the draft. */
  const [existingStep, setExistingStep] = useState<"ask" | "editing" | "edited" | null>(null);
  const [existingAnswered, setExistingAnswered] = useState(false);
  const [editTarget, setEditTarget] = useState<string>("");

  const currency = analysis?.product.currency ?? null;
  const currencyLabel = currency === "INR" ? "₹" : currency ?? "";

  const resetAfterAnalysis = () => { setChoice(null); setViewing(null); setDecisions({}); setDraft(null); setRules([]); setDirty(false); setSaved(null); setActivation(null); setSf(null); };
  const resetAll = () => { resetAfterAnalysis(); setAnalysis(null); setPre(null); setError(null); setGrid(null); setExistingStep(null); };

  async function runAnalyze(extra: { intents?: RuleIntent[]; productId?: string; askedAboutRest?: boolean; existingAnswered?: boolean } = {}) {
    setBusy("Analyzing"); setError(null); setPre(null); setGrid(null); setExistingStep(null);
    try {
      // A corrected rule keeps the analyzed product; a fresh run reads the product from the prompt (or a picked suggestion).
      const productId = extra.productId ?? (extra.intents ? analysis?.product.id : undefined);
      const r = await api<AnalyzeResult>(`${BASE}/analyze`, { body: { prompt, productId, intents: extra.intents, interpreter: "auto" } });
      resetAfterAnalysis();
      if (r.stage !== "analyzed") { setAnalysis(null); setPre(r); return; }
      setAnalysis(r);
      setName(procedureName(r.product.name));
      setDescription("");
      setExistingAnswered(!!extra.existingAnswered);
      setAskedAboutRest(!!extra.askedAboutRest);
      const sources = editSources(r);
      if (sources.length && !extra.existingAnswered) { setEditTarget(sources[0].key); setExistingStep("ask"); return; }
      await afterExistingDecision(r, !!extra.askedAboutRest);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }

  /** The normal flow once the user has seen (or there are no) existing adjustments. */
  async function afterExistingDecision(r: Analyzed, alreadyAskedRest: boolean) {
    const priceable = pricableAttributes(r);
    if (r.intents.length === 0) { setGrid(priceable.length ? { mode: "all", attributes: priceable } : null); return; }
    const rest = priceable.filter(a => !mentionedAttributes(r).has(a.name.toLowerCase()) && !mentionedAttributes(r).has(a.label.toLowerCase()));
    if (rest.length && !alreadyAskedRest && r.allValid) { setGrid({ mode: "ask", attributes: rest }); return; }
    await continueAfterAnalysis(r);
  }

  async function submitEdits(a: Analyzed, edited: RuleSpec[]) {
    const src = editSources(a).find(s => s.key === editTarget);
    if (!src) return;
    if (src.procedure) await runDraft(a, { mode: "update", procedureId: src.procedure.id }, {}, src.procedure.calculationMode, { rules: edited });
    else await runDraft(a, { mode: "new" }, {}, src.calculationMode, { rules: edited, name: `${procedureName(a.product.name)}${a.existing.procedures.length ? " (from Salesforce)" : ""}` });
    setExistingStep("edited");
  }

  async function continueAfterAnalysis(r: Analyzed) {
    setGrid(null);
    if (r.existing.procedures.length === 0 && r.allValid) await runDraft(r, { mode: "new" }, {}, "sequential");
    else if (r.existing.procedures.length === 0) setChoice({ mode: "new" });
  }

  const addGridRules = (added: RuleIntent[]) => { if (analysis) void runAnalyze({ intents: [...analysis.intents, ...added], productId: analysis.product.id, askedAboutRest: true, existingAnswered: true }); };

  async function runDraft(a: Analyzed, c: Choice, dec: Record<string, RowDecision>, calc: CalculationMode, opts: { rules?: RuleSpec[]; name?: string; description?: string } = {}) {
    setBusy("Generating"); setError(null);
    try {
      const body: Record<string, unknown> = { productId: a.product.id, calculationMode: calc, name: opts.name ?? (c.mode === "new" ? procedureName(a.product.name) : undefined), description: opts.description };
      if (c.mode !== "new") body.baseProcedureId = c.procedureId;
      if (opts.rules) { body.rules = opts.rules; body.conflictsResolved = draft?.changeSummary.conflictsResolved ?? []; }
      else { body.requested = a.requested; body.decisions = dec; }
      const d = await api<DraftResult>(`${BASE}/draft`, { body });
      setChoice(c); setDraft(d); setRules(d.rules); setMode(d.calculationMode); setName(d.name); setDescription(d.description); setDirty(false); setSaved(null); setActivation(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }

  function chooseExisting(m: "update" | "add", procedureId: string) {
    if (!analysis) return;
    const diff = analysis.existing.diffs[procedureId];
    const dec: Record<string, RowDecision> = {};
    for (const row of diff.rows) dec[row.requested.id] = m === "update" && (row.classification === "update" || row.classification === "new") ? "apply" : row.defaultDecision;
    setDecisions(dec);
    const base = analysis.existing.procedures.find(p => p.id === procedureId)!;
    void runDraft(analysis, { mode: m, procedureId }, dec, base.calculationMode);
  }

  async function save(): Promise<AttributeComboProcedure | null> {
    if (!analysis || !draft) return null;
    setBusy("Saving"); setError(null);
    try {
      const r = await api<{ procedure: AttributeComboProcedure }>(`${BASE}/procedures`, { body: {
        productId: analysis.product.id, rules, calculationMode: mode, name, description,
        baseProcedureId: draft.baseProcedure?.id, expectedLatestVersion: draft.baseProcedure?.latestVersion, conflictsResolved: draft.changeSummary.conflictsResolved,
      } });
      setSaved(r.procedure);
      return r.procedure;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; } finally { setBusy(null); }
  }

  /** `target` lets the Create Record chain activate the procedure it just saved (state updates land after this call). */
  async function activate(replaceActive = false, target?: AttributeComboProcedure | null): Promise<boolean> {
    const p = target ?? saved;
    if (!p) return false;
    setBusy("Activating"); setError(null);
    try {
      const r = await api<ActivationResult>(`${BASE}/procedures/${p.id}/activate`, { body: { version: p.latestVersion, replaceActive } });
      setActivation(r);
      if (r.procedure) setSaved(r.procedure);
      return r.activated;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; } finally { setBusy(null); }
  }

  /** Create Record on the preview: the existing steps, in order — Save Configuration, Activate, Create in Salesforce. */
  async function createRecord(replaceActive = false) {
    let p = saved;
    if (!p) { p = await save(); if (!p) return; }
    if (!(p.status === "Active" && p.activeVersion === p.latestVersion)) {
      if (!(await activate(replaceActive, p))) return;
    }
    if (await createInSalesforce(p)) setScreen("success");
  }

  /* ── Create in Salesforce: attribute adjustment records first (the procedure's attribute step reads them), then the
     pricing procedure itself (Expression Set, deployed and activated). Same "Create in Salesforce" step as the other
     pricing-procedure screens; nothing is written to Salesforce before this button. ── */
  /** Gives the product its own copy of the inherited attributes (price-impacting as needed), then runs Create in Salesforce again. */
  async function copyAttributesAndRetry() {
    if (!saved) return;
    setBusy("Copying attributes"); setError(null);
    try {
      await api(`${BASE}/procedures/${saved.id}/native/copy-attributes`, { body: { confirm: true } });
      setInheritedFix(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(null); return; }
    setBusy(null);
    if (await createInSalesforce()) setScreen("success");
  }

  async function createInSalesforce(target?: AttributeComboProcedure | null): Promise<boolean> {
    const p = target ?? saved;
    if (!p) return false;
    const id = p.id;
    setBusy("Creating in Salesforce"); setError(null);
    const state = { adjustments: { status: "running" } as SfStep, procedure: { status: "pending" } as SfStep, error: null as string | null };
    setSf({ ...state });
    try {
      type NativePreviewLite = {
        version: number; plan: { rows: unknown[] }; blockers: string[]; recordCount: number; published: { version: number } | null; links: { label: string; url: string | null }[];
        inherited?: { name: string; wantPriceImpacting: boolean }[]; classificationProducts?: string[];
      };
      const pv = await api<NativePreviewLite>(`${BASE}/procedures/${id}/native`);
      if (pv.blockers.length) {
        const other = pv.blockers.filter(b => !/inherited from the product classification/.test(b));
        state.adjustments = { status: "failed", detail: pv.blockers.join(" ") };
        state.error = "The attribute adjustment records can't be created, so the pricing procedure wasn't created either.";
        setSf({ ...state });
        // Only inherited attributes in the way → offer the fix (the product gets its own copy; the classification isn't changed).
        setInheritedFix(pv.inherited?.length && !other.length ? { attributes: pv.inherited, siblings: pv.classificationProducts ?? [] } : null);
        return false;
      }
      setInheritedFix(null);
      if (pv.published?.version === pv.version) state.adjustments = { status: "done", detail: `Already in Salesforce for version ${pv.version}.` };
      else {
        const r = await api<{ publication: { rowCount: number; adjustmentIds: string[] }; procedure: AttributeComboProcedure }>(`${BASE}/procedures/${id}/native/publish`, { body: { confirm: true, expectedRows: pv.plan.rows.length } });
        state.adjustments = { status: "done", detail: `${r.publication.rowCount} attribute combination(s), ${r.publication.adjustmentIds.length} adjustment record(s) created.` };
        setSaved(r.procedure);
      }
      state.procedure = { status: "running" }; setSf({ ...state });
      const d = await api<{ procedure: AttributeComboProcedure; url: string | null; warnings: string[]; created?: boolean }>(`${BASE}/procedures/${id}/salesforce-procedure/deploy`, { body: { confirm: true } });
      const info = d.procedure.salesforceProcedure;
      const how = shared ? (d.created ? "Created and activated (first use): " : "Reused, nothing deployed: ") : "";
      state.procedure = { status: d.warnings.length ? "warning" : "done", detail: info ? `${how}${info.label} (${info.apiName}) version ${info.versionNumber}${info.active ? ", active" : ""}.${d.warnings.length ? ` ${d.warnings.join(" ")}` : ""}` : d.warnings.join(" "), url: d.url };
      setSaved(d.procedure);
      setSf({ ...state });
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (state.adjustments.status === "running") state.adjustments = { status: "failed", detail: msg };
      else state.procedure = { status: "failed", detail: msg };
      state.error = msg;
      setSf({ ...state });
      return false;
    } finally { setBusy(null); }
  }

  const intents = analysis?.intents ?? [];
  const patchIntent = (id: string, fn: (i: RuleIntent) => RuleIntent | null) => {
    const next = intents.map(i => (i.id === id ? fn(structuredClone(i)) : i)).filter((x): x is RuleIntent => !!x);
    void runAnalyze({ intents: next, productId: analysis!.product.id, askedAboutRest, existingAnswered });
  };

  /* ── Checklist (same role as the other screens' analysis steps) ── */
  const invalidCount = analysis?.resolutions.filter(r => r.status === "invalid").length ?? 0;
  const checklist: CheckItem[] = [];
  if (analysis) {
    const sources = editSources(analysis);
    const usable = analysis.attributes.filter(a => a.usable).length;
    checklist.push({ status: "success", message: `Product found in Salesforce: ${analysis.product.name}${analysis.product.productCode ? ` (${analysis.product.productCode})` : ""} — list price ${money(analysis.product.basePrice, currency)}.` });
    checklist.push({ status: "success", message: `${analysis.attributes.length} attribute${analysis.attributes.length === 1 ? "" : "s"} discovered (${usable} usable for pricing).` });
    checklist.push(sources.length
      ? { status: "info", message: `Existing attribute adjustments found: ${sources.map(s => s.label).join("; ")}.` }
      : { status: "success", message: "No existing attribute-based adjustments for this product." });
    if (intents.length === 0) checklist.push({ status: "info", message: "The prompt names no price adjustment — price the product's attributes below." });
    else checklist.push(invalidCount ? { status: "error", message: `${invalidCount} of ${intents.length} pricing rule${intents.length === 1 ? "" : "s"} need attention.` } : { status: "success", message: `${intents.length} pricing rule${intents.length === 1 ? "" : "s"} validated against the product's attribute values.` });
    if (draft) checklist.push({ status: draft.validation.ok ? "success" : "error", message: draft.validation.ok ? `Pricing procedure built (version ${draft.version}).` : "The pricing procedure has validation errors." });
  }

  const loading = busy === "Analyzing";
  const procName = name || draft?.name || "";
  const isActive = !!saved && saved.status === "Active" && saved.activeVersion === saved.latestVersion;
  const progress: { label: string; status: ProgressStatus; detail?: string }[] = draft ? [
    { label: "Validate Attribute Rules", status: draft.validation.ok ? "done" : "failed" },
    { label: "Generate Expression Set", status: draft.expressionSet.validationStatus === "Validated" ? "done" : "warning", detail: draft.expressionSet.name },
    { label: "Generate Lookup Tables", status: draft.validation.areas.lookup === "Failed" ? "failed" : "done", detail: draft.lookupTables.length ? `${draft.lookupTables.length} table(s)` : "No lookup tables needed" },
    { label: "Save Configuration (in this app)", status: saved ? "done" : busy === "Saving" ? "running" : "pending", detail: saved ? `${saved.name} — version ${saved.latestVersion}. Not in Salesforce yet.` : undefined },
    { label: "Activate Version (in this app)", status: isActive ? "done" : busy === "Activating" ? "running" : activation && !activation.activated ? "failed" : "pending", detail: isActive ? `Version ${saved!.activeVersion} is the version Salesforce will get.` : undefined },
    { label: "Create Attribute Adjustment Records in Salesforce", status: sf?.adjustments.status ?? "pending", detail: sf?.adjustments.detail },
    { label: shared ? "Use the Reusable Pricing Procedure in Salesforce (created once)" : "Create & Activate Pricing Procedure in Salesforce", status: sf?.procedure.status ?? "pending", detail: sf?.procedure.detail },
  ] : [];
  const inSalesforce = sf?.procedure.status === "done" || sf?.procedure.status === "warning";
  const rc = recordFormColors(isDark);
  /** The requests this form sends — same bodies as runAnalyze() and save() above (read-only preview). */
  const requestJson = useMemo(() => ({
    analyze: { request: `POST ${BASE}/analyze`, body: { prompt, productId: analysis?.product.id, interpreter: "auto" } },
    saveConfiguration: analysis && draft ? { request: `POST ${BASE}/procedures`, body: {
      productId: analysis.product.id, rules, calculationMode: mode, name, description,
      baseProcedureId: draft.baseProcedure?.id, expectedLatestVersion: draft.baseProcedure?.latestVersion, conflictsResolved: draft.changeSummary.conflictsResolved,
    } } : null,
    activate: saved ? { request: `POST ${BASE}/procedures/${saved.id}/activate`, body: { version: saved.latestVersion, replaceActive: false } } : null,
    createInSalesforce: saved ? [
      { request: `POST ${BASE}/procedures/${saved.id}/native/publish`, body: { confirm: true } },
      { request: `POST ${BASE}/procedures/${saved.id}/salesforce-procedure/deploy`, body: { confirm: true } },
    ] : null,
  }), [BASE, prompt, analysis, draft, rules, mode, name, description, saved]);

  /* ── Preview Record → Record Created (same screens as the Core CRM create flow) ── */
  if (screen === "success" && saved && analysis) {
    const sp = saved.salesforceProcedure ?? null;
    return (
      <RecordSuccessScreen
        isDark={isDark}
        objectLabel="Pricing Procedure"
        title={shared ? "Pricing Procedure Ready" : "Pricing Procedure Created"}
        recordId={sp?.expressionSetId ?? saved.id}
        recordName={sp ? `${sp.label} (v${sp.versionNumber}${sp.active ? ", active" : ""})` : saved.name}
        message={<>{sf?.adjustments.detail} {sf?.procedure.detail} Add {saved.productName} to a quote in the Quotes module and choose its attribute values; the line is priced with it.</>}
        salesforceUrl={sf?.procedure.url ?? null}
        onCreateAnother={() => { setPrompt(""); resetAll(); setScreen("form"); }}
        createAnotherLabel="+ Create Another Pricing Procedure"
        onReturn={onReturn}
        returnLabel="Back to Pricing Rules"
        extraActions={<GhostButton label="Open in Saved Procedures" icon="layers" isDark={isDark} onClick={() => { setScreen("form"); onOpenProcedure(saved.id); }} />}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <ProgressList isDark={isDark} rows={progress} />
          <div style={{ fontSize: 12, color: t.dim }}>Find it in Salesforce under Setup → Pricing Procedures (or Expression Set Templates). <a href="/data?module=quotes" style={{ color: t.accent }}>Open Quotes →</a></div>
          <Section title="Try It on a Sample Line" icon="activity" isDark={isDark} defaultOpen={false}>
            <div style={{ paddingTop: 8 }}><Simulator isDark={isDark} procedureId={saved.id} version={saved.latestVersion} attributes={analysis.attributes.map(a => ({ name: a.name, values: a.values }))} basePrice={analysis.product.basePrice} currency={currency} /></div>
          </Section>
        </div>
      </RecordSuccessScreen>
    );
  }

  if (screen === "preview" && analysis && draft) {
    const attrNames = [...new Set(rules.flatMap(r => r.conditions.flatMap(c => (c.kind === "attribute" ? [c.attributeName] : []))))];
    const changes = [
      draft.changeSummary.added.length ? `${draft.changeSummary.added.length} new` : "",
      draft.changeSummary.updated.length ? `${draft.changeSummary.updated.length} updated` : "",
      draft.changeSummary.removed.length ? `${draft.changeSummary.removed.length} removed` : "",
    ].filter(Boolean).join(" · ");
    const checks: ReviewCheck[] = [
      ...checklist.map(c => ({ ok: c.status !== "error", icon: c.status === "info" ? "info" : undefined, text: c.message })),
      ...(dirty ? [{ ok: false, text: "You have unapplied edits — go back and click Apply Edits & Rebuild first." }] : []),
      { ok: true, icon: "info", text: shared
        ? <>Creates the attribute adjustment records for {analysis.product.name} in Salesforce (one per attribute combination), then links them to the Reusable Attribute Based Pricing Procedure (created and activated the first time, reused after that).</>
        : <>Creates the attribute adjustment records for {analysis.product.name} in Salesforce (one per attribute combination), then the pricing procedure &ldquo;{procName} Pricing Procedure&rdquo; and activates it.</> },
    ];
    const activationBlocked = !!activation && !activation.activated;
    return (
      <RecordPreviewScreen
        isDark={isDark}
        objectLabel="Pricing Procedure"
        recordName={procName}
        icon="sliders"
        color="#00D4FF"
        fields={[
          { label: "Procedure Name", value: procName },
          { label: "Pricing Type", value: title },
          { label: "Product", value: `${analysis.product.name}${analysis.product.productCode ? ` (${analysis.product.productCode})` : ""}` },
          { label: "List Price", value: money(analysis.product.basePrice, currency) },
          { label: "Version", value: `${draft.version}${draft.baseProcedure ? ` of ${draft.baseProcedure.name}` : " (new procedure)"}` },
          { label: "How Matching Rules Combine", value: CALCULATION_MODE_LABELS[mode] },
          { label: "Attributes", value: attrNames.join(", ") || "—" },
          { label: "Pricing Rules", value: `${rules.length}${changes ? ` (${changes})` : ""}` },
          ...(description ? [{ label: "Description", value: description, span: 2 as const }] : []),
          { label: "Salesforce Pricing Procedure", value: shared ? "Reusable Attribute Based Pricing Procedure" : `${procName} Pricing Procedure (created and activated)`, span: 2 },
        ]}
        checks={checks}
        saving={!!busy}
        savingLabel={busy ? `${busy}…` : "Creating…"}
        error={error ?? sf?.error ?? (activationBlocked && !activation?.needsConfirmation ? activation?.message : undefined)}
        disabled={dirty || !draft.validation.ok}
        onBack={() => setScreen("form")}
        onCancel={() => setScreen("form")}
        onCreate={() => void createRecord(false)}
        note="This is the preview of your pricing procedure — create it in Salesforce?"
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <PlanTable isDark={isDark} head={["Seq", "Attribute Conditions", "Adjustment"]} rows={rules.map(r => [String(r.sequence), r.conditions.map(conditionLabel).join(` ${r.logic} `), <b key="a" style={{ color: t.heading }}>{adjustmentLabel(r.adjustment, currency)}</b>])} />
          <SummaryRow label="New rules" t={t} items={draft.changeSummary.added} icon="plus" color={t.accent} />
          <SummaryRow label="Updated rules" t={t} items={draft.changeSummary.updated.map(u => `${u.label} (was ${u.from})`)} icon="refresh" color={t.accentBlue} />
          <SummaryRow label="Removed rules" t={t} items={draft.changeSummary.removed} icon="x" color={t.warn} />
          {(busy || saved || sf) && <ProgressList isDark={isDark} rows={progress} />}
          {activation?.needsConfirmation && (
            <Note isDark={isDark} tone="warn">{activation.message}<div style={{ marginTop: 6 }}><PrimaryButton label="Deactivate it and activate this one" isDark={isDark} disabled={!!busy} onClick={() => void createRecord(true)} /></div></Note>
          )}
          {activation && activationBlocked && !activation.needsConfirmation && <ValidationView v={activation.validation} isDark={isDark} />}
          {inheritedFix && saved && (
            <div style={{ borderRadius: 10, border: `1px solid ${t.warn}55`, padding: 12, display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5, color: t.body }}>
              <div style={{ fontWeight: 700, color: t.heading }}>Fix: give {saved.productName} its own copy of these attributes</div>
              <div>
                {saved.productName} doesn&apos;t have its own {inheritedFix.attributes.map(a => a.name).join(", ")} — it inherits them from its <b>product classification</b>
                {inheritedFix.siblings.length ? <> (shared with <b>{inheritedFix.siblings.join(", ")}</b>)</> : null}. Salesforce matches attribute adjustments only on <b>price-impacting</b> attributes, and that flag lives on the shared classification, so it can&apos;t be changed for {saved.productName} alone.
              </div>
              <div>
                This creates a product-level copy of each attribute on {saved.productName} (linked to the classification, the same way Laptop already has them), with the same values, default, category and required setting, and marks it
                {" "}{inheritedFix.attributes.every(a => a.wantPriceImpacting) ? "price-impacting" : `as needed (${inheritedFix.attributes.map(a => `${a.name}: ${a.wantPriceImpacting ? "price-impacting" : "not price-impacting"}`).join(", ")})`}.
                {" "}The classification{inheritedFix.siblings.length ? ` and ${inheritedFix.siblings.join(", ")}` : ""} are not changed. Then Create in Salesforce runs again.
              </div>
              <div><PrimaryButton label={busy === "Copying attributes" ? "Copying attributes…" : `Copy Attributes to ${saved.productName} & Retry`} icon="check" isDark={isDark} disabled={!!busy} onClick={() => void copyAttributesAndRetry()} /></div>
            </div>
          )}
          <Section title="Generated Expression Set" icon="code" isDark={isDark} defaultOpen={false}>
            <div style={{ paddingTop: 8 }}><ExpressionSetView es={draft.expressionSet} isDark={isDark} procedureName={procName} currency={currency} /></div>
          </Section>
          <Section title={`Generated Lookup Tables (${draft.lookupTables.length})`} icon="table" isDark={isDark} defaultOpen={false}>
            <div style={{ paddingTop: 8 }}><LookupTablesView tables={draft.lookupTables} isDark={isDark} currency={currency} /></div>
          </Section>
          <JsonPreviewSection isDark={isDark} data={requestJson} description="The requests Create Record sends, in order: Save Configuration and Activate stay in this app; Create in Salesforce writes the attribute adjustment records, then the pricing procedure." />
        </div>
      </RecordPreviewScreen>
    );
  }

  const formView = (
    <div className="flex flex-col gap-6">
      {/* ── Header ── */}
      <div>
        <div className="flex items-center gap-2">
          <span style={{ color: rc.sectionIcon, display: "inline-flex" }}><Ic n="sliders" s={14} /></span>
          <span className="text-[12px] font-semibold" style={{ color: rc.sectionLabel }}>{title}</span>
        </div>
        <p className="text-[12px] leading-relaxed" style={{ color: rc.dim, marginTop: 6 }}>
          Describe the product and how its attribute values change the price, in plain English. The system identifies the product,
          discovers its attributes and values, checks for existing adjustments, and validates every rule before anything is saved —
          you never need the underlying record Ids.
        </p>
      </div>

      {/* ── Prompt card ── */}
      <RecordAiPrompt isDark={isDark} subject="product and how its attribute values change the price" prompt={prompt} rows={5}
        onPromptChange={v => { setPrompt(v); if (analysis || pre) resetAll(); }}
        onGenerate={() => { if (!busy) void runAnalyze(); }} generating={loading} generateLabel="Create Pricing Procedure" placeholder={PROMPT_PLACEHOLDER}
        status={<RecordGhostButton isDark={isDark} small icon="x" label="Clear" disabled={!prompt || !!busy} onClick={() => { setPrompt(""); resetAll(); }} />}>
        <p style={{ fontSize: 11.5, color: rc.dim, margin: 0 }}>Name the product and the attribute-based adjustments you want. Name just the product to see all of its attributes and price them in a table.</p>

        <Section title="Prompt Guide" icon="info" isDark={isDark} defaultOpen={false}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 8 }}>
            <PipelineChips steps={PIPELINE_STEPS} t={t} />
            <GuideTier label="Required" color="#22C55E" isDark={isDark}>
              {REQUIRED_GROUPS.map(g => <GuideGroup key={g.heading} heading={g.heading} points={g.points} t={t} />)}
              <GuideNote t={t} color="#22C55E">The product is checked in Salesforce first; its attributes and values decide which rules are valid. Values are never invented.</GuideNote>
            </GuideTier>
            <GuideTier label="Recommended" color={t.accentBlue} isDark={isDark}>
              {RECOMMENDED_GROUPS.map(g => <GuideGroup key={g.heading} heading={g.heading} points={g.points} t={t} />)}
            </GuideTier>
            <GuideTier label="Optional" color="#94A3B8" isDark={isDark}>
              <GuideGroup points={OPTIONAL_ITEMS} t={t} dot={t.dim} />
            </GuideTier>
          </div>
        </Section>

        <GuidanceBox isDark={isDark} items={[
          { strong: "You do not need to provide Salesforce IDs.", text: "Use names for products, attributes and values; they are resolved and validated against Salesforce." },
          { strong: "Existing adjustments are never overwritten silently.", text: "If the product already has attribute-based adjustments, you'll see them and choose whether to edit them." },
        ]} />

        <Section title="Example Prompts" icon="list" isDark={isDark} defaultOpen={false}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 8 }}>
            {EXAMPLE_PROMPTS.map(ex => (
              <div key={ex.label} style={{ borderRadius: 10, border: `1px solid ${t.border}`, background: t.surfaceAlt, padding: "10px 12px" }}>
                <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: t.dim, margin: "0 0 5px" }}>{ex.label}</p>
                <p style={{ fontSize: 12, color: t.body, margin: 0, fontStyle: "italic" }}>&ldquo;{ex.prompt}&rdquo;</p>
                <div style={{ marginTop: 8 }}><GhostButton label="Use This Example" icon="sparkles" isDark={isDark} onClick={() => { setPrompt(ex.prompt); resetAll(); }} /></div>
              </div>
            ))}
          </div>
        </Section>
      </RecordAiPrompt>

      {/* ── Analysis result area ── */}
      <RecordSection isDark={isDark} icon="check-circle" label="Analysis, Review & Create" columns={0} index={1}>
      <div style={{ minHeight: 100, margin: -20 }}>
        {loading ? (
          <div style={{ padding: 32, display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}><Spinner isDark={isDark} /><span style={{ fontSize: 12.5, color: t.body }}>Analyzing pricing requirement…</span></div>
        ) : !analysis && !pre && !error ? (
          <EmptyState isDark={isDark} icon="sparkles" title="Validation results will appear here" hint="Submit a prompt above and this area will show the product, its attributes, any existing adjustments and the pricing rules." />
        ) : (
          <div>
            <StepChecklist isDark={isDark} items={checklist} />
            <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
              {error && <WarnPanel isDark={isDark} title="Something went wrong"><p style={{ fontSize: 12.5, color: t.body, margin: 0 }}>{error}</p></WarnPanel>}

              {pre && (
                <WarnPanel isDark={isDark} title={pre.stage === "product-not-found" ? "Product Not Found" : pre.stage === "product-ambiguous" ? "Multiple Products Matched" : pre.stage === "no-attributes" ? "No Attributes Configured" : "Couldn't Understand the Prompt"}>
                  <p style={{ fontSize: 12.5, color: t.body, margin: 0 }}>{pre.message}</p>
                  {"candidates" in pre && pre.candidates.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {pre.candidates.map(c => <SuggestionButton key={c.id} isDark={isDark} label={c.productCode ? `${c.name} (${c.productCode})` : c.name} onClick={() => void runAnalyze({ productId: c.id })} />)}
                    </div>
                  )}
                  {pre.stage === "no-attributes" && <a href="/data?module=products" style={{ color: t.accent, fontSize: 12.5 }}>Open Products to configure attributes →</a>}
                </WarnPanel>
              )}

              {analysis && (<>
                {/* Product + its attributes */}
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#22C55E", fontWeight: 700, fontSize: 13 }}><Ic n="check-circle" s={16} /> Product Found</div>
                  <div style={{ fontSize: 13, color: t.heading, fontWeight: 600, marginTop: 2 }}>{analysis.product.name}</div>
                </div>
                <div>
                  <p style={{ fontSize: 11.5, fontWeight: 700, color: t.heading, margin: "0 0 8px" }}>Existing Product Attributes</p>
                  <PlanTable isDark={isDark} head={["Attribute", "Existing Values", "Price Impacting", "Usable"]} rows={analysis.attributes.map(a => [
                    <b key="n" style={{ color: t.heading }}>{a.label}</b>,
                    a.values.join(", ") || <i key="f" style={{ color: t.dim }}>(free value)</i>,
                    a.priceImpacting === null ? "—" : a.priceImpacting ? "Yes" : "No",
                    a.usable ? <span key="u" style={{ color: "#22C55E" }}>Yes</span> : <span key="u" style={{ color: t.warn }}>{a.unusableReason ?? "No"}</span>,
                  ])} />
                </div>
                {analysis.warnings.map((w, i) => <Note key={i} isDark={isDark} tone="warn">{w}</Note>)}
                {analysis.interpreterNote && <div style={{ fontSize: 11.5, color: t.dim }}>{analysis.interpreterNote}</div>}

                {/* Existing adjustments → do you want to edit them? */}
                {existingStep && (() => {
                  const sources = editSources(analysis);
                  const src = sources.find(s => s.key === editTarget) ?? sources[0];
                  if (!src) return null;
                  return (
                    <WarnPanel isDark={isDark} title={existingStep === "edited" ? "Existing Adjustments Edited" : "Existing Attribute Adjustments Found"} tone={existingStep === "edited" ? "ok" : "warn"}>
                      {sources.length > 1 && existingStep !== "edited" && (
                        <label style={{ fontSize: 12.5, color: t.body, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          Adjustments from
                          <select value={src.key} disabled={existingStep === "editing"} onChange={e => setEditTarget(e.target.value)} style={selectStyle(isDark)}>
                            {sources.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                          </select>
                        </label>
                      )}
                      {existingStep === "ask" && (<>
                        <p style={{ fontSize: 12.5, color: t.body, margin: 0 }}>{analysis.product.name} already has {src.rules.length} attribute-based adjustment{src.rules.length === 1 ? "" : "s"} in <b>{src.label}</b>:</p>
                        <PlanTable isDark={isDark} head={["Attribute Conditions", "Adjustment Type", "Adjustment"]} alignRight={[2]} rows={src.rules.map(r => [r.conditions.map(conditionLabel).join(` ${r.logic} `), adjType(r), <b key="a" style={{ color: t.heading }}>{adjustmentLabel(r.adjustment, currency)}</b>])} />
                        {analysis.existing.nativeImport && analysis.existing.nativeImport.skipped.length > 0 && !src.procedure && <Note isDark={isDark} tone="warn">{analysis.existing.nativeImport.skipped.length} Salesforce adjustment(s) can&apos;t be edited here: {analysis.existing.nativeImport.skipped.map(s => s.reason).join(" ")}</Note>}
                        {analysis.requested.length > 0 && <div style={{ fontSize: 12, color: t.dim }}>Your prompt&apos;s {analysis.requested.length} rule{analysis.requested.length === 1 ? "" : "s"} will be shown in the editor: a rule for the same attribute values changes that adjustment, others are added.</div>}
                        <div style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>Do you want to edit them?</div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <PrimaryButton label="Yes, edit them" icon="edit" isDark={isDark} disabled={!!busy} onClick={() => setExistingStep("editing")} />
                          <GhostButton label="No, keep them and continue" icon="arrow-right" isDark={isDark} disabled={!!busy} onClick={() => { setExistingStep(null); setExistingAnswered(true); void afterExistingDecision(analysis, askedAboutRest); }} />
                        </div>
                      </>)}
                      {existingStep === "editing" && (<>
                        {src.procedure?.publishedVersion && <Note isDark={isDark}>Version {src.procedure.publishedVersion} is published to Salesforce. After saving and activating the edited version, republish it (Saved Procedures → Show in Salesforce Calculation Details) so quotes use the new adjustments.</Note>}
                        {!src.procedure && <Note isDark={isDark} tone="warn">These adjustments were created outside this module (for example by the Attribute-Based Pricing Procedure). Your edits are saved as a new procedure here; the original Salesforce records aren&apos;t changed. They price in priority mode (one matching combination), the way Salesforce applies them.</Note>}
                        <ExistingAdjustmentsEditor key={src.key} isDark={isDark} sourceLabel={src.label} baseRules={src.rules} requested={analysis.requested} attributes={pricableAttributes(analysis)} currency={currency} currencyLabel={currencyLabel}
                          submitLabel={busy === "Generating" ? "Generating…" : src.procedure ? `Build version ${src.procedure.latestVersion + 1}` : "Build Pricing Rules"} busy={!!busy}
                          onSubmit={rs => void submitEdits(analysis, rs)} onCancel={() => setExistingStep("ask")} />
                      </>)}
                      {existingStep === "edited" && (
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12.5, color: t.body }}>Your edits to {src.label} are below for review.</span>
                          <GhostButton label="Edit again" icon="edit" isDark={isDark} disabled={!!busy} onClick={() => { setDraft(null); setRules([]); setChoice(null); setExistingStep("editing"); }} />
                        </div>
                      )}
                    </WarnPanel>
                  );
                })()}

                {/* Price the attributes the prompt didn't (all of them, or the rest) */}
                {grid && (grid.mode === "ask" ? (
                  <WarnPanel isDark={isDark} title="More Attributes Without Pricing">
                    <p style={{ fontSize: 12.5, color: t.body, margin: 0 }}>There {grid.attributes.length === 1 ? "is" : "are"} still {grid.attributes.length} more attribute{grid.attributes.length === 1 ? "" : "s"} on {analysis.product.name} without pricing: <b>{grid.attributes.map(a => a.label).join(", ")}</b>. Do you want to assign attribute-based pricing for {grid.attributes.length === 1 ? "it" : "them"}?</p>
                    <div style={{ display: "flex", gap: 8 }}>
                      <PrimaryButton label="Yes, price them" icon="check" isDark={isDark} disabled={!!busy} onClick={() => setGrid({ mode: "rest", attributes: grid.attributes })} />
                      <GhostButton label="No, build the procedure" icon="arrow-right" isDark={isDark} disabled={!!busy} onClick={() => { setAskedAboutRest(true); void continueAfterAnalysis(analysis); }} />
                    </div>
                  </WarnPanel>
                ) : (
                  <div style={{ borderRadius: 12, border: `1px solid ${t.accent}40`, padding: 14 }}>
                    <AttributePricingGrid isDark={isDark} attributes={grid.attributes} currencyLabel={currencyLabel}
                      title={grid.mode === "all" ? `Assign Attribute Pricing — ${analysis.product.name} has ${grid.attributes.length} attribute${grid.attributes.length === 1 ? "" : "s"}` : "Price the remaining attributes"}
                      intro={grid.mode === "all" ? `Your prompt names ${analysis.product.name} but no price adjustment. For each value you want to price, choose Increase, Decrease or Override price, then a percentage or an amount. Values left at "No change" keep the list price.` : "Choose Increase, Decrease or Override price for the values you want to price. They are added to the rules from your prompt."}
                      submitLabel={grid.mode === "all" ? "Build Pricing Rules" : "Add to the rules"} cancelLabel={grid.mode === "all" ? "Cancel" : "Skip, build the procedure"}
                      onSubmit={addGridRules}
                      onCancel={() => { if (grid.mode === "all") setGrid(null); else { setAskedAboutRest(true); void continueAfterAnalysis(analysis); } }} />
                  </div>
                ))}

                {/* Rules interpreted from the prompt: problems get fix controls */}
                {intents.length > 0 && !draft && existingStep !== "editing" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <p style={{ fontSize: 11.5, fontWeight: 700, color: t.heading, margin: 0 }}>Pricing Rules From the Prompt</p>
                    <PlanTable isDark={isDark} head={["Prompt Text", "Attribute Conditions", "Adjustment", "Status"]} rows={analysis.resolutions.map(res => {
                      const intent = intents.find(i => i.id === res.intentId)!;
                      return [
                        <span key="p" style={{ fontStyle: "italic" }}>&ldquo;{intent.sourceText}&rdquo;</span>,
                        res.rule ? res.rule.conditions.map(conditionLabel).join(` ${res.rule.logic} `) : "—",
                        res.rule ? <b key="a" style={{ color: t.heading }}>{adjustmentLabel(res.rule.adjustment, currency)}</b> : "—",
                        res.status === "valid" ? <span key="s" style={{ color: "#22C55E", fontWeight: 600 }}>Valid</span> : <span key="s" style={{ color: t.warn, fontWeight: 600 }}>Needs attention</span>,
                      ];
                    })} />
                    {analysis.resolutions.flatMap(res => res.issues.filter(i => i.severity === "warning").map((iss, k) => <div key={`${res.intentId}-${k}`} style={{ fontSize: 11.5, color: t.dim }}>• {iss.message}</div>))}
                    {analysis.resolutions.filter(r => r.status === "invalid").map(res => {
                      const intent = intents.find(i => i.id === res.intentId)!;
                      return (
                        <WarnPanel key={res.intentId} isDark={isDark} title="Attribute Mismatch">
                          <div style={{ fontSize: 12.5, color: t.heading }}>&ldquo;{intent.sourceText}&rdquo;</div>
                          {res.issues.filter(i => i.severity === "error").map((iss, k) => (
                            <div key={k} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              <div style={{ fontSize: 12.5, color: t.body }}>{iss.message}</div>
                              {iss.availableValues && iss.availableValues.length > 0 && (
                                <FixValue isDark={isDark} options={iss.availableValues} suggestion={iss.suggestion ?? null} label={iss.enteredValue !== undefined ? "Use available value" : "Use attribute"}
                                  onUse={v => patchIntent(intent.id, it => {
                                    for (const c of it.conditions) {
                                      if (c.kind !== "attribute") continue;
                                      if (iss.enteredValue === undefined && c.attribute.toLowerCase() === (iss.attributeName ?? "").toLowerCase()) c.attribute = v;
                                      else if (iss.enteredValue !== undefined) c.values = c.values.map(x => (x === iss.enteredValue ? v : x));
                                    }
                                    return it;
                                  })} />
                              )}
                            </div>
                          ))}
                          {(intent.adjustment.value === null || intent.adjustment.direction === null) && <FixAdjustment isDark={isDark} intent={intent} onApply={adj => patchIntent(intent.id, it => ({ ...it, adjustment: adj, problems: [] }))} />}
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                            <GhostButton label="Ignore this rule" icon="x" isDark={isDark} onClick={() => patchIntent(intent.id, () => null)} />
                            {res.issues.some(i => i.area === "attribute") && <a href="/data?module=products" target="_blank" rel="noreferrer" style={{ fontSize: 12, color: t.accent }}>Modify the product&apos;s attributes (Products) →</a>}
                          </div>
                        </WarnPanel>
                      );
                    })}
                  </div>
                )}

                {/* Saved procedures for this product, when the user kept them and the prompt adds rules */}
                {analysis.existing.procedures.length > 0 && !existingStep && intents.length > 0 && !draft && !grid && (
                  <WarnPanel isDark={isDark} title="Existing Configuration">
                    <p style={{ fontSize: 12.5, color: t.body, margin: 0 }}>Update an existing procedure for {analysis.product.name} with these rules, add them to it, or create a separate procedure.</p>
                    {analysis.existing.procedures.map(p => {
                      const diff = analysis.existing.diffs[p.id];
                      return (
                        <div key={p.id} style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: t.heading }}>{p.name} <span style={{ fontWeight: 400, color: t.dim, fontSize: 12 }}>· v{p.latestVersion}{p.activeVersion ? ` (v${p.activeVersion} active)` : ""} · {p.status}</span></div>
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <GhostButton label={viewing === p.id ? "Hide Rules" : "View Rules"} icon="list" isDark={isDark} onClick={() => setViewing(viewing === p.id ? null : p.id)} />
                            <GhostButton label="Update Existing" icon="refresh" isDark={isDark} disabled={!!busy || !analysis.allValid} onClick={() => chooseExisting("update", p.id)} />
                            <GhostButton label="Add to Existing" icon="plus" isDark={isDark} disabled={!!busy || !analysis.allValid} onClick={() => chooseExisting("add", p.id)} />
                          </div>
                          {viewing === p.id && <PlanTable isDark={isDark} head={["Seq", "Attribute Conditions", "Adjustment"]} rows={p.rules.map(r => [String(r.sequence), r.conditions.map(conditionLabel).join(` ${r.logic} `), adjustmentLabel(r.adjustment, currency)])} />}
                          {diff && diff.rows.length > 0 && <PlanTable isDark={isDark} head={["Requested", "Status", "Existing"]} rows={diff.rows.map(row => [
                            `${row.requested.conditions.map(conditionLabel).join(` ${row.requested.logic} `)} → ${adjustmentLabel(row.requested.adjustment, currency)}`,
                            <span key="c">{row.classification === "new" ? "New" : row.classification === "update" ? "Requires update" : row.classification === "conflict" ? "Conflict" : "Unchanged"}<div style={{ fontSize: 11.5, color: t.dim }}>{row.note}</div></span>,
                            row.existing ? adjustmentLabel(row.existing.adjustment, currency) : "—",
                          ])} />}
                        </div>
                      );
                    })}
                    <div><GhostButton label="Create a separate new procedure" icon="plus" isDark={isDark} disabled={!!busy || !analysis.allValid} onClick={() => runDraft(analysis, { mode: "new" }, {}, "sequential", { name: `${procedureName(analysis.product.name)} ${analysis.existing.procedures.length + 1}` })} /></div>
                  </WarnPanel>
                )}

                {busy === "Generating" && <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, color: t.body }}><Spinner isDark={isDark} size={14} /> Building pricing rules…</div>}

                {/* ── Review ── */}
                {draft && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14, borderTop: `1px solid ${t.border}`, paddingTop: 16 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, color: draft.validation.ok ? "#22C55E" : t.warn, fontWeight: 700, fontSize: 13 }}>
                      <Ic n={draft.validation.ok ? "check-circle" : "alert"} s={16} /> {draft.validation.ok ? "Pricing rules ready for review" : "Pricing rules need attention"}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: 12.5, color: t.body }}>
                      <span><strong style={{ color: t.heading }}>Product:</strong> {analysis.product.name}</span>
                      <span><strong style={{ color: t.heading }}>List Price:</strong> {money(analysis.product.basePrice, currency)}</span>
                      <span><strong style={{ color: t.heading }}>Currency:</strong> {currency ?? "—"}</span>
                      <span><strong style={{ color: t.heading }}>Version:</strong> {draft.version}{draft.baseProcedure ? ` of ${draft.baseProcedure.name}` : " (new procedure)"}</span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
                      <Field label="Procedure Name" isDark={isDark} required><input value={name} disabled={!!saved} onChange={e => { setName(e.target.value); setDirty(true); }} style={inputStyle(t)} /></Field>
                      <Field label="Description" isDark={isDark}><input value={description} disabled={!!saved} onChange={e => { setDescription(e.target.value); setDirty(true); }} style={inputStyle(t)} /></Field>
                      <Field label="How Matching Rules Combine" isDark={isDark} required>
                        <select value={mode} disabled={!!saved} onChange={e => { setMode(e.target.value as CalculationMode); setDirty(true); }} style={selectStyle(isDark)}>
                          {(Object.keys(CALCULATION_MODE_LABELS) as CalculationMode[]).map(m => <option key={m} value={m}>{CALCULATION_MODE_LABELS[m]}</option>)}
                        </select>
                      </Field>
                    </div>
                    <PlanTable isDark={isDark} head={["Seq", "Attribute Conditions", "Adjustment Type", "Direction", "Value", ""]} rows={rules.map((r, idx) => [
                      <input key="s" type="number" value={r.sequence} disabled={!!saved} style={{ ...selectStyle(isDark), width: 64 }} onChange={e => { const v = Number(e.target.value); setRules(rs => rs.map((x, i) => (i === idx ? { ...x, sequence: v } : x))); setDirty(true); }} />,
                      r.conditions.map(conditionLabel).join(` ${r.logic} `),
                      <select key="m" value={r.adjustment.method} disabled={!!saved} style={selectStyle(isDark)} onChange={e => { setRules(rs => rs.map((x, i) => (i === idx ? { ...x, adjustment: { ...x.adjustment, method: e.target.value as "percent" | "amount" | "override" } } : x))); setDirty(true); }}>
                        <option value="percent">Percentage</option><option value="amount">Fixed</option><option value="override">Override Price</option>
                      </select>,
                      r.adjustment.method === "override" ? <span key="d" style={{ color: t.dim }}>Sets the price</span> : (
                        <select key="d" value={r.adjustment.direction} disabled={!!saved} style={selectStyle(isDark)} onChange={e => { setRules(rs => rs.map((x, i) => (i === idx ? { ...x, adjustment: { ...x.adjustment, direction: e.target.value as "charge" | "discount" } } : x))); setDirty(true); }}>
                          <option value="charge">Increase</option><option value="discount">Decrease</option>
                        </select>
                      ),
                      <input key="v" type="number" min={0} step="any" value={r.adjustment.value} disabled={!!saved} style={{ ...selectStyle(isDark), width: 100 }} onChange={e => { const v = Number(e.target.value); setRules(rs => rs.map((x, i) => (i === idx ? { ...x, adjustment: { ...x.adjustment, value: v } } : x))); setDirty(true); }} />,
                      saved ? "" : <button key="x" title="Remove rule" onClick={() => { setRules(rs => rs.filter((_, i) => i !== idx)); setDirty(true); }} style={{ background: "none", border: "none", color: t.error, cursor: "pointer" }}><Ic n="x" s={14} /></button>,
                    ])} />
                    {dirty && (
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <PrimaryButton label="Apply Edits & Rebuild" icon="refresh" isDark={isDark} disabled={!!busy} onClick={() => choice && runDraft(analysis, choice, decisions, mode, { rules, name, description })} />
                        <span style={{ fontSize: 12, color: t.warn }}>You have unapplied edits. Rebuild before continuing.</span>
                      </div>
                    )}
                    {draft.baseProcedure && <div><p style={{ fontSize: 11.5, fontWeight: 700, color: t.heading, margin: "0 0 6px" }}>Changes to {draft.baseProcedure.name}</p><ChangeSummaryView s={draft.changeSummary} isDark={isDark} /></div>}
                    <ValidationView v={draft.validation} isDark={isDark} />

                    <Section title="Generated Expression Set" icon="code" isDark={isDark} defaultOpen={false}>
                      <div style={{ paddingTop: 8 }}><ExpressionSetView es={draft.expressionSet} isDark={isDark} procedureName={procName} currency={currency} /></div>
                    </Section>
                    <Section title={`Generated Lookup Tables (${draft.lookupTables.length})`} icon="table" isDark={isDark} defaultOpen={false}>
                      <div style={{ paddingTop: 8 }}><LookupTablesView tables={draft.lookupTables} isDark={isDark} currency={currency} /></div>
                    </Section>

                    {/* ── Review & Create: opens the Preview Record screen (Save → Activate → Create in Salesforce run from there) ── */}
                    <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      {saved && !inSalesforce && <span style={{ fontSize: 12, color: t.dim }}>{saved.name} v{saved.latestVersion} is saved in this app — nothing is in Salesforce yet.</span>}
                      {saved && inSalesforce ? (
                        <GhostButton label="Open in Saved Procedures" icon="layers" isDark={isDark} onClick={() => onOpenProcedure(saved.id)} />
                      ) : (
                        <PrimaryButton label="Review & Create" icon="arrow-right" isDark={isDark} disabled={dirty || !draft.validation.ok || !!busy} onClick={() => setScreen("preview")} />
                      )}
                    </div>
                    {saved && (
                      <Section title="Try It on a Sample Line" icon="activity" isDark={isDark} defaultOpen={false}>
                        <div style={{ paddingTop: 8 }}><Simulator isDark={isDark} procedureId={saved.id} version={saved.latestVersion} attributes={analysis.attributes.map(a => ({ name: a.name, values: a.values }))} basePrice={analysis.product.basePrice} currency={currency} /></div>
                      </Section>
                    )}

                    {!saved && (
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 11.5, color: t.dim, paddingTop: 4, borderTop: `1px solid ${t.border}` }}>
                        <span style={{ flexShrink: 0, marginTop: 1 }}><Ic n="info" s={12} /></span>
                        <span>Nothing has been saved or created in Salesforce yet. Review &amp; Create shows a preview first; Create Record then saves, activates and creates it in Salesforce.</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Salesforce records for this product, for reference */}
                {analysis.existing.native.available && analysis.existing.native.rows.length > 0 && (
                  <Section title={`Salesforce Attribute Adjustment Records (${analysis.existing.native.rows.length})`} icon="external-link" isDark={isDark} defaultOpen={false}>
                    <div style={{ paddingTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
                      <PlanTable isDark={isDark} head={["Conditions", "Adjustment (Salesforce value)", "Schedule", "Created By"]} rows={analysis.existing.native.rows.map(r => [
                        r.conditions.map(c => `${c.attribute} = ${c.value}`).join(" AND "), `${r.adjustmentType ?? "—"} ${r.adjustmentValue ?? ""}`, r.scheduleName ?? "—",
                        r.ownerProcedureId ? `This module (${analysis.existing.procedures.find(p => p.id === r.ownerProcedureId)?.name ?? "a procedure"})` : "Outside this module",
                      ])} />
                      <div style={{ fontSize: 11.5, color: t.dim }}>Salesforce stores a charge as a negative value and a discount as a positive one. Rows created outside this module are never changed here.</div>
                    </div>
                  </Section>
                )}
              </>)}
            </div>
          </div>
        )}
      </div>
      </RecordSection>

      <JsonPreviewSection isDark={isDark} data={requestJson} description="The requests this form sends to the app, in order: Analyze reads the prompt; Save Configuration and Activate stay in this app; Create in Salesforce writes the attribute adjustment records, then the pricing procedure." />
    </div>
  );

  return frame ? <>{frame(formView)}</> : formView;
}

function FixValue({ isDark, options, suggestion, onUse, label }: { isDark: boolean; options: string[]; suggestion: string | null; onUse: (v: string) => void; label: string }) {
  const [v, setV] = useState(suggestion && options.includes(suggestion) ? suggestion : options[0]);
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <select value={v} onChange={e => setV(e.target.value)} style={selectStyle(isDark)}>{options.map(o => <option key={o} value={o}>{o}{o === suggestion ? " (closest)" : ""}</option>)}</select>
      <SuggestionButton isDark={isDark} label={label} onClick={() => onUse(v)} />
    </div>
  );
}

function FixAdjustment({ isDark, intent, onApply }: { isDark: boolean; intent: RuleIntent; onApply: (a: RuleIntent["adjustment"]) => void }) {
  const [direction, setDirection] = useState(intent.adjustment.direction ?? "charge");
  const [method, setMethod] = useState(intent.adjustment.method ?? "percent");
  const [value, setValue] = useState(intent.adjustment.value !== null ? String(intent.adjustment.value) : "");
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <select value={direction} onChange={e => setDirection(e.target.value as "charge" | "discount")} style={selectStyle(isDark)}><option value="charge">Increase</option><option value="discount">Decrease</option></select>
      <select value={method} onChange={e => setMethod(e.target.value as "percent" | "amount" | "override")} style={selectStyle(isDark)}><option value="percent">Percentage</option><option value="amount">Fixed</option><option value="override">Override Price</option></select>
      <input type="number" min={0} step="any" value={value} onChange={e => setValue(e.target.value)} style={{ ...selectStyle(isDark), width: 100 }} />
      <SuggestionButton isDark={isDark} label="Set adjustment" disabled={!value || Number(value) <= 0} onClick={() => onApply({ direction, method, value: Number(value) })} />
    </div>
  );
}
