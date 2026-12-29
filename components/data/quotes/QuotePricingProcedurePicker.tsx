"use client";

import { useEffect, useState } from "react";
import { Section, tokens, PrimaryButton, GhostButton, inputStyle } from "@/components/data/quotes/shared";
import { quoteApiGet, quoteApiPost } from "@/lib/quotes/client/apiClient";
import type { QuoteProcedureOptions, SavedQuotePricing } from "@/lib/pricing-rules/formula-pricing/server/quoteRouting";
import type { PricingSetupHealth } from "@/lib/pricing/pricingSetupHealth";
import { SETUP_SELECTION_NOTE } from "@/lib/pricing/setupSelectionNote";

/**
 * The quote's Pricing Procedure: blank = the org's default pricing; or a formula (combined) procedure that the org's quote
 * pricing plan routes to. Saved on the Quote in Salesforce; prices change when the quote is next priced ("Price in Salesforce").
 * Hidden entirely in orgs where formula pricing on quotes isn't set up.
 */
const DIAG_TITLE: Record<NonNullable<SavedQuotePricing["diagnosis"]>["category"], string> = {
  "default-selection": "Salesforce pricing setup",
  recipe: "Pricing recipe",
  "decision-tables": "Pricing decision tables",
  plan: "Quote pricing plan",
  tax: "Tax",
  persistence: "Prices not saved",
  execution: "Salesforce pricing error",
};

