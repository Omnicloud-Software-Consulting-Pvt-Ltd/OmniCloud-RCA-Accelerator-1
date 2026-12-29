"use client";

/**
 * Reusable Bundle-Based Pricing — AI-guided create flow, laid out like BundleBasedPricingCreate.tsx and the reusable
 * Tier/Volume cards (prompt card with Prompt Guide + example prompts, result area with a step checklist, an editable
 * component table, a review box and creation progress). Every bundle reuses ONE Salesforce pricing procedure; each bundle
 * only gets its own component adjustment rows in the org's bundle schedule. Nothing is written to Salesforce until the
 * user clicks Create in Salesforce.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Ic, tokens, Section, Pill, GhostButton, EmptyState, Spinner, inputStyle } from "../shared";
import { WarningsDisclosure } from "@/components/ui/Disclosure";
import { RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordAiPrompt, RecordPrimaryButton, RecordGhostButton, JsonPreviewSection, recordFormColors } from "@/components/forms/RecordForm";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";
import { ProcedureBadge } from "../attribute-combination/recordBits";
import { Table as DataTable } from "../attribute-combination/ui";
import { api, money } from "../attribute-combination/ui";
import type { BundleCreateResult, BundlePreview, BundleRemovePreview, BundleRemoveResult, BundleWorkspace } from "@/lib/pricing-rules/bundle-shared/server/bundleShared";
import type { BundleDetails, BundleHit, BundleInterpretation } from "@/lib/pricing-rules/bundle-shared/server/interpret";
import type { BundleRecord } from "@/lib/pricing-rules/bundle-shared/server/store";
import { ADJ_KINDS, bundleBreakdown, componentKey, componentPrice, describeAdjustment, matchComponents, validateAdjustments, type AdjKind, type BundleComponent, type BundleLevelAdjustment, type ComponentAdjustment } from "@/lib/pricing-rules/bundle-shared/bundle";

const BASE = "/api/pricing-rules/bundle-shared";
/** One component row being edited ("None" = no adjustment). `key` = parent + product, so nested components stay distinct. */
interface EditRow { key: string; kind: AdjKind | "None"; value: string }
/** The whole-bundle row being edited. */
interface LevelRow { kind: AdjKind | "None"; value: string }
const NO_LEVEL: LevelRow = { kind: "None", value: "" };
const levelOf = (r: LevelRow): BundleLevelAdjustment | null => (r.kind === "None" ? null : { kind: r.kind, value: Number(r.value) });
const levelRowOf = (b: BundleLevelAdjustment | null | undefined): LevelRow => (b ? { kind: b.kind, value: String(b.value) } : NO_LEVEL);
const suffix = (kind: AdjKind | "None", currency: string | null) => (kind === "Percentage" ? "%" : kind === "Amount" ? `${currency ?? ""} off` : kind === "Override" ? `= ${currency ?? ""}` : "");

const PIPELINE_STEPS = ["Prompt", "Identify Bundle", "Verify Bundle exists in Salesforce", "Discover Bundle Components", "Validate Component Adjustments", "Save & Review", "Create in Salesforce"];
const REQUIRED_POINTS = [
  "The name of ONE existing bundle (parent product) — it must already exist in Salesforce with its components.",
  "At least one adjustment: on a component inside the bundle, or on the whole bundle (a percentage off, a fixed amount off, or an override price).",
];
const RECOMMENDED_POINTS = [
  "Name each component you want priced, e.g. \"Warranty 10% off, Mouse ₹500 off, Printer Bundle priced at ₹10,000\".",
  "Use \"all other components 5% off\" to give the rest of the components one adjustment.",
  "Use \"the whole bundle 10% off\" to discount the bundle line itself. It is never spread over the components.",
  "Components inside a sub-bundle (nested bundles) are listed under it and can be adjusted the same way.",
];
const OPTIONAL_POINTS = ["Describe another bundle in a new prompt — it reuses the same pricing procedure."];
const EXAMPLE_PROMPTS: { label: string; prompt: string }[] = [
  { label: "Component adjustments", prompt: "Bundle based pricing for Laptop Pro Bundle: Warranty 10% off, Mouse ₹500 off, Printer Bundle priced at ₹10,000." },
  { label: "One component plus the rest", prompt: "For the Laptop Basic Bundle give Antivirus 50% discount and all other components 5% off." },
  { label: "Whole bundle", prompt: "For the Smart Office Productivity Bundle: the whole bundle 10% off." },
];
const PROMPT_PLACEHOLDER = "Describe ONE bundle and how its components should be priced inside it, in plain English...";

function GuideTier({ label, color, isDark, points }: { label: string; color: string; isDark: boolean; points: string[] }) {
  const t = tokens(isDark);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <Pill label={label} color={color} isDark={isDark} />
      <ul style={{ margin: 0, paddingLeft: 16 }}>{points.map((p, i) => <li key={i} style={{ fontSize: 12.5, color: t.body, marginBottom: 2 }}>{p}</li>)}</ul>
    </div>
  );
}
function SuggestionButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 999, border: "none", background: "linear-gradient(90deg, #00D4FF, #1E90FF)", color: "#04101F", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>
      <Ic n="check" s={13} /> {label}
    </button>
  );
}
function WarnPanel({ isDark, title, children }: { isDark: boolean; title: string; children: ReactNode }) {
  const t = tokens(isDark);
  return (
    <div style={{ padding: 4 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, color: t.warn, marginBottom: 8 }}><Ic n="alert" s={16} /> <span style={{ fontWeight: 600, fontSize: 13.5 }}>{title}</span></div>
      <div style={{ fontSize: 13, color: t.body }}>{children}</div>
    </div>
  );
}
function Check({ isDark, ok, children }: { isDark: boolean; ok: boolean | "warn"; children: ReactNode }) {
  const t = tokens(isDark);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: t.body }}>
      <span style={{ color: ok === true ? "#22c55e" : ok === "warn" ? t.warn : t.error, display: "inline-flex" }}><Ic n={ok === true ? "check" : "alert"} s={13} /></span>{children}
    </div>
  );
}
const GLYPH = { done: "✓", warning: "⚠", failed: "✕" } as const;

