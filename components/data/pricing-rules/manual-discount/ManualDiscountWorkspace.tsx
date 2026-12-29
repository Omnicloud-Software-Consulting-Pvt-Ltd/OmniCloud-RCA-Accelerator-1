"use client";

import { useEffect, useMemo, useState } from "react";
import { tokens, Ic, Spinner } from "../shared";
import { Table, Note, api, selectStyle } from "../attribute-combination/ui";
import {
  RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordField, RecordAiPrompt,
  RecordPrimaryButton, RecordOutlineButton, RecordGhostButton, JsonPreviewSection, recordFormColors, recordInputStyle,
} from "@/components/forms/RecordForm";
import type { ManualPreview, ManualProcedureState, ManualWorkspace } from "@/lib/pricing-rules/manual-discount/server/manualProcedure";
import type { Interpretation, ProductMatch } from "@/lib/pricing-rules/manual-discount/server/interpret";
import { DEFAULT_SETTINGS, MAX_PRODUCTS, apiNameFor, describeSettings, sameSettings, validateSettings, type ManualDiscountSettings, type ManualProduct } from "@/lib/pricing-rules/manual-discount/settings";
import { BusyLine, CheckRow, ProcedureBadge, chipStyle } from "../attribute-combination/recordBits";
import { RecordPreviewScreen, RecordSuccessScreen, reviewFields } from "@/components/forms/RecordReview";

const BASE = "/api/pricing-rules/manual-discount";

const EXAMPLES = [
  "Create a manual discount procedure for all products that applies both the percentage and the amount discount the sales rep types on the line.",
  "Percentage discount only, for Gaming Laptop Xtreme and Wireless Mechanical Keyboard. Call it Partner Manual Discount.",
  "Flat amount discounts only on every product, and also apply them to renewal and amendment lines.",
];
const STEPS = [{ id: "describe", label: "Describe" }, { id: "settings", label: "Settings" }, { id: "review", label: "Review & Create" }];

/**
 * Reusable Manual Discount Pricing Procedure, the same way as the other pricing cards: type a prompt → the app reads it into
 * settings (AI, or word rules without an AI key) → edit and save them → review the steps → the app creates & activates the
 * procedure in Salesforce when the user clicks Create.
 * Laid out with the shared Record Form kit (header · AI prompt · sections · JSON preview · footer).
 */
