"use client";

/**
 * Reusable Volume-Based (Range) Pricing — AI-guided create flow, laid out like VolumeBasedPricingCreate.tsx (prompt card
 * with Prompt Guide + example prompts, result area with a step checklist, the same editable band-rows table, a review box
 * and creation progress). The difference: every product reuses ONE Salesforce pricing procedure; each product only gets
 * its own band rows in the org's volume schedule. Nothing is written to Salesforce until the user clicks Create in Salesforce.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Ic, tokens, Section, Pill, GhostButton, EmptyState, Spinner, Field, inputStyle } from "../shared";
import { WarningsDisclosure } from "@/components/ui/Disclosure";
import { RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordAiPrompt, RecordPrimaryButton, RecordGhostButton, JsonPreviewSection, recordFormColors } from "@/components/forms/RecordForm";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";
import { ProcedureBadge } from "../attribute-combination/recordBits";
import { Table as DataTable } from "../attribute-combination/ui";
import { api, money } from "../attribute-combination/ui";
import type { VolumeCreateResult as TierCreateResult, VolumePreview as TierPreview, VolumeRemoveResult as TierRemoveResult, VolumeWorkspace as TierWorkspace } from "@/lib/pricing-rules/volume-shared/server/volumeShared";
import type { ProductDetails, ProductHit } from "@/lib/pricing-rules/tier-shared/server/interpret";
import type { VolumeInterpretation as TierInterpretation } from "@/lib/pricing-rules/volume-shared/server/interpret";
import type { VolumeProduct as TierProduct } from "@/lib/pricing-rules/volume-shared/server/store";
import type { RemovePreview } from "@/lib/pricing-rules/tier-shared/server/removeRows";
import { describeTier, promptBandChecks, tierNotes, validateTiers, type TierKind, type TierRow } from "@/lib/pricing-rules/tier-shared/tiers";
import { rangePrice } from "@/lib/pricing-rules/volume-shared/pricing";

const BASE = "/api/pricing-rules/volume-shared";
/** A band row being edited: numbers kept as typed text until saved. */
interface EditRow { from: string; to: string; kind: TierKind; value: string }

const PIPELINE_STEPS = ["Prompt", "Identify Product", "Verify Product exists in Salesforce", "Validate Bands", "Save & Review", "Create in Salesforce"];
const REQUIRED_POINTS = [
  "The name of ONE existing product — it must already exist in Salesforce.",
  "At least one quantity band (From Qty / To Qty / Discount Type / Value) — every unit gets the rate of the band the total quantity falls in.",
];
const RECOMMENDED_POINTS = [
  "State the bands explicitly (e.g. \"1 to 99: no discount, 100 to 499: 10% off, 500 and above: 20% off\").",
  "Say whether a value is a percentage off, a fixed amount off, or a final per-unit override price.",
];
const OPTIONAL_POINTS = ["Describe another product in a new prompt — it reuses the same pricing procedure."];
const EXAMPLE_PROMPTS: { label: string; prompt: string }[] = [
  { label: "Percentage volume discount", prompt: "Create volume based pricing for Gaming Laptop Xtreme: if the quantity is 1 to 10, give 10% discount; 11 to 20, give 20% discount; above 20, give 25% discount." },
  { label: "Two bands", prompt: "Volume based pricing for Wireless Mechanical Keyboard: 1 to 20 units 10% discount, above 20 give 15% discount." },
  { label: "Amount off and override price", prompt: "Volume based pricing for Gaming Laptop Xtreme: 1 to 5 ₹2,000 off each, 6 to 15 ₹5,000 off each, 16 and above priced at ₹70,000 each." },
];
const PROMPT_PLACEHOLDER = "Describe ONE product and its volume/quantity discount bands in plain English...";
const TIER_TYPES: { value: TierKind; label: string }[] = [
  { value: "Percentage", label: "Percentage (%)" },
  { value: "Amount", label: "Fixed Amount" },
  { value: "Override", label: "Price Override" },
];

const toEdit = (t: TierRow): EditRow => ({ from: String(t.from), to: t.to === null ? "" : String(t.to), kind: t.kind, value: String(t.value) });
const fromEdit = (r: EditRow): TierRow => ({ from: Number(r.from), to: r.to.trim() === "" ? null : Number(r.to), kind: r.kind, value: Number(r.value) });
const sorted = (x: TierRow[]) => [...x].sort((a, b) => a.from - b.from);
const sameTiers = (a: TierRow[], b: TierRow[]) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/* ── Small pieces, same look as the Volume-Based card ── */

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

