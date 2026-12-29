"use client";

import { useEffect, useState } from "react";
import { tokens, PrimaryButton, GhostButton, Spinner } from "../shared";
import { Table, Note, api } from "./ui";
import { RecordPreviewScreen, RecordSuccessScreen, type ReviewCheck } from "@/components/forms/RecordReview";
import type { NativePreview } from "@/lib/pricing-rules/attribute-combination/server/nativePublish";
import type { AttributeComboProcedure, NativePublication } from "@/lib/pricing-rules/attribute-combination/types";
import { useAbpcApi } from "./apiBase";


/**
 * Publishing the active version as native Salesforce attribute adjustments, so Salesforce prices the quote line itself
 * and shows the adjustment in its Calculation Details. "Review publish plan" (read-only) opens the shared Preview Record
 * screen; Create Record publishes; the Record Created screen follows — same screens as the Core CRM create flow.
 */
export default function NativePublishPanel({ isDark, proc, onChanged }: { isDark: boolean; proc: AttributeComboProcedure; onChanged: (p: AttributeComboProcedure) => void }) {
  const { base: BASE } = useAbpcApi();
  const t = tokens(isDark);
  const [preview, setPreview] = useState<NativePreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** Result of the last publish — shown on the Record Created screen. */
  const [done, setDone] = useState<{ publication: NativePublication; message: string } | null>(null);
  const pub: NativePublication | null = proc.native ?? null;
  const stale = !!pub && pub.version !== proc.activeVersion;

  const run = async <T,>(label: string, fn: () => Promise<T>) => {
    setBusy(label); setError(null); setMessage(null);
    try { return await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; } finally { setBusy(null); }
  };
  const loadPlan = () => run("Preparing the plan", async () => { setDone(null); setPreview(await api<NativePreview>(`${BASE}/procedures/${proc.id}/native`)); });
  const publish = () => run("Publishing to Salesforce (this can take a minute)", async () => {
    const r = await api<{ publication: NativePublication; preview: NativePreview; procedure: AttributeComboProcedure }>(`${BASE}/procedures/${proc.id}/native/publish`, { body: { confirm: true, expectedRows: preview?.plan.rows.length } });
    onChanged(r.procedure); setPreview(null);
    setDone({ publication: r.publication, message: `Published ${r.publication.rowCount} adjustment row(s) to Salesforce. ${r.publication.decisionTable.refreshed ? "The lookup table was refreshed." : r.publication.decisionTable.message ?? ""} Now open the Quote Lines tab and click Apply to have Salesforce reprice the quote.` });
  });
  const unpublish = () => run("Removing the Salesforce records", async () => {
    if (!window.confirm("Remove the attribute adjustment records this procedure created in Salesforce and restore the product's price-impacting flags? Quote lines priced by them keep their price until they're repriced.")) return;
    const r = await api<{ procedure: AttributeComboProcedure; message: string }>(`${BASE}/procedures/${proc.id}/native/unpublish`, { body: { confirm: true } });
    onChanged(r.procedure); setMessage(r.message); setPreview(null); setDone(null);
  });

  // Salesforce links are loaded with the (read-only) plan; reloaded after publish/unpublish via proc.native.
  const [links, setLinks] = useState<NativePreview["links"] | null>(null);
  const linkKey = `${proc.id}|${proc.native?.publishedAt ?? ""}|${proc.salesforceProcedure?.deployedAt ?? ""}`;
  useEffect(() => {
    let cancelled = false;
    api<NativePreview>(`${BASE}/procedures/${proc.id}/native`)
      .then(r => { if (!cancelled) setLinks(r.links); })
      .catch(() => { if (!cancelled) setLinks([]); });
    return () => { cancelled = true; };
  }, [linkKey, proc.id, BASE]);

  const linksTable = (links ?? preview?.links)?.length ? (
    <Table isDark={isDark} head={["In Salesforce", "Record", "What it is"]} rows={(links ?? preview!.links).map(l => [
      l.label,
      <a key="a" href={l.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 600 }}>{l.name} ↗</a>,
      l.note,
    ])} />
  ) : null;

  /* ── Record Created ── */
  if (done) {
    const scheduleLink = links?.find(l => /schedule/i.test(l.label))?.url ?? null;
    return (
      <div style={{ minHeight: 420, display: "flex", flexDirection: "column" }}>
        <RecordSuccessScreen
          isDark={isDark}
          objectLabel="Attribute Adjustment"
          title="Attribute Adjustments Created"
          recordId={done.publication.scheduleId}
          recordName={`${proc.productName} — ${proc.name} v${done.publication.version}`}
          message={done.message}
          salesforceUrl={scheduleLink}
          onCreateAnother={() => void loadPlan()}
          createAnotherLabel="Review republish plan"
          onReturn={() => setDone(null)}
          returnLabel="Back to Procedure"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Table isDark={isDark} head={["Created in Salesforce", "Count"]} rows={[
              ["Attribute adjustment rows (combinations)", String(done.publication.rowCount)],
              ["Price adjustment records", String(done.publication.adjustmentIds.length)],
              ["Condition records", String(done.publication.conditionIds.length)],
              ["Rule records", String(done.publication.ruleIds.length)],
            ]} />
            {done.publication.flagChanges.length > 0 && <div style={{ fontSize: 12, color: t.dim }}>Price-impacting changed: {done.publication.flagChanges.map(f => `${f.attributeName} ${f.to ? "on" : "off"}`).join(", ")}.</div>}
            {linksTable}
          </div>
        </RecordSuccessScreen>
      </div>
    );
  }

  /* ── Preview Record ── */
  const p = preview?.plan;
  if (preview && p) {
    const checks: ReviewCheck[] = [
      ...preview.blockers.map(b => ({ ok: false, text: b })),
      ...p.warnings.map(w => ({ ok: false, text: w })),
      ...(preview.blockers.length ? [] : [{ ok: true, text: `Ready: ${p.rows.length} attribute combination(s) change the price; ${preview.recordCount} Salesforce record(s) will be created.` }]),
      { ok: true, icon: "info", text: `This writes to Salesforce: it changes the price-impacting flags listed below on ${proc.productName} and creates ${preview.recordCount} attribute adjustment records.` },
    ];
    return (
      <div style={{ minHeight: 520, display: "flex", flexDirection: "column" }}>
        <RecordPreviewScreen
          isDark={isDark}
          objectLabel="Attribute Adjustment"
          recordName={`${proc.productName} — ${proc.name} v${preview.version}`}
          icon="sliders"
          color="#00D4FF"
          fields={[
            { label: "Procedure", value: proc.name },
            { label: "Product", value: proc.productName },
            { label: "Version", value: `v${preview.version}` },
            { label: "Price Adjustment Schedule", value: preview.schedule ? preview.schedule.name : "None found" },
            { label: "Selling Model(s)", value: preview.sellingModels.map(m => m.name ?? "none").join(", ") || "—" },
            { label: "Combinations Checked", value: String(p.combinationsChecked) },
            { label: "Combinations That Change the Price", value: String(p.rows.length) },
            { label: "Salesforce Records to Create", value: String(preview.recordCount) },
            ...(pub ? [{ label: "Previous Publish", value: `v${pub.version} — its ${pub.adjustmentIds.length + pub.conditionIds.length + pub.ruleIds.length} records are removed first`, span: 2 as const }] : []),
          ]}
          checks={checks}
          saving={!!busy}
          savingLabel={busy === "Copying attributes" ? "Copying attributes…" : "Publishing…"}
          error={error}
          disabled={preview.blockers.length > 0}
          createLabel={pub ? "Republish to Salesforce" : "Create Record"}
          onBack={() => setPreview(null)}
          onCancel={() => setPreview(null)}
          onCreate={() => void publish()}
          note="This is the preview of your attribute adjustments — create them in Salesforce?"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {preview.inherited?.length > 0 && (
              <Note isDark={isDark} tone="warn">
                <b>Fix:</b> {proc.productName} inherits {preview.inherited.map(a => a.name).join(", ")} from its product classification
                {preview.classificationProducts?.length ? ` (shared with ${preview.classificationProducts.join(", ")})` : ""}, so their price-impacting flag can&apos;t be changed for it alone.
                Give {proc.productName} its own copy of these attributes (linked to the classification, same values and settings), price-impacting as this publish needs. The classification and other products aren&apos;t changed.
                <div style={{ marginTop: 6 }}>
                  <PrimaryButton label={busy === "Copying attributes" ? "Copying attributes…" : `Copy Attributes to ${proc.productName}`} icon="check" isDark={isDark} disabled={!!busy}
                    onClick={() => void run("Copying attributes", async () => { setPreview((await api<{ preview: NativePreview }>(`${BASE}/procedures/${proc.id}/native/copy-attributes`, { body: { confirm: true } })).preview); })} />
                </div>
              </Note>
            )}
            {p.flagChanges.length > 0 && (
              <Table isDark={isDark} head={["Product attribute", "Price-impacting change"]} rows={p.flagChanges.map(f => [f.attributeName, f.to ? "Turn on (used by the rules)" : "Turn off (not used by the rules)"])} />
            )}
            {p.rows.length > 0 && (
              <Table isDark={isDark} head={["Attribute combination", "Salesforce adjustment", "From rules"]} rows={p.rows.map(r => [
                r.selections.map(x => `${x.attributeName}: ${x.value}`).join(" · "),
                r.adjustmentType === "Override" ? `Override price: ${r.priceChange}` : `${r.adjustmentType === "Percentage" ? `${r.priceChange > 0 ? "+" : ""}${r.priceChange}%` : `${r.priceChange > 0 ? "+" : ""}${r.priceChange}`}${r.approximate ? " (fixed amount)" : ""}`,
                r.description,
              ])} />
            )}
          </div>
        </RecordPreviewScreen>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 12.5, color: t.body }}>
        This procedure is stored in the app; it doesn&apos;t create a Salesforce pricing procedure. Publishing creates its adjustments as Salesforce attribute-based adjustment records, which the org&apos;s existing default pricing procedure applies to every quote, so the quote line&apos;s Calculation Details shows them. Without publishing, the app sets the final price directly and Salesforce shows it as a manual price.
      </div>
      {linksTable ?? (links === null ? <div style={{ fontSize: 12, color: t.dim, display: "flex", gap: 6, alignItems: "center" }}><Spinner isDark={isDark} size={13} /> Loading Salesforce links…</div> : null)}
      {pub ? (
        <Note isDark={isDark} tone={stale ? "warn" : "ok"}>
          {stale ? `Salesforce has v${pub.version}, but v${proc.activeVersion} is active. Publish again to update Salesforce; until then quote lines are priced by the app.` : `Published v${pub.version} on ${new Date(pub.publishedAt).toLocaleString()}${pub.publishedBy ? ` by ${pub.publishedBy}` : ""}: ${pub.rowCount} adjustment row(s). Quote lines for this product are priced by Salesforce.`}
          {pub.flagChanges.length > 0 && <div style={{ marginTop: 4 }}>Price-impacting changed: {pub.flagChanges.map(f => `${f.attributeName} ${f.to ? "on" : "off"}`).join(", ")}.</div>}
          {pub.decisionTable.message && <div style={{ marginTop: 4 }}>{pub.decisionTable.message}</div>}
        </Note>
      ) : <div style={{ fontSize: 12, color: t.dim }}>Not published. Quote lines for this product are priced by the app.</div>}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <GhostButton label={pub ? "Review republish plan" : "Review publish plan"} icon="list" isDark={isDark} disabled={!!busy} onClick={loadPlan} />
        {pub && <GhostButton label="Remove from Salesforce" icon="x" danger isDark={isDark} disabled={!!busy} onClick={unpublish} />}
      </div>
      {busy && <div style={{ fontSize: 12, color: t.dim, display: "flex", gap: 6, alignItems: "center" }}><Spinner isDark={isDark} size={13} /> {busy}…</div>}
      {error && <Note isDark={isDark} tone="error">{error}</Note>}
      {message && <Note isDark={isDark} tone="ok">{message}</Note>}
    </div>
  );
}