export default function QuotePricingProcedurePicker({ isDark, quoteId, onSaved }: { isDark: boolean; quoteId: string; onSaved?: () => void }) {
  const t = tokens(isDark);
  const [opts, setOpts] = useState<QuoteProcedureOptions | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Set when Salesforce didn't save prices and the org's pricing recipe can't be loaded (e.g. an inactive decision table).
  const [setup, setSetup] = useState<PricingSetupHealth | null>(null);
  const [fixing, setFixing] = useState(false);
  const [diagnosis, setDiagnosis] = useState<SavedQuotePricing["diagnosis"]>(null);
  const [rec, setRec] = useState<SavedQuotePricing["reconciliation"]>(null);
  const [showRec, setShowRec] = useState(false);

  useEffect(() => {
    let off = false;
    quoteApiGet<QuoteProcedureOptions>("Quote pricing procedure", `/api/quotes/${quoteId}/pricing-procedure`)
      .then(o => { if (!off) { setOpts(o); setValue(o.current ?? ""); } })
      .catch(() => { if (!off) setOpts(null); });
    return () => { off = true; };
  }, [quoteId]);

  if (!opts || !opts.options.length) return null;
  const save = async () => {
    setBusy(true); setMsg(null); setSetup(null); setDiagnosis(null); setRec(null); setShowRec(false);
    try {
      const o = await quoteApiPost<QuoteProcedureOptions & { pricing: SavedQuotePricing | null }>("Set quote pricing procedure", `/api/quotes/${quoteId}/pricing-procedure`, { apiName: value || null, price: true });
      setOpts(o); setValue(o.current ?? "");
      const using = o.current ? opts.options.find(x => x.apiName === o.current)?.label ?? o.current : `the default pricing (${o.defaultProcedure})`;
      const p = o.pricing;
      setSetup(p && !p.saved.ok && p.setup && !p.setup.ok ? p.setup : null);
      setDiagnosis(p && !p.saved.ok && p.diagnosis && p.diagnosis.category !== "execution" && p.diagnosis.category !== "persistence" ? p.diagnosis : null);
      setRec(p?.saved.ok ? p.reconciliation ?? null : null);
      setMsg(p && p.saved.ok
        ? { ok: true, text: `Saved. Salesforce priced the quote with ${using} and saved it: quote total ${p.grandTotal ?? "—"} (${p.saved.calculationStatus}).` }
        : { ok: false, text: `Saved the procedure (${using}), but Salesforce didn't confirm the new prices: ${p?.saved.message ?? "not priced"} Use "Price in Salesforce".` });
      onSaved?.();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  const activateTables = async () => {
    if (!setup?.inactiveTables.length) return;
    const names = setup.inactiveTables.map(x => x.apiName).join(", ");
    if (!window.confirm(`Activate ${names} in Salesforce? Every quote in this org is priced through the pricing recipe that uses ${setup.inactiveTables.length === 1 ? "this table" : "these tables"}.`)) return;
    setFixing(true);
    try {
      const r = await quoteApiPost<{ activated: string[]; failed: { apiName: string; error: string }[]; after: PricingSetupHealth }>("Activate pricing decision tables", "/api/pricing/setup-health", { confirm: true });
      setSetup(r.after.ok ? null : r.after);
      setMsg(r.failed.length
        ? { ok: false, text: `Salesforce didn't activate: ${r.failed.map(f => `${f.apiName} (${f.error})`).join("; ")}` }
        : { ok: true, text: `Activated ${r.activated.join(", ")}. Click Price & save to price the quote again.` });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setFixing(false); }
  };
  const unchanged = value === (opts.current ?? "");

  return (
    <Section title="Pricing Procedure" icon="git-branch" isDark={isDark}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5, color: t.body }}>
        <div>Which pricing procedure Salesforce uses for this quote. Default pricing uses {opts.defaultProcedure}, the procedure the quote pricing plan gives quotes with no procedure set; the other choices are the procedures the plan can route a quote to, plus your active unified procedures (Save & price adds a unified procedure to the plan).</div>
        {opts.orgDefaultProcedure && opts.orgDefaultProcedure !== opts.defaultProcedure && (
          <div style={{ color: t.warn, fontWeight: 600 }}>{`⚠ The org's default pricing procedure is ${opts.orgDefaultProcedure}, but the quote pricing plan prices quotes with no procedure set with ${opts.defaultProcedure}.${opts.options.some(o => o.apiName === opts.orgDefaultProcedure) ? ` Choose ${opts.orgDefaultProcedure} above to use the org default on this quote.` : ""}`}</div>
        )}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select value={value} onChange={e => setValue(e.target.value)} style={{ ...inputStyle(t), maxWidth: 360 }} aria-label="Pricing procedure">
            <option value="">Default pricing ({opts.defaultProcedure})</option>
            {opts.options.map(o => <option key={o.apiName} value={o.apiName}>{o.label} ({o.apiName})</option>)}
          </select>
          <PrimaryButton label={busy ? (unchanged ? "Pricing…" : "Saving & pricing…") : unchanged ? "Price & save" : "Save & price"} icon="check" isDark={isDark} disabled={busy || fixing} onClick={save} />
        </div>
        {!opts.current && opts.formulaProducts.map(f => (
          <div key={f.procedure} style={{ color: t.warn, fontWeight: 600 }}>
            {`⚠ ${f.products.join(", ")} ${f.products.length === 1 ? "has" : "have"} formulas in ${f.label}, but this quote uses Default pricing, so they aren't applied. Choose ${f.label} above and click Save & price.`}
          </div>
        ))}
        {opts.current && opts.formulaProducts.some(f => f.procedure === opts.current) && (
          <div style={{ color: t.body }}>✓ Formulas apply to: {opts.formulaProducts.find(f => f.procedure === opts.current)!.products.join(", ")}.</div>
        )}
        <details style={{ color: t.body }}>
          <summary style={{ cursor: "pointer" }}>Procedures this org depends on</summary>
          <div style={{ marginTop: 4 }}>{`Don't delete or deactivate ${[...new Set([opts.orgDefaultProcedure, opts.defaultProcedure].filter(Boolean))].join(" or ")} — quotes with no procedure chosen are priced with ${opts.defaultProcedure === opts.orgDefaultProcedure ? "it" : "them"}.`} {SETUP_SELECTION_NOTE}</div>
        </details>
        {!opts.ready && <div style={{ color: t.warn }}>Formula pricing on quotes isn&apos;t fully set up in this org: {opts.reasons.join(" ")}</div>}
        {msg && <div style={{ color: msg.ok ? t.body : t.error }}>{msg.text}</div>}
        {(diagnosis || setup) && (diagnosis?.problems.length || setup?.problems.length) ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, color: t.warn }}>
            <div style={{ fontWeight: 600 }}>{diagnosis ? `${DIAG_TITLE[diagnosis.category]} — ${diagnosis.confirmed ? "confirmed from your org's data" : "most likely cause (Salesforce doesn't expose this setting to check)"}:` : "Why Salesforce can't price quotes in this org:"}</div>
            {(diagnosis?.problems ?? setup?.problems ?? []).map(p => <div key={p}>• {p}</div>)}
            {setup && setup.inactiveTables.length > 0 && (
              <div><GhostButton label={fixing ? "Activating…" : `Activate ${setup.inactiveTables.length === 1 ? "the decision table" : "the decision tables"}`} icon="check" isDark={isDark} disabled={fixing || busy} onClick={activateTables} /></div>
            )}
          </div>
        ) : null}
        {rec && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, color: rec.mismatches.length ? t.error : t.body }}>
            <div style={{ fontWeight: 600 }}>
              {rec.mismatches.length
                ? `✗ ${rec.mismatches.length} saved value${rec.mismatches.length === 1 ? "" : "s"} differ from what ${rec.procedure ?? "the procedure"} calculates (${rec.checked} checked, ${rec.decimals} decimal${rec.decimals === 1 ? "" : "s"}).`
                : rec.checked ? `✓ All ${rec.checked} saved values match what ${rec.procedure ?? "the procedure"} calculates (${rec.decimals} decimal${rec.decimals === 1 ? "" : "s"}).` : "Saved prices couldn't be checked."}
              {" "}<button type="button" onClick={() => setShowRec(v => !v)} style={{ background: "none", border: "none", color: t.accent, cursor: "pointer", textDecoration: "underline", fontSize: 12 }}>{showRec ? "Hide details" : "Details"}</button>
            </div>
            {rec.mismatches.map(m => <div key={m.scope + m.field}>• {m.scope}: {m.field} saved {m.saved ?? "—"}, expected {m.expected ?? "—"} ({m.source})</div>)}
            {showRec && (
              <>
                {rec.techniques.length > 0 && <div>Adjustments Salesforce applied: {rec.techniques.map(x => `${x.line.replace(/ \(.*\)$/, "")} — ${x.technique}${x.amount !== null ? ` ${x.amount}` : ""}`).join("; ")}</div>}
                {rec.notChecked.map(x => <div key={x.scope + x.field} style={{ color: t.body }}>Not checked — {x.scope} {x.field}: {x.reason}</div>)}
              </>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}