function AdjRow({ isDark, name, priced, qty, list, row, currency, label, onChange, result, highlight }: {
  isDark: boolean; name: ReactNode; priced: ReactNode; qty: string; list: string; row: { kind: AdjKind | "None"; value: string }; currency: string | null; label: string;
  onChange: (patch: { kind?: AdjKind | "None"; value?: string }) => void; result: ReactNode; highlight: boolean;
}) {
  const t = tokens(isDark);
  return (
    <tr style={{ borderTop: `1px solid ${t.border}` }}>
      <td style={{ padding: "6px 12px", color: t.heading, fontWeight: 600 }}>{name}</td>
      <td style={{ padding: "6px 12px" }}>{priced}</td>
      <td style={{ padding: "6px 12px", color: t.body }}>{qty}</td>
      <td style={{ padding: "6px 12px", color: t.body }}>{list}</td>
      <td style={{ padding: "6px 8px" }}>
        <select aria-label={`${label} discount type`} value={row.kind} onChange={e => onChange({ kind: e.target.value as AdjKind | "None", value: e.target.value === "None" ? "" : row.value || "0" })} style={{ ...inputStyle(t), width: 160 }}>
          <option value="None">None</option>
          {ADJ_KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </td>
      <td style={{ padding: "6px 8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input type="number" aria-label={`${label} value`} disabled={row.kind === "None"} value={row.value} onChange={e => onChange({ value: e.target.value })} style={{ ...inputStyle(t, { readOnly: row.kind === "None" }), width: 110 }} />
          <span style={{ fontSize: 12, color: t.dim, whiteSpace: "nowrap" }}>{suffix(row.kind, currency)}</span>
        </div>
      </td>
      <td style={{ padding: "6px 12px", color: highlight ? "#22c55e" : t.body, fontWeight: highlight ? 600 : 400 }}>{result}</td>
    </tr>
  );
}
function ComponentName({ c, isDark }: { c: BundleComponent; isDark: boolean }) {
  const t = tokens(isDark);
  const lvl = c.level ?? 1;
  return (
    <span style={{ paddingLeft: (lvl - 1) * 18, display: "inline-block" }}>
      {lvl > 1 ? "↳ " : ""}{c.name}{c.code ? <span style={{ color: t.dim, fontWeight: 400 }}> ({c.code})</span> : null}
      {lvl > 1 && c.parentName ? <div style={{ color: t.dim, fontWeight: 400, fontSize: 11 }}>inside {c.parentName}</div> : null}
      {c.isBundle ? <div style={{ color: t.dim, fontWeight: 400, fontSize: 11 }}>sub-bundle — its components are listed below it</div> : null}
    </span>
  );
}
function PricedPill({ c, isDark }: { c: BundleComponent; isDark: boolean }) {
  const t = tokens(isDark);
  return c.includedInBundle === true ? <Pill label="Included in bundle price" color={t.warn} isDark={isDark} /> : c.includedInBundle === false ? <Pill label="Separately" color="#22c55e" isDark={isDark} /> : <span style={{ color: t.dim }}>—</span>;
}

const FORM_STEPS = [{ id: "describe", label: "Describe" }, { id: "rows", label: "Bundle & Components" }, { id: "create", label: "Review & Create" }];

export default function BundleSharedWorkspace({ isDark, onCancel }: { isDark: boolean; onCancel?: () => void }) {
  const t = tokens(isDark);
  const [ws, setWs] = useState<BundleWorkspace | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [interp, setInterp] = useState<BundleInterpretation | null>(null);
  const [details, setDetails] = useState<BundleDetails | null>(null);
  const [rows, setRows] = useState<EditRow[]>([]);
  const [level, setLevel] = useState<LevelRow>(NO_LEVEL);
  const [matchNotes, setMatchNotes] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<BundleHit[] | null>(null);
  const [preview, setPreview] = useState<BundlePreview | null>(null);
  const [creating, setCreating] = useState(false);
  const [createResult, setCreateResult] = useState<BundleCreateResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<BundleWorkspace>(BASE).then(w => { if (!cancelled) setWs(w); }).catch(e => { if (!cancelled) setWsError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  const currency = details?.currency ?? ws?.currency ?? null;
  const cur = (v: number | null) => money(v, currency);
  const adjustments: ComponentAdjustment[] = useMemo(() => (details ? rows.filter(r => r.kind !== "None").flatMap(r => {
    const c = details.components.find(x => componentKey(x) === r.key);
    return c ? [{ productId: c.productId, productName: c.name, kind: r.kind as AdjKind, value: Number(r.value), ...(c.parentProductId ? { parentProductId: c.parentProductId, parentName: c.parentName } : {}) }] : [];
  }) : []), [rows, details]);
  const bundleLevel = useMemo(() => levelOf(level), [level]);
  const adjErrors = useMemo(() => validateAdjustments(adjustments, bundleLevel), [adjustments, bundleLevel]);
  const breakdown = details ? bundleBreakdown(details.components, adjErrors.length ? [] : adjustments) : null;

  const guard = async (label: string, fn: () => Promise<void>) => {
    setLoading(label); setRequestError(null);
    try { await fn(); } catch (e) { setRequestError(e instanceof Error ? e.message : String(e)); } finally { setLoading(null); }
  };
  const resetResult = () => { setInterp(null); setDetails(null); setRows([]); setLevel(NO_LEVEL); setMatchNotes([]); setPreview(null); setCreateResult(null); setRequestError(null); setHits(null); };
  const rowsFor = (d: BundleDetails, adjs: ComponentAdjustment[]): EditRow[] => d.components.map(c => {
    const a = adjs.find(x => componentKey(x) === componentKey(c));
    return { key: componentKey(c), kind: a?.kind ?? "None", value: a ? String(a.value) : "" };
  });

  const loadBundle = async (id: string, adjs?: ComponentAdjustment[], x?: BundleInterpretation["extraction"], lvl?: BundleLevelAdjustment | null) => {
    const d = await api<BundleDetails>(`${BASE}/bundle?bundleId=${encodeURIComponent(id)}`);
    setDetails(d);
    setLevel(levelRowOf(lvl !== undefined ? lvl : x?.bundle ?? null));
    if (adjs) { setRows(rowsFor(d, adjs)); setMatchNotes([]); }
    else if (x) { const m = matchComponents(x, d.components); setRows(rowsFor(d, m.adjustments)); setMatchNotes(m.notes); }
    else setRows(rowsFor(d, []));
  };
  const analyze = () => guard("Analyzing bundle pricing requirement", async () => {
    setPreview(null); setCreateResult(null); setDetails(null); setHits(null); setMatchNotes([]);
    const r = await api<BundleInterpretation>(`${BASE}/interpret`, { body: { prompt } });
    setInterp(r);
    if (r.bundle) await loadBundle(r.bundle.id, r.adjustments, undefined, r.extraction.bundle ?? null);
  });
  const selectBundle = (b: BundleHit) => guard("Discovering bundle components", async () => { setPreview(null); setCreateResult(null); setHits(null); await loadBundle(b.id, undefined, interp?.extraction); });
  /** "Price These Components Separately" opens a Preview Record first; the Salesforce update runs only on Confirm. */
  // The user ticks which included components to price separately; nothing is selected until they choose.
  const [separate, setSeparate] = useState<{ candidates: BundleComponent[]; selected: string[]; components: BundleComponent[]; saving: boolean; error: string | null; done: boolean } | null>(null);
  const priceSeparately = () => {
    if (!details) return;
    setSeparate({ candidates: details.components.filter(c => c.includedInBundle), selected: [], components: [], saving: false, error: null, done: false });
  };
  const toggleSeparate = (key: string) => setSeparate(x => (x ? { ...x, error: null, selected: x.selected.includes(key) ? x.selected.filter(k => k !== key) : [...x.selected, key] } : x));
  const confirmPriceSeparately = async () => {
    if (!details || !separate) return;
    const included = separate.candidates.filter(c => separate.selected.includes(componentKey(c)));
    if (!included.length) { setSeparate(x => (x ? { ...x, error: "Tick at least one component to price separately." } : x)); return; }
    setSeparate(s => (s ? { ...s, saving: true, error: null } : s));
    try {
      const d = await api<BundleDetails>(`${BASE}/component-pricing`, { body: { bundleId: details.bundle.id, components: included.map(c => ({ productId: c.productId, parentProductId: c.parentProductId ?? null })), confirm: true } });
      setDetails(d);
      setSeparate(s => (s ? { ...s, saving: false, done: true, components: included } : s));
    } catch (e) { setSeparate(s => (s ? { ...s, saving: false, error: e instanceof Error ? e.message : String(e) } : s)); }
  };
  const findBundles = () => guard("Searching bundles", async () => { setHits((await api<{ bundles: BundleHit[] }>(`${BASE}/bundles?q=${encodeURIComponent(search)}`)).bundles); });
  const loadSaved = async (b: BundleRecord) => {
    setPrompt(b.prompt); setInterp(null); setPreview(null); setCreateResult(null); setHits(null);
    await loadBundle(b.bundleId, b.adjustments, undefined, b.bundleLevel ?? null);
  };
  const editSaved = (b: BundleRecord) => guard("Loading saved adjustments", () => loadSaved(b));
  const saved: BundleRecord | null = details ? ws?.bundles.find(b => b.bundleId.slice(0, 15) === details.bundle.id.slice(0, 15)) ?? null : null;
  const adjKey = (x: ComponentAdjustment[]) => JSON.stringify(x.map(z => [componentKey(z), z.kind, z.value]).sort((p, q) => String(p[0]).localeCompare(String(q[0]))));
  const sameAdj = (a: ComponentAdjustment[], b: ComponentAdjustment[]) => adjKey(a) === adjKey(b);
  const sameLvl = (a: BundleLevelAdjustment | null | undefined, b: BundleLevelAdjustment | null | undefined) => (a?.kind ?? null) === (b?.kind ?? null) && (a?.value ?? null) === (b?.value ?? null);
  const dirty = !saved || adjErrors.length > 0 || !sameAdj(saved.adjustments, adjustments) || !sameLvl(saved.bundleLevel, bundleLevel);

  const saveAndReview = () => guard("Saving and reviewing", async () => {
    if (!details) return;
    setCreateResult(null);
    if (dirty) setWs(await api<BundleWorkspace>(`${BASE}/save`, { body: { bundleId: details.bundle.id, prompt, adjustments, bundleLevel } }));
    setPreview(await api<BundlePreview>(`${BASE}/preview`, { body: { bundleId: details.bundle.id } }));
  });
  const reviewSaved = (b: BundleRecord) => guard("Reviewing", async () => {
    await loadSaved(b);
    setPreview(await api<BundlePreview>(`${BASE}/preview`, { body: { bundleId: b.bundleId } }));
  });
  const create = async () => {
    if (!preview) return;
    const b = ws?.bundles.find(x => x.bundleId === preview.bundle.id);
    setCreating(true); setRequestError(null);
    try {
      const r = await api<BundleCreateResult>(`${BASE}/create`, { body: { bundleId: preview.bundle.id, confirm: true, adjustments: b?.adjustments ?? [], bundleLevel: b?.bundleLevel ?? null } });
      setCreateResult(r); setWs(r.workspace);
    } catch (e) { setRequestError(e instanceof Error ? e.message : String(e)); } finally { setCreating(false); }
  };
  /** Remove opens a review of exactly what is deleted from Salesforce; the delete runs only on Confirm. */
  const [removal, setRemoval] = useState<{ preview: BundleRemovePreview; result: BundleRemoveResult | null; error: string | null } | null>(null);
  const [removing, setRemoving] = useState(false);
  const startRemove = (bundleId: string) => guard("Checking what Remove will delete in Salesforce", async () => {
    setRemoval({ preview: await api<BundleRemovePreview>(`${BASE}/remove-preview`, { body: { bundleId } }), result: null, error: null });
  });
  const removeSaved = (b: BundleRecord) => startRemove(b.bundleId);
  const confirmRemove = async () => {
    if (!removal) return;
    const pv = removal.preview;
    setRemoving(true);
    try {
      const r = await api<BundleRemoveResult>(`${BASE}/remove`, { body: { bundleId: pv.bundle.id, confirm: true, rowIds: pv.rows.map(x => x.id), volumeRowIds: pv.volumeRows.map(x => x.id) } });
      setRemoval({ preview: pv, result: r, error: null }); setWs(r.workspace);
      if (r.ok && details?.bundle.id.slice(0, 15) === pv.bundle.id.slice(0, 15)) resetResult();
    } catch (e) { setRemoval({ preview: pv, result: null, error: e instanceof Error ? e.message : String(e) }); } finally { setRemoving(false); }
  };
  const changeRow = (key: string, patch: Partial<EditRow>) => { setRows(r => r.map(x => (x.key === key ? { ...x, ...patch } : x))); setPreview(null); setCreateResult(null); };
  const changeLevel = (patch: Partial<LevelRow>) => { setLevel(l => ({ ...l, ...patch })); setPreview(null); setCreateResult(null); };

  const showResult = !!interp || !!details;
  const notFound = interp && !details && !interp.bundle;

  const c = recordFormColors(isDark);
  const activeStep = preview ? "create" : details ? "rows" : "describe";
  const progress = { filled: (details ? 1 : 0) + ((adjustments.length > 0 || !!bundleLevel) && adjErrors.length === 0 ? 1 : 0), total: 2 };
  const procBadge = ws ? (ws.procedure.activeVersion ? <ProcedureBadge tone="ok" label={`Active v${ws.procedure.activeVersion.number}`} /> : <ProcedureBadge tone="neutral" label="Not in Salesforce" />) : null;
  /** The requests this form sends — same bodies as saveAndReview() and create() above. */
  const requestJson = useMemo(() => ({
    save: { request: `POST ${BASE}/save`, body: details ? { bundleId: details.bundle.id, prompt, adjustments, bundleLevel } : null },
    review: { request: `POST ${BASE}/preview`, body: details ? { bundleId: details.bundle.id } : null },
    createInSalesforce: { request: `POST ${BASE}/create`, body: preview ? { bundleId: preview.bundle.id, confirm: true, adjustments: ws?.bundles.find(x => x.bundleId === preview.bundle.id)?.adjustments ?? [], bundleLevel: ws?.bundles.find(x => x.bundleId === preview.bundle.id)?.bundleLevel ?? null } : null },
  }), [details, prompt, adjustments, bundleLevel, preview, ws]);


  const backToStart = () => { setPreview(null); setCreateResult(null); setSeparate(null); setRemoval(null); setPrompt(""); resetResult(); };
  const stepLine = (x: { status: "done" | "warning" | "failed"; label: string; detail?: string | null }, i: number) => (
    <div key={i} style={{ fontSize: 12.5, color: x.status === "failed" ? t.error : x.status === "warning" ? t.warn : t.body }}>{GLYPH[x.status]} {x.label}{x.detail ? ` — ${x.detail}` : ""}</div>
  );
  const componentLabel = (x: BundleComponent) => (x.parentProductId ? `${x.name} (in ${x.parentName})` : x.name);

  /* ── Remove from Salesforce: Preview Record → Removed ── */
  if (removal) {
    const pv = removal.preview;
    const rr = removal.result;
    const total = pv.rows.length + pv.volumeRows.length;
    if (rr?.ok) {
      return (
        <RecordSuccessScreen isDark={isDark} objectLabel="Bundle Adjustment Removal" title="Bundle Adjustments Removed" recordId={pv.bundle.id} recordName={pv.bundle.name}
          message={rr.removed ? `${rr.removed} row(s) deleted from Salesforce. ${pv.bundle.name} has no bundle adjustments any more. Reprice the quote to see the lines without them.` : `${pv.bundle.name} had no bundle adjustments in Salesforce. It was taken off this list.`}
          onCreateAnother={backToStart} onReturn={() => setRemoval(null)} returnLabel="Back to Bundle Pricing">
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {rr.steps.map(stepLine)}
            <WarningsDisclosure isDark={isDark} warnings={rr.warnings} />
          </div>
        </RecordSuccessScreen>
      );
    }
    return (
      <RecordPreviewScreen isDark={isDark} objectLabel="Bundle Adjustment Removal" recordName={`Remove ${pv.bundle.name}'s bundle adjustments`} icon="x" color="#FF4066"
        fields={reviewFields([["Bundle", pv.bundle.name], ["Bundle Id", pv.bundle.id], ["Bundle Schedule", pv.scheduleName], ["Component Rows to Delete", String(pv.rows.length)], ...(pv.volumeRows.length ? [["Whole-Bundle Volume Rows to Delete", String(pv.volumeRows.length)] as [string, string]] : []), ["Action", total ? "Delete the rows from Salesforce and take the bundle off this list" : "Take the bundle off this list"]])}
        checksTitle="WHAT REMOVE DOES"
        checks={pv.summary.map(x => ({ ok: true, icon: "info", text: x }))}
        saving={removing}
        error={removal.error ?? (rr && !rr.ok ? <div style={{ display: "flex", flexDirection: "column", gap: 4 }}><span>{rr.error ?? "Not completed."}</span>{rr.steps.map(stepLine)}</div> : undefined)}
        onBack={() => setRemoval(null)} onCancel={() => setRemoval(null)} onCreate={confirmRemove}
        createLabel={rr ? "Try Again" : total ? "Remove from Salesforce" : "Remove from List"} savingLabel="Removing…" backLabel="Cancel"
        note={removing ? undefined : "Nothing has been removed yet."}>
        {pv.rows.length > 0 && <DataTable isDark={isDark} head={["Component", "Type", "Value", "Effective From", "Effective To"]} rows={pv.rows.map(r => [r.parentName ? `${r.productName} (in ${r.parentName})` : r.productName, r.adjustmentType ?? "—", r.value ?? "—", r.effectiveFrom ? r.effectiveFrom.slice(0, 10) : "—", r.effectiveTo ? r.effectiveTo.slice(0, 10) : "—"])} />}
        {pv.volumeRows.length > 0 && <DataTable isDark={isDark} head={["Whole-bundle discount (volume band made by this card)"]} rows={pv.volumeRows.map(r => [r.label])} />}
        {rr && <WarningsDisclosure isDark={isDark} warnings={rr.warnings} />}
      </RecordPreviewScreen>
    );
  }

  /* ── Price components separately: Preview Record → Updated ── */
  if (separate && details) {
    if (separate.done) {
      return (
        <RecordSuccessScreen isDark={isDark} objectLabel="Component Pricing" title="Components Priced Separately" recordId={details.bundle.id} recordName={details.bundle.name}
          message={`${separate.components.map(componentLabel).join(", ")} ${separate.components.length === 1 ? "is" : "are"} now priced separately inside ${details.bundle.name}.`}
          onReturn={() => setSeparate(null)} returnLabel="Back to Bundle Pricing" />
      );
    }
    return (
      <RecordPreviewScreen isDark={isDark} objectLabel="Component Pricing" recordName={`${details.bundle.name} — price components separately`} icon="cube" color="#F59E0B"
        fields={reviewFields([["Bundle", details.bundle.name], ["Bundle Id", details.bundle.id], ["Selected Components", separate.selected.length ? separate.candidates.filter(c => separate.selected.includes(componentKey(c))).map(componentLabel) : "None selected yet"], ["New Pricing", "Priced separately (charged on top of the bundle's own price)"]])}
        checks={[
          { ok: true, icon: "info", text: "Tick only the components that should have their own price inside the bundle. Components you don't tick stay included in the bundle price — nothing about them changes." },
          { ok: false, text: `Salesforce will charge each ticked component (its list price, or the adjusted price you set here) on top of ${details.bundle.name}'s own price.` },
        ]}
        saving={separate.saving} error={separate.error ?? undefined}
        onBack={() => setSeparate(null)} onCancel={() => setSeparate(null)} onCreate={confirmPriceSeparately}
        createLabel={`Update ${separate.selected.length || ""} in Salesforce`.replace("  ", " ")} savingLabel="Updating…" note={separate.selected.length ? "Nothing has been changed in Salesforce yet." : "Tick at least one component. Nothing has been changed in Salesforce yet."}>
        <DataTable isDark={isDark} head={["Price Separately", "Component", "Inside", "Qty", "List Price"]} rows={separate.candidates.map(x => {
          const key = componentKey(x);
          return [
            <input key="c" type="checkbox" aria-label={`Price ${x.name} separately`} checked={separate.selected.includes(key)} disabled={separate.saving} onChange={() => toggleSeparate(key)} />,
            x.name, x.parentName ?? details.bundle.name, x.quantity ?? 1, cur(x.listPrice),
          ];
        })} />
      </RecordPreviewScreen>
    );
  }

  /* ── Create in Salesforce: Preview Record → Record Created ── */
  if (preview) {
    if (createResult?.ok) {
      return (
        <RecordSuccessScreen isDark={isDark} objectLabel="Bundle Adjustment" title="Bundle Pricing Created" recordId={ws?.schedule?.id ?? preview.bundle.id} recordName={preview.bundle.name}
          message={`${createResult.created} component row(s) created in "${ws?.schedule?.name ?? "the bundle schedule"}"${createResult.replaced ? ` (${createResult.replaced} replaced)` : ""}${preview.bundleLevel.action === "set" ? " + whole-bundle volume band (quantity 1 and above)" : preview.bundleLevel.action === "remove" ? " · whole-bundle volume band removed" : ""}${createResult.procedureCreated ? ` · ${preview.procedure.state.label} version ${createResult.procedureVersion ?? preview.procedure.versionNumber} created and activated` : ""}. Lines already on a quote change when the quote is repriced.`}
          salesforceUrl={ws?.schedule?.url ?? null}
          onCreateAnother={backToStart} onReturn={onCancel ?? (() => { setPreview(null); setCreateResult(null); })} returnLabel={onCancel ? "Back to Pricing Rules" : "Back to Bundle Pricing"}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <RecordSection isDark={isDark} icon="list" label="What was done in Salesforce" columns={0}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {createResult.steps.map(stepLine)}
                <WarningsDisclosure isDark={isDark} warnings={createResult.warnings} />
              </div>
            </RecordSection>
          </div>
        </RecordSuccessScreen>
      );
    }
    const versionText = preview.procedure.willCreate ? `Version ${preview.procedure.versionNumber} (created and activated now)` : ws?.procedure.activeVersion ? `Version ${ws.procedure.activeVersion.number} (active, reused)` : `Version ${preview.procedure.versionNumber}`;
    const bl = preview.bundleLevel;
    return (
      <RecordPreviewScreen isDark={isDark} objectLabel="Bundle Adjustment" recordName={preview.bundle.name} icon="cube" color="#1E90FF"
        fields={reviewFields([
          ["Pricing Procedure", preview.procedure.state.label],
          ["Procedure Version", versionText],
          ["Bundle", preview.bundle.name],
          ["Component Rows to Create", String(preview.createRows.length)],
          ["Whole-Bundle Adjustment", bl.action === "remove" ? "Removed" : bl.adjustment ? `${describeAdjustment(bl.adjustment)} → ${cur(bl.newPrice)}` : undefined],
          ["Existing Rows Replaced", preview.replaceRows.length ? String(preview.replaceRows.length) : undefined],
          ["Bundle Schedule", preview.schedule ? preview.schedule.name ?? preview.schedule.id : undefined],
          ["Example", preview.example ? `Components at list price ${cur(preview.example.listTotal)} → inside the bundle ${cur(preview.example.total)}` : undefined],
        ])}
        checks={[
          ...preview.summary.map(x => ({ ok: true, icon: "info", text: x })),
          ...preview.scheduleChanges.map(x => ({ ok: false, text: x })),
          ...preview.errors.map(x => ({ ok: false, icon: "x", text: x })),
        ]}
        saving={creating}
        error={requestError ?? (createResult && !createResult.ok ? <div style={{ display: "flex", flexDirection: "column", gap: 4 }}><span>{createResult.error ?? "Not completed."}</span>{createResult.steps.map(stepLine)}</div> : undefined)}
        disabled={preview.errors.length > 0}
        onBack={() => { setPreview(null); setRequestError(null); setCreateResult(null); }} onCancel={onCancel} onCreate={create}
        createLabel={createResult && !createResult.ok ? "Try Again" : "Create in Salesforce"}
        note={creating ? "Creating in Salesforce — this can take a minute…" : "Nothing has been created in Salesforce yet."}>
        {preview.createRows.length > 0 && (
          <RecordSection isDark={isDark} icon="cube" label="Component Rows to Create" columns={0}>
            <DataTable isDark={isDark} head={["Component", "Inside", "Parent Selling Model", "Component Selling Model", "Adjustment Type", "Value", "Means"]} rows={preview.createRows.map(r => [r.component, r.parent, r.bundleSellingModel, r.componentSellingModel, r.adjustmentType, r.value, r.label])} />
          </RecordSection>
        )}
        {(bl.adjustment || bl.action === "remove") && (
          <RecordSection isDark={isDark} icon="package" label="Whole Bundle" columns={0}>
            <DataTable isDark={isDark} head={["Whole Bundle", "Selling Models", "List Price", "New Price", "How"]}
              rows={[[preview.bundle.name, bl.sellingModels.join(", ") || "—", cur(bl.listPrice), cur(bl.newPrice),
                bl.action === "remove" ? "Volume band on the bundle removed" : bl.action === "keep" ? "Already in Salesforce" : "Volume band \"quantity 1 and above\" on the bundle product — Salesforce applies it in its Volume Discount Entries step (also listed in the Reusable Volume card)"]]} />
          </RecordSection>
        )}
        {preview.replaceRows.length > 0 && (
          <RecordSection isDark={isDark} icon="refresh" label="Existing Rows Replaced" columns={0}>
            <DataTable isDark={isDark} head={["Replaced Row", "Type", "Value", "Action"]} rows={preview.replaceRows.map(r => [r.parentName && r.parentProductId?.slice(0, 15) !== preview.bundle.id.slice(0, 15) ? `${r.productName ?? r.productId} (in ${r.parentName})` : r.productName ?? r.productId, r.adjustmentType ?? "—", r.value ?? "—", r.action === "delete" ? "Removed (created by this card)" : "Ended"])} />
          </RecordSection>
        )}
        {preview.procedure.willCreate && (
          <Section title={`${preview.procedure.state.label} — version ${preview.procedure.versionNumber} steps`} icon="list" isDark={isDark} defaultOpen={false}>
            <DataTable isDark={isDark} head={["Seq", "Step", "Salesforce Element", "Why"]} rows={preview.procedure.steps.map(s => [s.sequence, s.label, s.element, s.why])} />
          </Section>
        )}
        <WarningsDisclosure isDark={isDark} warnings={preview.notes} />
        <JsonPreviewSection isDark={isDark} data={requestJson.createInSalesforce} description="The exact request Create in Salesforce sends." />
      </RecordPreviewScreen>
    );
  }

  return (
    <RecordFormShell
      header={
        <RecordFormHeader isDark={isDark} icon="cube" title="Create Bundle Based Pricing"
          subtitle="Every bundle reuses ONE Salesforce pricing procedure"
          onCancel={onCancel} cancelLabel="Pricing Rules" progress={showResult ? progress : null} steps={FORM_STEPS} activeStep={activeStep} badges={procBadge} />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onCancel}
          note={details ? "Save & Review keeps it in the app. Nothing is created in Salesforce yet." : undefined}>
          {details && !preview && <RecordPrimaryButton isDark={isDark} label="Save & Review" icon="arrow-right" busy={loading === "Saving and reviewing"} busyLabel="Saving…" disabled={(!adjustments.length && !bundleLevel) || adjErrors.length > 0 || !!loading} onClick={saveAndReview} />}
        </RecordFormFooter>
      }
    >
    <RecordFormBody>
      <div>
        <div className="text-[12px] leading-relaxed" style={{ color: c.dim }}>
          Describe one bundle and how its components are priced inside it, in plain English, or edit the component rows directly. An adjustment changes a component&apos;s price only when it&apos;s sold inside that bundle.
          Every bundle reuses ONE Salesforce pricing procedure — each bundle only gets its own adjustment rows.
        </div>
      </div>

      <RecordSection isDark={isDark} icon="layers" label="One pricing procedure for every bundle" columns={0} index={0}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12.5, color: c.text }}>
        {wsError ? <span style={{ color: t.warn }}>Couldn&apos;t read it from Salesforce: {wsError}</span>
          : !ws ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center", color: t.dim }}><Spinner isDark={isDark} size={12} /> Checking Salesforce…</span>
          : ws.procedure.activeVersion ? (
            <span>{ws.procedure.label} is in Salesforce (version {ws.procedure.activeVersion.number}, active) and is reused for each bundle.{" "}
              {ws.procedure.url && <a href={ws.procedure.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 600 }}>Open in Salesforce ↗</a>}</span>
          ) : <span>{ws.procedure.label} isn&apos;t in Salesforce yet. It&apos;s created the first time you choose Create in Salesforce for a bundle, then reused.</span>}
        {ws?.schedule?.missing && (
          <span style={{ width: "100%", fontSize: 12.5, color: t.error, fontWeight: 600 }}>
            <Ic n="alert" s={13} /> The bundle schedule this org&apos;s pricing uses ({ws.schedule.id}) was deleted in Salesforce, so no bundle pricing works for any product. Restore it from the Salesforce Recycle Bin (same Id), then reload this page.
          </span>
        )}
        {ws?.schedule && !ws.schedule.missing && (
          <span style={{ width: "100%", fontSize: 11.5, color: t.dim }}>
            Adjustment rows live in <a href={ws.schedule.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent }}>{ws.schedule.name ?? ws.schedule.id} ↗</a> ({ws.schedule.isActive ? "active" : "inactive"}),
            the schedule Salesforce&apos;s own quote pricing ({ws.defaultProcedure ?? "default procedure"}) reads — so component lines get the bundle price.
          </span>
        )}
      </div>
      </RecordSection>

      {/* Prompt card */}
      <RecordAiPrompt isDark={isDark} subject="bundle and how its components are priced" prompt={prompt} onPromptChange={setPrompt} onGenerate={analyze}
        generating={loading === "Analyzing bundle pricing requirement"} generateLabel="Create Pricing Procedure" placeholder={PROMPT_PLACEHOLDER} rows={5}
        status={<RecordGhostButton isDark={isDark} small label="Clear" disabled={(!prompt && !showResult) || !!loading || creating} onClick={() => { setPrompt(""); resetResult(); }} />}>
        <Section title="Prompt Guide" icon="info" isDark={isDark} defaultOpen={false}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {PIPELINE_STEPS.map((s, i) => <span key={i} style={{ fontSize: 11, padding: "3px 8px", borderRadius: 999, background: t.surfaceAlt, color: t.dim }}>{i + 1}. {s}</span>)}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <GuideTier label="Required" color={t.accent} isDark={isDark} points={REQUIRED_POINTS} />
            <GuideTier label="Recommended" color={t.accentBlue} isDark={isDark} points={RECOMMENDED_POINTS} />
            <GuideTier label="Optional" color={t.dim} isDark={isDark} points={OPTIONAL_POINTS} />
          </div>
        </Section>
        <div style={{ background: t.surfaceAlt, borderRadius: 10, padding: 12, fontSize: 12, color: t.body }}>
          <div>• You don&apos;t need to know any Salesforce Ids — just name the bundle and its components.</div>
          <div>• The bundle and its components must already exist in Salesforce — they are never invented.</div>
          <div>• Nothing is created in Salesforce until you review and click Create in Salesforce.</div>
        </div>
        <Section title="Example Prompts" icon="list" isDark={isDark} defaultOpen={false}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {EXAMPLE_PROMPTS.map((ex, i) => (
              <div key={i} style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: t.heading }}>{ex.label}</div>
                <div style={{ fontSize: 11.5, color: t.dim }}>{ex.prompt}</div>
                <div><GhostButton label="Use This Example" isDark={isDark} onClick={() => { setPrompt(ex.prompt); resetResult(); }} /></div>
              </div>
            ))}
          </div>
        </Section>
      </RecordAiPrompt>

      {/* Result area */}
      <RecordSection isDark={isDark} icon="sliders" label="Bundle & Component Adjustments" columns={0} index={1}>
      <div style={{ minHeight: 100, display: "flex", flexDirection: "column", gap: 14 }}>
        {loading && <div style={{ display: "flex", alignItems: "center", gap: 10 }}><Spinner isDark={isDark} /> <span style={{ fontSize: 13, color: t.body }}>{loading}…</span></div>}
        {requestError && <WarnPanel isDark={isDark} title="Something went wrong">{requestError}</WarnPanel>}
        {!showResult && !loading && !requestError && <EmptyState isDark={isDark} icon="sparkles" title="Validation results will appear here" hint="Describe a bundle's pricing above and click Create Pricing Procedure." />}

        {showResult && (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingBottom: 10, borderBottom: `1px solid ${t.border}` }}>
              {interp && <Check isDark={isDark} ok={interp.source === "ai" ? true : "warn"}>Prompt read by {interp.source === "ai" ? "AI" : "the app's word rules"}{interp.sourceNote ? ` — ${interp.sourceNote}` : ""}</Check>}
              {interp && <Check isDark={isDark} ok={!!interp.bundleName}>{interp.bundleName ? `Bundle identified: ${interp.bundleName}` : "No bundle named in the prompt"}</Check>}
              <Check isDark={isDark} ok={!!details}>{details ? `Bundle verified in Salesforce: ${details.bundle.name}${details.bundle.code ? ` (${details.bundle.code})` : ""}` : "Bundle not verified yet — choose it below"}</Check>
              {details && <Check isDark={isDark} ok={details.components.length > 0}>{details.components.length ? `${details.components.length} component(s) discovered` : "This bundle has no components in Salesforce"}</Check>}
              {details && <Check isDark={isDark} ok={adjErrors.length === 0}>{adjErrors.length ? `${adjErrors.length} adjustment problem(s) to fix` : `${adjustments.length} component adjustment(s)${bundleLevel ? " + whole-bundle adjustment" : ""} validated`}</Check>}
            </div>

            {notFound && (
              <WarnPanel isDark={isDark} title={interp!.candidates.length > 1 ? "Multiple Bundles Matched" : "Bundle Not Found"}>
                <div style={{ marginBottom: 8 }}>{interp!.candidates.length > 1 ? `"${interp!.bundleName}" matches several bundles. Choose one:` : interp!.bundleName ? `No bundle named "${interp!.bundleName}" was found. Search for it:` : "Search for the bundle:"}</div>
                {interp!.candidates.length > 1 && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>{interp!.candidates.map(c => <SuggestionButton key={c.id} label={c.code ? `${c.name} (${c.code})` : c.name} onClick={() => selectBundle(c)} />)}</div>}
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void findBundles(); }} placeholder="Bundle name or code" style={{ ...inputStyle(t), maxWidth: 280 }} />
                  <GhostButton label="Search" icon="list" isDark={isDark} disabled={!!loading} onClick={findBundles} />
                </div>
                {hits && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>{hits.length ? hits.map(h => <SuggestionButton key={h.id} label={h.code ? `${h.name} (${h.code})` : h.name} onClick={() => selectBundle(h)} />) : <span style={{ fontSize: 12, color: t.dim }}>No active bundles found.</span>}</div>}
              </WarnPanel>
            )}

            {details && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#22c55e" }}>
                  <Ic n="check-circle" s={16} /> <span style={{ fontSize: 13.5, fontWeight: 600 }}>Bundle Found — {details.bundle.name}</span>
                </div>
                {details.existingRows.length > 0 && (
                  <div style={{ fontSize: 12.5, color: t.warn }}><Ic n="alert" s={13} /> This bundle already has {details.existingRows.length} adjustment row(s) in the bundle schedule ({[...new Set(details.existingRows.map(r => (r.parentName && r.parentProductId?.slice(0, 15) !== details.bundle.id.slice(0, 15) ? `${r.productName ?? r.productId} in ${r.parentName}` : r.productName ?? r.productId)))].join(", ")}). Create in Salesforce replaces the rows of the components you set, so no component gets two adjustments.{" "}<button onClick={() => startRemove(details.bundle.id)} disabled={!!loading || creating || removing} style={{ background: "none", border: "none", padding: 0, color: t.error, fontWeight: 600, cursor: "pointer", fontSize: 12.5, textDecoration: "underline" }}>Remove all of them from Salesforce</button></div>
                )}
                <div style={{ fontSize: 12, color: t.dim }}>Set an adjustment on the whole bundle, on the components you want priced inside it, or both. Rows left at &quot;None&quot; keep their list price. A whole-bundle adjustment changes only the bundle line; a component adjustment changes only that component.</div>
                {details.components.some(c => c.includedInBundle) && (
                  <div style={{ fontSize: 12.5, color: t.warn }}>
                    <Ic n="alert" s={13} /> {details.components.filter(c => c.includedInBundle).map(c => c.name).join(", ")} {details.components.filter(c => c.includedInBundle).length === 1 ? "is" : "are"} &quot;included in the bundle price&quot; in Salesforce: those lines are priced at 0 and only {details.bundle.name}&apos;s own price is charged, so an adjustment on them has no effect.
                    {" "}Adjust components priced <b>Separately</b>, or price them separately here.
                    <div style={{ marginTop: 6 }}>
                      <GhostButton label="Price These Components Separately" icon="check-circle" isDark={isDark} disabled={!!loading} onClick={priceSeparately} />
                    </div>
                  </div>
                )}
                {details.components.length === 0 ? <EmptyState isDark={isDark} icon="cube" title="No components found" hint="This product has no components in Salesforce, so it can't be priced as a bundle." /> : (
                  <div style={{ overflowX: "auto", border: `1px solid ${t.border}`, borderRadius: 10 }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: t.surfaceAlt }}>
                          {["Product", "Priced", "Qty", "List Price", "Discount Type", "Value", "Price in Bundle"].map(h => <th key={h} style={{ textAlign: "left", padding: "8px 12px", fontSize: 10.5, textTransform: "uppercase", color: t.dim, whiteSpace: "nowrap" }}>{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        <AdjRow isDark={isDark} name={<>{details.bundle.name} <span style={{ color: t.dim, fontWeight: 400 }}>— whole bundle</span></>} priced={<Pill label="Bundle line" color={t.accent} isDark={isDark} />}
                          qty="1" list={cur(details.bundle.listPrice)} row={level} currency={currency} label={`${details.bundle.name} whole bundle`}
                          onChange={changeLevel} result={bundleLevel && details.bundle.listPrice !== null ? cur(componentPrice(details.bundle.listPrice, bundleLevel)) : cur(details.bundle.listPrice)} highlight={!!bundleLevel} />
                        {details.components.map(c => {
                          const r = rows.find(x => x.key === componentKey(c)) ?? { key: componentKey(c), kind: "None" as const, value: "" };
                          const b = breakdown?.rows.find(x => x.key === componentKey(c));
                          return (
                            <AdjRow key={componentKey(c)} isDark={isDark} name={<ComponentName c={c} isDark={isDark} />} priced={<PricedPill c={c} isDark={isDark} />}
                              qty={String(c.quantity ?? 1)} list={cur(c.listPrice)} row={r} currency={currency} label={c.name}
                              onChange={patch => changeRow(r.key, patch)} highlight={!!b?.adjustment}
                              result={b ? (b.included ? <span style={{ color: t.dim }}>{cur(0)} (included)</span> : cur(b.unitPrice)) : "—"} />
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {breakdown && details.components.length > 0 && !adjErrors.length && (
                  <div style={{ fontSize: 12.5, color: t.heading }}>Components at list price <b>{cur(breakdown.listTotal)}</b> → inside the bundle <b>{cur(breakdown.total)}</b> (one of each bundle, by component quantity)</div>
                )}
                {adjErrors.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>{adjErrors.map(x => <Check key={x} isDark={isDark} ok={false}>{x}</Check>)}</div>}
                <WarningsDisclosure isDark={isDark} warnings={[...(interp?.notes ?? []), ...matchNotes]} />

                {!preview && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontSize: 11, color: t.dim }}><b>Save &amp; Review</b> (bottom right) — saves the adjustments in the app. Nothing has been created in Salesforce yet.</span>
                  </div>
                )}

              </>
            )}
          </>
        )}
      </div>
      </RecordSection>

      {ws && ws.bundles.length > 0 && (
        <RecordSection label={`Bundles With Adjustments (${ws.bundles.length})`} icon="list" isDark={isDark} columns={0} index={2}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {ws.bundles.map(b => {
              const changed = b.created && (!sameAdj(b.created.adjustments, b.adjustments) || !sameLvl(b.created.bundleLevel, b.bundleLevel));
              return (
                <div key={b.bundleId} style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 10, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
                  <div style={{ flex: 1, minWidth: 240, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: t.heading }}>{b.bundleName}</span>
                      <Pill label={!b.created ? "Saved — not in Salesforce" : changed ? "Changed since created" : "Created in Salesforce"} color={!b.created ? t.dim : changed ? t.warn : "#22c55e"} isDark={isDark} />
                    </div>
                    <div style={{ fontSize: 12, color: t.body }}>{[...(b.bundleLevel ? [`Whole bundle: ${describeAdjustment(b.bundleLevel)}`] : []), ...b.adjustments.map(a => `${a.productName}${a.parentName ? ` (in ${a.parentName})` : ""}: ${describeAdjustment(a)}`)].join(" · ")}</div>
                    {b.created && <div style={{ fontSize: 11.5, color: t.dim }}>created {new Date(b.created.at).toLocaleString()}</div>}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <GhostButton label="Edit" icon="edit" isDark={isDark} disabled={!!loading || creating} onClick={() => editSaved(b)} />
                    <GhostButton label="Review & Create" icon="arrow-right" isDark={isDark} disabled={!!loading || creating} onClick={() => reviewSaved(b)} />
                    <GhostButton label="Remove" icon="x" isDark={isDark} danger disabled={!!loading || creating || removing} onClick={() => removeSaved(b)} />
                  </div>
                </div>
              );
            })}
            <div style={{ fontSize: 11.5, color: t.dim }}>Remove deletes the bundle&apos;s adjustment rows (and its whole-bundle adjustment) from Salesforce after you confirm, so no pricing procedure can apply them, and takes it off this list.</div>
          </div>
        </RecordSection>
      )}


      <JsonPreviewSection isDark={isDark} data={requestJson} description="The requests this form sends to the app: Save & Review stores the adjustments in the app only; Create in Salesforce writes them to the org's bundle schedule (and creates the shared procedure the first time)." />
    </RecordFormBody>
    </RecordFormShell>
  );
}