export default function ManualDiscountWorkspace({ isDark, onCancel }: { isDark: boolean; onCancel?: () => void }) {
  const t = tokens(isDark);
  const [ws, setWs] = useState<ManualWorkspace | null>(null);
  const [prompt, setPrompt] = useState("");
  const [interp, setInterp] = useState<Interpretation | null>(null);
  const [draft, setDraft] = useState<ManualDiscountSettings | null>(null);
  const [preview, setPreview] = useState<ManualPreview | null>(null);
  const [screen, setScreen] = useState<"form" | "preview" | "success">("form");
  const [created, setCreated] = useState<{ state: ManualProcedureState; versionNumber: number; active: boolean; created: boolean; warnings: string[]; preview: ManualPreview | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; warnings: string[]; link?: boolean } | null>(null);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<(ManualProduct & { code: string | null })[] | null>(null);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };

  useEffect(() => {
    let cancelled = false;
    api<ManualWorkspace>(BASE)
      .then(w => { if (cancelled) return; setWs(w); setPrompt(w.prompt); if (w.settings) setDraft(w.settings); })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  const saved = ws?.settings ?? null;
  const unsaved = !!draft && (!saved || !sameSettings(draft, saved));
  const draftErrors = draft ? validateSettings(draft) : [];
  const state: ManualProcedureState | null = preview?.state ?? ws?.state ?? null;

  const edit = (patch: Partial<ManualDiscountSettings>) => { setDraft(d => ({ ...(d ?? DEFAULT_SETTINGS), ...patch })); setPreview(null); };
  const addProduct = (p: ManualProduct) => { if (draft && !draft.products.some(x => x.id === p.id) && draft.products.length < MAX_PRODUCTS) edit({ products: [...draft.products, { id: p.id, name: p.name }] }); };
  const removeProduct = (id: string) => draft && edit({ products: draft.products.filter(p => p.id !== id) });

  const understand = () => run("Reading the prompt", async () => {
    setMessage(null);
    const r = await api<Interpretation>(`${BASE}/interpret`, { body: { prompt } });
    setInterp(r); setDraft(r.settings); setPreview(null);
  });
  const save = () => run("Saving", async () => {
    if (!draft) return;
    const w = await api<ManualWorkspace>(`${BASE}/settings`, { body: { prompt, settings: draft } });
    setWs(w); setDraft(w.settings); setPreview(null);
    setMessage({ text: "Settings saved in the app. Nothing has changed in Salesforce. Preview the pricing procedure next.", warnings: [] });
  });
  const review = () => run("Reading the org's pricing setup", async () => {
    setMessage(null);
    setPreview(await api<ManualPreview>(`${BASE}/preview`, { body: {} }));
    setScreen("preview"); // the shared Preview Record screen — nothing is written until Create
  });
  const deploy = () => run("Creating and activating in Salesforce (this can take a minute)", async () => {
    const r = await api<{ state: ManualProcedureState; versionNumber: number; active: boolean; created: boolean; warnings: string[] }>(`${BASE}/deploy`, { body: { confirm: true, settings: saved } });
    setCreated({ ...r, preview });
    setPreview(null);
    setWs(await api<ManualWorkspace>(BASE));
    setScreen("success");
  });
  const findProducts = () => run("Searching products", async () => { setHits((await api<{ products: (ManualProduct & { code: string | null })[] }>(`${BASE}/products?q=${encodeURIComponent(search)}`)).products); });


  const c = recordFormColors(isDark);
  const input = { ...recordInputStyle(isDark), boxSizing: "border-box" as const };
  const chip = chipStyle(isDark);
  const unmatched: ProductMatch[] = interp?.matches.filter(m => !m.matched && m.candidates.length && draft && !m.candidates.some(c => draft.products.some(p => p.id === c.id))) ?? [];

  const activeStep = !draft ? "describe" : unsaved || !saved ? "settings" : "review";
  const progress = { filled: (draft?.procedureName.trim() ? 1 : 0) + (draft && (draft.percent || draft.amount) ? 1 : 0), total: 2 };
  const badge = state ? (state.activeVersion ? <ProcedureBadge tone="ok" label={`Active v${state.activeVersion.number}`} /> : state.expressionSetId ? <ProcedureBadge tone="warn" label="No active version" /> : <ProcedureBadge tone="neutral" label="Not in Salesforce" />) : null;
  /** The requests this form sends — same bodies as save() and deploy() above. */
  const requestJson = useMemo(() => ({
    saveSettings: { request: `POST ${BASE}/settings`, body: { prompt, settings: draft } },
    createInSalesforce: { request: `POST ${BASE}/deploy`, body: { confirm: true, settings: saved } },
  }), [prompt, draft, saved]);

  /* ── Preview Record: "this is the preview of your pricing procedure — create it in Salesforce?" ── */
  if (screen === "preview" && preview) {
    const ps = preview.settings;
    const discounts = [ps.percent && "Discount (%)", ps.amount && "Discount Amount"].filter(Boolean).join(" + ") || "None";
    const creating = !!busy && busy.startsWith("Creating");
    return (
      <RecordPreviewScreen
        isDark={isDark} objectLabel="Pricing Procedure" recordName={preview.label} icon="layers" color="#1E90FF"
        fields={reviewFields([
          ["Procedure Name", preview.label],
          ["API Name", preview.apiName],
          ["Type", "Reusable Manual Discount"],
          ["Version to create", `Version ${preview.versionNumber}${preview.state.activeVersion ? ` (replaces active v${preview.state.activeVersion.number})` : ""}`],
          ["Discounts the rep can type", discounts],
          ["Products", ps.products.length ? ps.products.map(p => p.name) : "Every product"],
          ["Renewal & amendment lines", ps.includeLastTransaction ? "Also discounted" : "Keep their earlier price"],
          ["Element settings from", preview.reference.label ?? preview.reference.apiName],
          ["Activate", "Yes — activated right after it is created"],
        ])}
        checksTitle="THIS IS THE PREVIEW OF YOUR PRICING PROCEDURE"
        checks={[
          { ok: true, icon: "info", text: "Do you want to create it in Salesforce? Nothing has been created yet — click Create Record to create and activate it." },
          { ok: true, text: preview.summary },
          ...preview.notes.map(n => ({ ok: true, icon: "info", text: n })),
          ...preview.errors.map(n => ({ ok: false, text: n })),
          { ok: true, text: preview.state.activeVersion ? `Version ${preview.versionNumber} is created and activated; version ${preview.state.activeVersion.number} is switched off. The org's default pricing procedure isn't changed.` : "The pricing procedure is created and activated. The org's default pricing procedure isn't changed." },
        ]}
        saving={creating}
        error={error}
        disabled={preview.errors.length > 0}
        createLabel={preview.state.activeVersion ? "Create New Version" : "Create Record"}
        savingLabel="Creating in Salesforce…"
        note={creating ? "This can take a minute" : undefined}
        onBack={() => { setError(null); setScreen("form"); }}
        onCreate={deploy}
        onCancel={onCancel}
      >
        <RecordSection isDark={isDark} icon="list" label="Steps that will be created" columns={0}>
          <Table isDark={isDark} head={["Seq", "Step", "Salesforce element", "Why"]} rows={preview.steps.map(s => [s.sequence, s.label, s.element, s.why])} />
        </RecordSection>
        <JsonPreviewSection isDark={isDark} data={{ request: `POST ${BASE}/deploy`, body: { confirm: true, settings: saved } }} />
      </RecordPreviewScreen>
    );
  }

  /* ── Record Created ── */
  if (screen === "success" && created) {
    return (
      <RecordSuccessScreen
        isDark={isDark} objectLabel="Pricing Procedure" recordId={created.state.expressionSetId} recordName={created.state.label}
        message={`Version ${created.versionNumber} ${created.created ? "was created" : "was created as a new version"} in Salesforce${created.active ? " and is active" : " but isn't active"}.`}
        salesforceUrl={created.state.url}
        createAnotherLabel="+ Create Another Version"
        onCreateAnother={() => { setCreated(null); setInterp(null); setMessage(null); setError(null); setScreen("form"); }}
        onReturn={onCancel} returnLabel="Back to Pricing Rules"
      >
        <div className="flex flex-col gap-4">
          {created.warnings.map(w => <Note key={w} isDark={isDark} tone="warn">{w}</Note>)}
          {created.preview && (
            <RecordSection isDark={isDark} icon="list" label="Steps created" columns={0}>
              <Table isDark={isDark} head={["Seq", "Step", "Salesforce element", "Why"]} rows={created.preview.steps.map(s => [s.sequence, s.label, s.element, s.why])} />
            </RecordSection>
          )}
          <BusyLine isDark={isDark} label={busy} />
          {error && <Note isDark={isDark} tone="error">{error}</Note>}
        </div>
      </RecordSuccessScreen>
    );
  }

  return (
    <RecordFormShell
      header={
        <RecordFormHeader isDark={isDark} icon="layers" title="Reusable Manual Discount Pricing Procedure"
          subtitle="Applies the Discount (%) / Discount Amount a sales rep types on a quote or order line"
          onCancel={onCancel} cancelLabel="Pricing Rules" progress={draft ? progress : null} steps={STEPS} activeStep={activeStep} badges={badge} />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onCancel}
          note={unsaved ? <span style={{ color: "#F59E0B" }}>Unsaved changes</span> : saved ? `Saved${ws?.updatedAt ? ` ${new Date(ws.updatedAt).toLocaleString()}` : ""}` : "Nothing is saved until you click Save"}>
          {unsaved && saved && <RecordGhostButton isDark={isDark} label="Undo changes" icon="refresh" onClick={() => { setDraft(saved); setPreview(null); }} />}
          {saved && !unsaved && <RecordOutlineButton isDark={isDark} label="Preview pricing procedure" icon="eye" disabled={!!busy} onClick={review} />}
          <RecordPrimaryButton isDark={isDark} label="Save settings" icon="check" busy={busy === "Saving"} busyLabel="Saving…" disabled={!draft || !unsaved || draftErrors.length > 0 || !!busy} onClick={save} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        {/* Status */}
        <RecordSection isDark={isDark} icon="layers" label="Procedure in Salesforce" columns={0} index={0}
          description={<>A sales rep types a <b>Discount (%)</b> or <b>Discount Amount</b> on a quote or order line, and this procedure takes it off the price. It&apos;s its own expression set, separate from the attribute, tier, volume, bundle and formula procedures.</>}>
          <div className="flex flex-col gap-2.5">
            {!ws && !error ? <div className="flex items-center gap-2 text-[12px]" style={{ color: c.dim }}><Spinner isDark={isDark} size={12} /> Loading…</div>
              : state && (state.activeVersion ? (
                <Note isDark={isDark} tone="ok">
                  &quot;{state.label}&quot; is in Salesforce: version {state.activeVersion.number} is active{state.versions.length > 1 ? ` (${state.versions.length} versions in all)` : ""}.{" "}
                  {state.url && <a href={state.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 600 }}>Open in Salesforce ↗</a>}
                </Note>
              ) : state.expressionSetId ? (
                <Note isDark={isDark} tone="warn">&quot;{state.label}&quot; is in Salesforce but no version is active.</Note>
              ) : (
                <Note isDark={isDark}>&quot;{state.label}&quot; isn&apos;t in Salesforce yet. It&apos;s created only when you click Create below.</Note>
              ))}
            {state && (
              <div className="text-[11px]" style={{ color: c.dim }}>
                Salesforce&apos;s own quote repricing uses the org&apos;s default pricing procedure{state.defaultProcedure ? ` (${state.defaultProcedure})` : ""}, which this card doesn&apos;t change.
              </div>
            )}
          </div>
        </RecordSection>

        {/* 1. Prompt */}
        <RecordAiPrompt isDark={isDark} subject="manual discount" prompt={prompt} onPromptChange={setPrompt} onGenerate={understand}
          generating={busy === "Reading the prompt"} generateLabel="Understand prompt" rows={4}
          placeholder="e.g. Percentage discount only, for Gaming Laptop Xtreme and Wireless Mechanical Keyboard. Call it Partner Manual Discount."
          status={<span className="text-[10.5px]" style={{ color: c.dim }}>Say which discounts the rep can type (percent, amount or both), which products (or all), a name, and whether renewal/amendment lines get it too.</span>}>
          <div className="flex gap-1.5 flex-wrap">
            {EXAMPLES.map(x => (
              <button key={x} type="button" onClick={() => setPrompt(x)} style={{ ...chip, cursor: "pointer", textAlign: "left" }}>
                <Ic n="sparkles" s={11} /> {x.length > 70 ? `${x.slice(0, 70)}…` : x}
              </button>
            ))}
          </div>
          {interp && (
            <>
              <div className="text-[11px]" style={{ color: c.dim }}>Read by {interp.source === "ai" ? "AI" : "the app's word rules"}. Nothing is saved until you click Save.</div>
              {interp.sourceNote && <Note isDark={isDark} tone="warn">{interp.sourceNote}</Note>}
              {interp.notes.map(n => <Note key={n} isDark={isDark}>{n}</Note>)}
            </>
          )}
        </RecordAiPrompt>

        {/* 2. Settings */}
        {draft && (
          <>
            <RecordSection isDark={isDark} icon="sliders" label="Procedure Details" index={1} description={describeSettings(draft)}>
              <RecordField isDark={isDark} label="Procedure name" required span={2} hint={`Salesforce API name: ${apiNameFor(draft.procedureName)}`}>
                <input value={draft.procedureName} maxLength={80} onChange={e => edit({ procedureName: e.target.value })} style={input} />
              </RecordField>
            </RecordSection>

            <RecordSection isDark={isDark} icon="dollar-sign" label="Discounts the rep can type" columns={1} index={2}>
              <CheckRow isDark={isDark} checked={draft.percent} onChange={() => edit({ percent: !draft.percent })}>
                <b>Discount (%)</b>: e.g. 10 on a ₹1,000 line → ₹900.
              </CheckRow>
              <CheckRow isDark={isDark} checked={draft.amount} onChange={() => edit({ amount: !draft.amount })}>
                <b>Discount Amount</b>: e.g. 50 on a ₹1,000 line → ₹950. With both, the percent is taken off first.
              </CheckRow>
            </RecordSection>

            <RecordSection isDark={isDark} icon="package" label="Products" columns={0} index={3}
              right={draft.products.length > 0 ? <RecordGhostButton isDark={isDark} small label="Use every product" icon="layers" onClick={() => edit({ products: [] })} /> : undefined}>
              <div className="flex flex-col gap-3">
                <div className="flex gap-1.5 flex-wrap items-center">
                  {draft.products.length === 0
                    ? <span className="text-[12.5px]" style={{ color: c.text }}>Every product (search below to limit it to some products).</span>
                    : draft.products.map(p => (
                      <span key={p.id} style={chip}>{p.name}
                        <button type="button" aria-label={`Remove ${p.name}`} onClick={() => removeProduct(p.id)} style={{ border: "none", background: "transparent", color: c.dim, cursor: "pointer", padding: 0 }}>✕</button>
                      </span>
                    ))}
                </div>
                {unmatched.map(m => (
                  <div key={m.name} className="flex gap-2 items-center flex-wrap text-[12.5px]" style={{ color: c.text }}>
                    <span>&quot;{m.name}&quot; could be:</span>
                    <select value="" onChange={e => { const x = m.candidates.find(y => y.id === e.target.value); if (x) addProduct(x); }} style={selectStyle(isDark)}>
                      <option value="">Choose a product…</option>
                      {m.candidates.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </select>
                  </div>
                ))}
                <RecordField isDark={isDark} label="Search products" help={false}>
                  <div className="flex gap-2 items-center">
                    <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void findProducts(); }} placeholder="Search products by name or code" style={{ ...input, flex: 1 }} />
                    <RecordOutlineButton isDark={isDark} label="Search" icon="search" disabled={!!busy} onClick={findProducts} />
                  </div>
                </RecordField>
                {hits && (
                  <div className="flex gap-1.5 flex-wrap">
                    {hits.length === 0 && <span className="text-[12px]" style={{ color: c.dim }}>No active products found.</span>}
                    {hits.map(p => {
                      const chosen = draft.products.some(x => x.id === p.id);
                      return (
                        <button key={p.id} type="button" disabled={chosen} onClick={() => addProduct(p)} style={{ ...chip, cursor: chosen ? "default" : "pointer", opacity: chosen ? 0.5 : 1 }}>
                          {chosen ? "✓" : "+"} {p.name}{p.code ? ` (${p.code})` : ""}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </RecordSection>

            <RecordSection isDark={isDark} icon="refresh" label="Renewals & Amendments" columns={1} index={4}>
              <CheckRow isDark={isDark} checked={draft.includeLastTransaction} onChange={() => edit({ includeLastTransaction: !draft.includeLastTransaction })}>
                Also apply it to <b>renewal and amendment lines</b> priced from their last transaction. Leave this off to keep their earlier price, like Salesforce&apos;s default procedure.
              </CheckRow>
            </RecordSection>
            {draftErrors.map(x => <Note key={x} isDark={isDark} tone="error">{x}</Note>)}
          </>
        )}

        {/* 3. Review + create */}
        {saved && (
          <RecordSection isDark={isDark} icon="zap" label="Review the steps and create it" columns={0} index={5}>
            <div className="flex flex-col gap-3">
              {unsaved && <Note isDark={isDark} tone="warn">Save your changes first. The steps are built from the saved settings.</Note>}
              {!unsaved && (
                <>
                  <div className="text-[12px]" style={{ color: c.dim }}>Click <b>Preview pricing procedure</b> to see exactly what will be created in Salesforce. Nothing is created until you click Create Record on the preview.</div>
                  <div><RecordPrimaryButton isDark={isDark} label="Preview pricing procedure" icon="eye" disabled={!!busy} busy={busy === "Reading the org's pricing setup"} busyLabel="Loading preview…" onClick={review} /></div>
                </>
              )}
            </div>
          </RecordSection>
        )}

        <BusyLine isDark={isDark} label={busy} />
        {error && <Note isDark={isDark} tone="error">{error}</Note>}
        {message && (
          <Note isDark={isDark} tone="ok">
            {message.text}
            {message.warnings.map(w => <div key={w} style={{ marginTop: 4, color: t.warn }}>{w}</div>)}
          </Note>
        )}

        <JsonPreviewSection isDark={isDark} data={requestJson} description="The requests this form sends to the app: Save stores the settings in the app only; Create builds and activates the procedure in Salesforce from the saved settings." />
      </RecordFormBody>
    </RecordFormShell>
  );
}