function TierEditor({ isDark, rows, currency, onChange, onAdd, onRemove, models }: {
  isDark: boolean; rows: EditRow[]; currency: string | null; models: number;
  onChange: (i: number, patch: Partial<EditRow>) => void; onAdd: () => void; onRemove: (i: number) => void;
}) {
  const t = tokens(isDark);
  const suffix = (k: TierKind) => (k === "Percentage" ? "%" : k === "Amount" ? `${currency ?? ""} off` : `= ${currency ?? ""}`);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 12, color: t.dim }}>Range method — every unit gets the rate of the band the total quantity falls in.</div>
      {rows.length === 0 ? <EmptyState isDark={isDark} icon="layers" title="No bands defined yet" hint="Add a band or describe the quantity bands in the prompt." /> : (
        <div style={{ overflowX: "auto", border: `1px solid ${t.border}`, borderRadius: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: t.surfaceAlt }}>
                {["From Qty", "To Qty", "Discount Type", "Value", ""].map(h => <th key={h} style={{ textAlign: "left", padding: "8px 12px", fontSize: 10.5, textTransform: "uppercase", color: t.dim }}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} style={{ borderTop: `1px solid ${t.border}` }}>
                  <td style={{ padding: "6px 8px" }}><input type="number" min={1} aria-label="From quantity" value={r.from} onChange={e => onChange(i, { from: e.target.value })} style={{ ...inputStyle(t), width: 90 }} /></td>
                  <td style={{ padding: "6px 8px" }}><input type="number" min={1} aria-label="To quantity" value={r.to} placeholder="Unlimited" onChange={e => onChange(i, { to: e.target.value })} style={{ ...inputStyle(t), width: 100 }} /></td>
                  <td style={{ padding: "6px 8px" }}>
                    <select aria-label="Discount type" value={r.kind} onChange={e => onChange(i, { kind: e.target.value as TierKind })} style={{ ...inputStyle(t), width: 160 }}>
                      {TIER_TYPES.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}
                    </select>
                  </td>
                  <td style={{ padding: "6px 8px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input type="number" aria-label="Value" value={r.value} onChange={e => onChange(i, { value: e.target.value })} style={{ ...inputStyle(t), width: 110 }} />
                      <span style={{ fontSize: 12, color: t.dim, whiteSpace: "nowrap" }}>{suffix(r.kind)}</span>
                    </div>
                  </td>
                  <td style={{ padding: "6px 8px" }}><GhostButton label="Remove" icon="x" isDark={isDark} onClick={() => onRemove(i)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <GhostButton label="Add Band" icon="plus" isDark={isDark} onClick={onAdd} />
        <span style={{ fontSize: 11.5, color: t.dim }}>{rows.length} band(s) defined. Maps to {rows.length * Math.max(models, 1)} PriceAdjustmentTier record(s) in Salesforce ({Math.max(models, 1)} selling model{models === 1 ? "" : "s"}).</span>
      </div>
    </div>
  );
}

const GLYPH = { done: "✓", warning: "⚠", failed: "✕" } as const;

/* ── Main ── */

const FORM_STEPS = [{ id: "describe", label: "Describe" }, { id: "rows", label: "Product & Rows" }, { id: "create", label: "Review & Create" }];

export default function VolumeSharedWorkspace({ isDark, onCancel }: { isDark: boolean; onCancel?: () => void }) {
  const t = tokens(isDark);
  const [ws, setWs] = useState<TierWorkspace | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [interp, setInterp] = useState<TierInterpretation | null>(null);
  const [details, setDetails] = useState<ProductDetails | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [rows, setRows] = useState<EditRow[]>([]);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<ProductHit[] | null>(null);
  const [calcQty, setCalcQty] = useState("25");
  const [preview, setPreview] = useState<TierPreview | null>(null);
  const [creating, setCreating] = useState(false);
  const [createResult, setCreateResult] = useState<TierCreateResult | null>(null);
  const [removal, setRemoval] = useState<{ preview: RemovePreview; result: TierRemoveResult | null; error: string | null } | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<TierWorkspace>(BASE).then(w => { if (!cancelled) setWs(w); }).catch(e => { if (!cancelled) setWsError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  const currency = ws?.currency ?? null;
  const cur = (v: number | null) => money(v, currency);
  const tiers = useMemo(() => rows.map(fromEdit), [rows]);
  const tierErrors = useMemo(() => validateTiers(tiers), [tiers]);
  // Bands read from a prompt are checked against it before they can be saved: a misread is never saved silently. The user
  // either corrects the rows or confirms that the rows shown are what they want.
  const [readPrompt, setReadPrompt] = useState<string | null>(null);
  const bandProblems = useMemo(() => (readPrompt ? promptBandChecks(readPrompt, tiers) : []), [readPrompt, tiers]);
  // The confirmation belongs to the exact problems the user saw: any change to the bands clears it.
  const problemsKey = bandProblems.join("|");
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  const bandsConfirmed = confirmedFor === problemsKey;
  const bandsBlocked = bandProblems.length > 0 && !bandsConfirmed;
  const saved: TierProduct | null = details ? ws?.products.find(p => p.productId.slice(0, 15) === details.product.id.slice(0, 15)) ?? null : null;
  const dirty = !saved || tierErrors.length > 0 || !sameTiers(saved.tiers, tiers) || [...saved.sellingModels.map(m => m.id)].sort().join() !== [...models].sort().join();
  const calcModel = details?.sellingModels.find(m => models.includes(m.id) && (m.listPrice ?? 0) > 0) ?? null;
  const calc = calcModel && !tierErrors.length && Number(calcQty) > 0 ? rangePrice(calcModel.listPrice!, Number(calcQty), tiers) : null;

  const busy = (label: string | null) => setLoading(label);
  const guard = async (label: string, fn: () => Promise<void>) => {
    busy(label); setRequestError(null);
    try { await fn(); } catch (e) { setRequestError(e instanceof Error ? e.message : String(e)); } finally { busy(null); }
  };
  const resetResult = () => { setReadPrompt(null); setInterp(null); setDetails(null); setRows([]); setModels([]); setPreview(null); setCreateResult(null); setRequestError(null); setHits(null); };

  const loadProduct = async (id: string, keep?: string[]) => {
    const d = await api<ProductDetails>(`${BASE}/product?productId=${encodeURIComponent(id)}`);
    setDetails(d);
    const priced = d.sellingModels.filter(m => (m.listPrice ?? 0) > 0).map(m => m.id);
    setModels(keep?.length ? keep : priced.length ? priced : d.sellingModels.map(m => m.id));
  };
  const analyze = () => guard("Analyzing pricing requirement", async () => {
    setPreview(null); setCreateResult(null); setDetails(null); setHits(null);
    const r = await api<TierInterpretation>(`${BASE}/interpret`, { body: { prompt } });
    setInterp(r); setReadPrompt(prompt);
    setRows(r.tiers.length ? r.tiers.map(toEdit) : [{ from: "1", to: "", kind: "Percentage", value: "0" }]);
    if (r.product) await loadProduct(r.product.id);
  });
  const selectProduct = (p: ProductHit) => guard("Verifying product in Salesforce", async () => { setPreview(null); setCreateResult(null); setHits(null); await loadProduct(p.id); });
  const findProducts = () => guard("Searching products", async () => { setHits((await api<{ products: ProductHit[] }>(`${BASE}/products?q=${encodeURIComponent(search)}`)).products); });
  const loadSaved = async (p: TierProduct) => {
    setPrompt(p.prompt); setReadPrompt(null); setInterp(null); setPreview(null); setCreateResult(null); setHits(null);
    setRows(p.tiers.map(toEdit));
    await loadProduct(p.productId, p.sellingModels.map(m => m.id));
  };
  const editSaved = (p: TierProduct) => guard("Loading saved tiers", () => loadSaved(p));
  const saveAndReview = () => guard("Saving and reviewing", async () => {
    if (!details) return;
    setCreateResult(null);
    if (dirty) setWs(await api<TierWorkspace>(`${BASE}/save`, { body: { productId: details.product.id, prompt, sellingModelIds: models, tiers } }));
    setPreview(await api<TierPreview>(`${BASE}/preview`, { body: { productId: details.product.id } }));
  });
  const reviewSaved = (p: TierProduct) => guard("Reviewing", async () => {
    await loadSaved(p);
    setPreview(await api<TierPreview>(`${BASE}/preview`, { body: { productId: p.productId } }));
  });
  const create = async () => {
    if (!preview) return;
    const p = ws?.products.find(x => x.productId === preview.product.id);
    setCreating(true); setRequestError(null);
    try {
      const r = await api<TierCreateResult>(`${BASE}/create`, { body: { productId: preview.product.id, confirm: true, tiers: p?.tiers ?? [] } });
      setCreateResult(r); setWs(r.workspace);
    } catch (e) { setRequestError(e instanceof Error ? e.message : String(e)); } finally { setCreating(false); }
  };
  const startRemove = (productId: string) => guard("Checking what Remove will delete in Salesforce", async () => {
    setRemoval({ preview: await api<RemovePreview>(`${BASE}/remove-preview`, { body: { productId } }), result: null, error: null });
  });
  const confirmRemove = async () => {
    if (!removal) return;
    const pv = removal.preview;
    setRemoving(true);
    try {
      const r = await api<TierRemoveResult>(`${BASE}/remove`, { body: { productId: pv.product.id, confirm: true, tierIds: pv.rows.map(x => x.id) } });
      setRemoval({ preview: pv, result: r, error: null }); setWs(r.workspace);
      if (r.ok && details?.product.id.slice(0, 15) === pv.product.id.slice(0, 15)) { setPreview(null); setCreateResult(null); await loadProduct(pv.product.id, models).catch(() => resetResult()); }
    } catch (e) { setRemoval({ preview: pv, result: null, error: e instanceof Error ? e.message : String(e) }); } finally { setRemoving(false); }
  };

  const changeRow = (i: number, patch: Partial<EditRow>) => { setRows(r => r.map((x, j) => (j === i ? { ...x, ...patch } : x))); setPreview(null); setCreateResult(null); };
  const addRow = () => { setRows(prev => {
    const last = prev[prev.length - 1];
    const newFrom = last ? (last.to.trim() !== "" ? Number(last.to) + 1 : Number(last.from) + 10) : 1;
    const updated = prev.map((r, i) => (i === prev.length - 1 && r.to.trim() === "" ? { ...r, to: String(newFrom - 1) } : r));
    return [...updated, { from: String(newFrom), to: "", kind: "Percentage", value: "0" }];
  }); setPreview(null); };
  const removeRow = (i: number) => { setRows(r => r.filter((_, j) => j !== i)); setPreview(null); };
  const toggleModel = (id: string) => { setModels(m => (m.includes(id) ? m.filter(x => x !== id) : [...m, id])); setPreview(null); };

  const showResult = !!interp || !!details;
  const notFound = interp && !details && !interp.product;

  const c = recordFormColors(isDark);
  const activeStep = preview ? "create" : details ? "rows" : "describe";
  const progress = { filled: (details ? 1 : 0) + (models.length ? 1 : 0) + (rows.length > 0 && tierErrors.length === 0 ? 1 : 0), total: 3 };
  const procBadge = ws ? (ws.procedure.activeVersion ? <ProcedureBadge tone="ok" label={`Active v${ws.procedure.activeVersion.number}`} /> : <ProcedureBadge tone="neutral" label="Not in Salesforce" />) : null;
  /** The requests this form sends — same bodies as saveAndReview() and create() above. */
  const requestJson = useMemo(() => ({
    save: { request: `POST ${BASE}/save`, body: details ? { productId: details.product.id, prompt, sellingModelIds: models, tiers } : null },
    review: { request: `POST ${BASE}/preview`, body: details ? { productId: details.product.id } : null },
    createInSalesforce: { request: `POST ${BASE}/create`, body: preview ? { productId: preview.product.id, confirm: true, tiers: ws?.products.find(x => x.productId === preview.product.id)?.tiers ?? [] } : null },
  }), [details, prompt, models, tiers, preview, ws]);


  const backToStart = () => { setPreview(null); setCreateResult(null); setRemoval(null); setPrompt(""); resetResult(); };
  const stepLine = (x: { status: "done" | "warning" | "failed"; label: string; detail?: string | null }, i: number) => (
    <div key={i} style={{ fontSize: 12.5, color: x.status === "failed" ? t.error : x.status === "warning" ? t.warn : t.body }}>{GLYPH[x.status]} {x.label}{x.detail ? ` — ${x.detail}` : ""}</div>
  );

  /* ── Remove from Salesforce: Preview Record → Removed ── */
  if (removal) {
    const pv = removal.preview;
    const rr = removal.result;
    if (rr?.ok) {
      return (
        <RecordSuccessScreen isDark={isDark} objectLabel="Volume Removal" title="Volume Bands Removed" recordId={pv.product.id} recordName={pv.product.name}
          message={rr.removed ? `${rr.removed} row(s) deleted. ${pv.product.name} has no volume bands pricing any more. Reprice the quote (e.g. change the quantity and back) to see the line without it.` : `${pv.product.name} had no volume bands in Salesforce. It was taken off this list.`}
          onCreateAnother={backToStart} onReturn={onCancel ?? (() => setRemoval(null))} returnLabel={onCancel ? "Back to Pricing Rules" : "Back to Volume Pricing"}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {rr.steps.map(stepLine)}
            <WarningsDisclosure isDark={isDark} warnings={rr.warnings} />
          </div>
        </RecordSuccessScreen>
      );
    }
    return (
      <RecordPreviewScreen isDark={isDark} objectLabel="Volume Removal" recordName={`Remove ${pv.product.name}'s volume bands`} icon="x" color="#FF4066"
        fields={reviewFields([["Product", pv.product.name], ["Product Id", pv.product.id], ["Volume Schedule", pv.scheduleName], ["Rows to Delete", String(pv.rows.length)], ["Action", pv.rows.length ? "Delete the rows from Salesforce and take the product off this list" : "Take the product off this list"]])}
        checksTitle="WHAT REMOVE DOES"
        checks={pv.summary.map(x => ({ ok: true, icon: "info", text: x }))}
        saving={removing}
        error={removal.error ?? (rr && !rr.ok ? <div style={{ display: "flex", flexDirection: "column", gap: 4 }}><span>{rr.error ?? "Not completed."}</span>{rr.steps.map(stepLine)}</div> : undefined)}
        onBack={() => setRemoval(null)} onCancel={() => setRemoval(null)} onCreate={confirmRemove}
        createLabel={rr ? "Try Again" : pv.rows.length ? "Remove from Salesforce" : "Remove from List"} savingLabel="Removing…" backLabel="Cancel"
        note={removing ? undefined : "Nothing has been removed yet."}>
        {pv.rows.length > 0 && <DataTable isDark={isDark} head={["Selling Model", "From", "To", "Type", "Value", "Effective From"]} rows={pv.rows.map(r => [r.sellingModelName ?? "—", r.from ?? "—", r.to === null || r.to >= 999999999 ? "Unlimited" : r.to, r.tierType ?? "—", r.value ?? "—", r.effectiveFrom ? r.effectiveFrom.slice(0, 10) : "—"])} />}
        {rr && <WarningsDisclosure isDark={isDark} warnings={rr.warnings} />}
      </RecordPreviewScreen>
    );
  }

  /* ── Create in Salesforce: Preview Record → Record Created ── */
  if (preview) {
    if (createResult?.ok) {
      return (
        <RecordSuccessScreen isDark={isDark} objectLabel="Volume Adjustment" title="Volume Pricing Created" recordId={ws?.schedule?.id ?? preview.product.id} recordName={preview.product.name}
          message={`${createResult.created} band row(s) created in Salesforce${createResult.replaced ? ` (${createResult.replaced} replaced)` : ""}${createResult.procedureCreated ? ` · ${preview.procedure.state.label} version ${createResult.procedureVersion ?? preview.procedure.versionNumber} created and activated` : ""}. Add ${preview.product.name} to a quote — Salesforce prices the line with these rows. Lines already on a quote change when the quote is repriced.`}
          salesforceUrl={ws?.schedule?.url ?? null}
          onCreateAnother={backToStart} onReturn={onCancel ?? (() => { setPreview(null); setCreateResult(null); })} returnLabel={onCancel ? "Back to Pricing Rules" : "Back to Volume Pricing"}>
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
    return (
      <RecordPreviewScreen isDark={isDark} objectLabel="Volume Adjustment" recordName={preview.product.name} icon="layers" color="#1E90FF"
        fields={reviewFields([
          ["Pricing Procedure", preview.procedure.state.label],
          ["Procedure Version", versionText],
          ["Product", preview.product.name],
          ["Selling Models", [...new Set(preview.createRows.map(r => r.sellingModel))]],
          ["Band Rows to Create", String(preview.createRows.length)],
          ["Existing Rows Replaced", preview.replaceRows.length ? String(preview.replaceRows.length) : undefined],
          ["Volume Schedule", preview.schedule ? preview.schedule.name ?? preview.schedule.id : undefined],
          ["Pricing Method", "Range (every unit gets the rate of the band the quantity falls in)"],
          ["Example", preview.example ? `Quantity ${preview.example.quantity} (${preview.example.sellingModel}) → ${preview.example.result.bands.map(b => `${b.units} × ${cur(b.unitPrice)}`).join(" + ")} = ${cur(preview.example.result.total)}` : undefined],
        ]).map(f => (f.label === "Example" ? { ...f, span: 2 as const } : f))}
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
        <RecordSection isDark={isDark} icon="layers" label="Band Rows to Create" columns={0}>
          <DataTable isDark={isDark} head={["Selling Model", "From", "To", "Tier Type", "Value", "Means"]} rows={preview.createRows.map(r => [r.sellingModel, r.from, r.to ?? "Unlimited", r.tierType, r.value, r.label])} />
        </RecordSection>
        {preview.replaceRows.length > 0 && (
          <RecordSection isDark={isDark} icon="refresh" label="Existing Rows Replaced" columns={0}>
            <DataTable isDark={isDark} head={["Replaced Row", "From", "To", "Type", "Value", "Action"]} rows={preview.replaceRows.map(r => [r.sellingModelName ?? "—", r.from ?? "—", r.to ?? "—", r.tierType ?? "—", r.value ?? "—", r.action === "delete" ? "Removed (created by this card)" : "Ended today"])} />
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
        <RecordFormHeader isDark={isDark} icon="layers" title="Create Volume Based (Range) Pricing"
          subtitle="Every product reuses ONE Salesforce pricing procedure"
          onCancel={onCancel} cancelLabel="Pricing Rules" progress={showResult ? progress : null} steps={FORM_STEPS} activeStep={activeStep} badges={procBadge} />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onCancel}
          note={details ? "Save & Review keeps it in the app. Nothing is created in Salesforce yet." : undefined}>
          {details && !preview && <RecordPrimaryButton isDark={isDark} label="Save & Review" icon="arrow-right" busy={loading === "Saving and reviewing"} busyLabel="Saving…" disabled={!models.length || !rows.length || tierErrors.length > 0 || bandsBlocked || !!loading} onClick={saveAndReview} />}
        </RecordFormFooter>
      }
    >
    <RecordFormBody>
      {/* Title */}
      <div className="text-[12px] leading-relaxed" style={{ color: c.dim }}>
          Describe one product and its volume bands in plain English, or edit the band rows directly. Every unit on the line gets the rate of the band the total quantity falls in (Range method).
          Every product reuses ONE Salesforce pricing procedure — each product only gets its own band rows.
      </div>

      {/* Reusable procedure status */}
      <RecordSection isDark={isDark} icon="layers" label="One pricing procedure for every product" columns={0} index={0}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12.5, color: c.text }}>
        {wsError ? <span style={{ color: t.warn }}>Couldn&apos;t read it from Salesforce: {wsError}</span>
          : !ws ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center", color: t.dim }}><Spinner isDark={isDark} size={12} /> Checking Salesforce…</span>
          : ws.procedure.activeVersion ? (
            <span>{ws.procedure.label} is in Salesforce (version {ws.procedure.activeVersion.number}, active) and is reused for each product.{" "}
              {ws.procedure.url && <a href={ws.procedure.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 600 }}>Open in Salesforce ↗</a>}</span>
          ) : <span>{ws.procedure.label} isn&apos;t in Salesforce yet. It&apos;s created the first time you choose Create in Salesforce for a product, then reused.</span>}
        {ws?.schedule?.missing && (
          <span style={{ width: "100%", fontSize: 12.5, color: t.error, fontWeight: 600 }}>
            <Ic n="alert" s={13} /> The volume schedule this org&apos;s pricing uses ({ws.schedule.id}) was deleted in Salesforce, so no volume pricing works for any product. Restore it from the Salesforce Recycle Bin (same Id), then reload this page.
          </span>
        )}
        {ws?.schedule && !ws.schedule.missing && (
          <span style={{ width: "100%", fontSize: 11.5, color: t.dim }}>
            Band rows live in <a href={ws.schedule.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent }}>{ws.schedule.name ?? ws.schedule.id} ↗</a> ({ws.schedule.adjustmentMethod ?? "—"}, {ws.schedule.isActive ? "active" : "inactive"}),
            the schedule Salesforce&apos;s own quote pricing ({ws.defaultProcedure ?? "default procedure"}) reads — so quote lines get the band price.
          </span>
        )}
      </div>
      </RecordSection>

      {/* Prompt card */}
      <RecordAiPrompt isDark={isDark} subject="product and its quantity bands" prompt={prompt} onPromptChange={setPrompt} onGenerate={analyze}
        generating={loading === "Analyzing pricing requirement"} generateLabel="Create Pricing Procedure" placeholder={PROMPT_PLACEHOLDER} rows={5}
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
          <div>• You don&apos;t need to know any Salesforce Ids — just name the product and the quantity bands.</div>
          <div>• The product must already exist in Salesforce — it is never invented.</div>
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
      <RecordSection isDark={isDark} icon="sliders" label="Product & Band Rows" columns={0} index={1}>
      <div style={{ minHeight: 100, display: "flex", flexDirection: "column", gap: 14 }}>
        {loading && <div style={{ display: "flex", alignItems: "center", gap: 10 }}><Spinner isDark={isDark} /> <span style={{ fontSize: 13, color: t.body }}>{loading}…</span></div>}
        {requestError && <WarnPanel isDark={isDark} title="Something went wrong">{requestError}</WarnPanel>}
        {!showResult && !loading && !requestError && <EmptyState isDark={isDark} icon="sparkles" title="Validation results will appear here" hint="Describe a product's volume pricing above and click Create Pricing Procedure." />}

        {showResult && (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingBottom: 10, borderBottom: `1px solid ${t.border}` }}>
              {interp && <Check isDark={isDark} ok={interp.source === "ai" ? true : "warn"}>Prompt read by {interp.source === "ai" ? "AI" : "the app's word rules"}{interp.sourceNote ? ` — ${interp.sourceNote}` : ""}</Check>}
              {interp && <Check isDark={isDark} ok={!!interp.productName}>{interp.productName ? `Product identified: ${interp.productName}` : "No product named in the prompt"}</Check>}
              <Check isDark={isDark} ok={!!details}>{details ? `Product verified in Salesforce: ${details.product.name}${details.product.code ? ` (${details.product.code})` : ""}` : "Product not verified yet — choose it below"}</Check>
              {rows.length > 0 && <Check isDark={isDark} ok={tierErrors.length === 0}>{tierErrors.length ? `${tierErrors.length} band problem(s) to fix` : `${rows.length} band(s) validated`}</Check>}
              {readPrompt && rows.length > 0 && <Check isDark={isDark} ok={bandProblems.length === 0 ? true : bandsConfirmed ? "warn" : false}>{bandProblems.length === 0 ? "Bands match the prompt" : bandsConfirmed ? "Bands differ from the prompt — confirmed by you" : "Bands differ from the prompt — check them before saving"}</Check>}
            </div>

            {notFound && (
              <WarnPanel isDark={isDark} title={interp!.candidates.length > 1 ? "Multiple Products Matched" : "Product Not Found"}>
                <div style={{ marginBottom: 8 }}>{interp!.candidates.length > 1 ? `"${interp!.productName}" matches several products. Choose one:` : interp!.productName ? `No product named "${interp!.productName}" was found. Search for it:` : "Search for the product:"}</div>
                {interp!.candidates.length > 1 && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>{interp!.candidates.map(c => <SuggestionButton key={c.id} label={c.code ? `${c.name} (${c.code})` : c.name} onClick={() => selectProduct(c)} />)}</div>}
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void findProducts(); }} placeholder="Product name or code" style={{ ...inputStyle(t), maxWidth: 280 }} />
                  <GhostButton label="Search" icon="list" isDark={isDark} disabled={!!loading} onClick={findProducts} />
                </div>
                {hits && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>{hits.length ? hits.map(h => <SuggestionButton key={h.id} label={h.code ? `${h.name} (${h.code})` : h.name} onClick={() => selectProduct(h)} />) : <span style={{ fontSize: 12, color: t.dim }}>No active products found.</span>}</div>}
              </WarnPanel>
            )}

            {details && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#22c55e" }}>
                  <Ic n="check-circle" s={16} /> <span style={{ fontSize: 13.5, fontWeight: 600 }}>Product Found — {details.product.name}</span>
                </div>

                <Field label="Selling Models" isDark={isDark} required hint="Band rows are created for each ticked selling model. Models without a list price are left unticked.">
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {details.sellingModels.length === 0 && <span style={{ fontSize: 12.5, color: t.error }}>This product has no selling model in Salesforce. Add one to the product first.</span>}
                    {details.sellingModels.map(m => (
                      <span key={m.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, color: t.body, textTransform: "none", letterSpacing: 0 }}>
                        <input type="checkbox" checked={models.includes(m.id)} onChange={() => toggleModel(m.id)} aria-label={m.name} />
                        {m.name} — List Price {m.listPrice === null ? "not set" : money(m.listPrice, m.currency ?? currency)}
                      </span>
                    ))}
                  </div>
                </Field>

                {details.existingTiers.length > 0 && (
                  <div style={{ fontSize: 12.5, color: t.warn }}>
                    <Ic n="alert" s={13} /> This product already has {details.existingTiers.length} band row(s) in the volume schedule. Create in Salesforce replaces them for the ticked selling models.
                    {" "}<button onClick={() => startRemove(details.product.id)} disabled={!!loading || creating || removing} style={{ background: "none", border: "none", padding: 0, color: t.error, fontWeight: 600, cursor: "pointer", fontSize: 12.5, textDecoration: "underline" }}>Remove them from Salesforce</button>
                  </div>
                )}

                <TierEditor isDark={isDark} rows={rows} currency={currency} models={models.length} onChange={changeRow} onAdd={addRow} onRemove={removeRow} />
                {tierErrors.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>{tierErrors.map(x => <Check key={x} isDark={isDark} ok={false}>{x}</Check>)}</div>}
                {bandProblems.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, border: `1px solid ${t.warn}`, borderRadius: 8, padding: 10 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: t.heading }}>These bands don&apos;t match your prompt. Correct the rows above, or confirm they are what you want.</div>
                    {bandProblems.map(x => <Check key={x} isDark={isDark} ok={false}>{x}</Check>)}
                    <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, color: t.body, cursor: "pointer" }}>
                      <input type="checkbox" checked={bandsConfirmed} onChange={e => setConfirmedFor(e.target.checked ? problemsKey : null)} />
                      The bands shown above are what I want to save.
                    </label>
                  </div>
                )}
                <WarningsDisclosure isDark={isDark} warnings={[...(interp?.notes ?? []), ...(tierErrors.length ? [] : tierNotes(tiers))]} />

                {calcModel && (
                  <div style={{ background: t.surfaceAlt, borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, color: t.body }}>
                      <b style={{ color: t.heading }}>Try it:</b> quantity
                      <input type="number" min={1} aria-label="Sample quantity" value={calcQty} onChange={e => setCalcQty(e.target.value)} style={{ ...inputStyle(t), width: 90 }} />
                      at {money(calcModel.listPrice, calcModel.currency ?? currency)} ({calcModel.name})
                    </div>
                    {calc && (
                      <>
                        <DataTable isDark={isDark} head={["Units", "Band", "Price per unit", "Subtotal"]} rows={calc.bands.map(b => [`${b.from}–${b.to} (${b.units})`, b.tier ? describeTier(b.tier) : "No band: list price", cur(b.unitPrice), cur(b.subtotal)])} />
                        <div style={{ fontSize: 12.5, color: t.heading }}>Line total <b>{cur(calc.total)}</b> · average per unit <b>{cur(calc.averageUnitPrice)}</b></div>
                      </>
                    )}
                  </div>
                )}

                {!preview && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontSize: 11, color: t.dim }}><b>Save &amp; Review</b> (bottom right) — saves the bands in the app. Nothing has been created in Salesforce yet.</span>
                  </div>
                )}

              </>
            )}
          </>
        )}
      </div>
      </RecordSection>

      {/* Saved products */}
      {ws && ws.products.length > 0 && (
        <RecordSection label={`Products With Volume Bands (${ws.products.length})`} icon="list" isDark={isDark} columns={0} index={2}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {ws.products.map(p => {
              const changed = p.created && !sameTiers(p.created.tiers, p.tiers);
              return (
                <div key={p.productId} style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 10, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
                  <div style={{ flex: 1, minWidth: 240, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: t.heading }}>{p.productName}</span>
                      <Pill label={!p.created ? "Saved — not in Salesforce" : changed ? "Changed since created" : "Created in Salesforce"} color={!p.created ? t.dim : changed ? t.warn : "#22c55e"} isDark={isDark} />
                    </div>
                    <div style={{ fontSize: 12, color: t.body }}>{sorted(p.tiers).map(x => describeTier(x)).join(" · ")}</div>
                    <div style={{ fontSize: 11.5, color: t.dim }}>{p.sellingModels.map(m => m.name).join(", ")}{p.created ? ` · created ${new Date(p.created.at).toLocaleString()}` : ""}</div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <GhostButton label="Edit" icon="edit" isDark={isDark} disabled={!!loading || creating} onClick={() => editSaved(p)} />
                    <GhostButton label="Review & Create" icon="arrow-right" isDark={isDark} disabled={!!loading || creating} onClick={() => reviewSaved(p)} />
                    <GhostButton label="Remove" icon="x" isDark={isDark} danger disabled={!!loading || creating} onClick={() => startRemove(p.productId)} />
                  </div>
                </div>
              );
            })}
            <div style={{ fontSize: 11.5, color: t.dim }}>Remove deletes the product&apos;s volume bands from Salesforce (after you confirm), so no pricing procedure can apply them, and takes it off this list.</div>
          </div>
        </RecordSection>
      )}


      <JsonPreviewSection isDark={isDark} data={requestJson} description="The requests this form sends to the app: Save & Review stores the rows in the app only; Create in Salesforce writes them to the org's schedule (and creates the shared procedure the first time)." />
    </RecordFormBody>
    </RecordFormShell>
  );
}
