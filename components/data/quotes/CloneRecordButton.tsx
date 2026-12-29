"use client";

import { useState } from "react";
import { tokens, PrimaryButton, GhostButton, Spinner } from "@/components/data/quotes/shared";
import { quoteApiPost, toErrorPanelData } from "@/lib/quotes/client/apiClient";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useSalesforceSuccess } from "@/components/notifications/SalesforceSuccessContext";

interface CloneResponse {
  success: true; id: string; number: string | null; name: string; lines: number; attributes: number; relationships: number;
  skipped: string[]; pricing?: { ok: boolean; message: string };
}

/**
 * "Clone" for a Quote or an Order: after an inline confirmation, Salesforce gets a copy with every line item, attribute value
 * and bundle link (the copy starts as a Draft), then it's repriced. Shows the result with "Open copy".
 */
export default function CloneRecordButton({ isDark, kind, id, label, onOpen, align = "start" }: {
  isDark: boolean;
  kind: "quote" | "order";
  id: string;
  /** "quote 00000039" / "order 00000108", for the confirmation text. */
  label: string;
  onOpen?: (newId: string) => void;
  align?: "start" | "end";
}) {
  const t = tokens(isDark);
  const notify = useSalesforceSuccess();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CloneResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const Noun = kind === "quote" ? "Quote" : "Order";

  async function run() {
    setConfirm(false); setBusy(true); setError(null); setResult(null);
    try {
      const r = await quoteApiPost<CloneResponse>(`Clone ${kind}`, `/api/${kind === "quote" ? "quotes" : "orders"}/${id}/clone`, { confirmed: true });
      setResult(r);
      const base = loadSession()?.instanceUrl;
      if (base) notify({ title: `${Noun} Cloned`, message: `${r.name} (${r.number ?? r.id}) was created in Salesforce.`, records: [toCreatedSalesforceRecord(base, Noun, r.id, r.number ?? r.name)] });
    } catch (e) {
      const d = toErrorPanelData(e, `Couldn't clone this ${kind}`);
      setError(d.message ?? d.title);
    } finally { setBusy(false); }
  }

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div onClick={stop} onKeyDown={stop} style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: align === "end" ? "flex-end" : "flex-start", textAlign: align === "end" ? "right" : "left" }}>
      {busy ? <span style={{ fontSize: 11.5, color: t.body, display: "flex", gap: 5, alignItems: "center" }}><Spinner isDark={isDark} size={11} /> Cloning in Salesforce…</span>
        : <GhostButton label="Clone" icon="copy" isDark={isDark} onClick={() => { setConfirm(c => !c); setResult(null); setError(null); }} />}
      {confirm && (
        <div role="dialog" aria-label={`Clone ${kind}`} style={{ padding: "10px 12px", borderRadius: 10, border: `1px solid ${t.accent}55`, background: t.surface, display: "flex", flexDirection: "column", gap: 8, maxWidth: 400, textAlign: "left" }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: t.heading }}>Clone {label}?</div>
          <div style={{ fontSize: 12, color: t.body }}>
            Creates a new {kind} in Salesforce with the same details and all line items, attribute values and bundles. The copy starts as a Draft
            {kind === "quote" ? " and isn't linked to the original's contract or opportunity lines" : " and isn't linked to the original's quote"}, and Salesforce reprices it. The original isn&apos;t changed.
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <PrimaryButton label={`Clone ${kind}`} icon="check" isDark={isDark} onClick={() => void run()} />
            <GhostButton label="Cancel" isDark={isDark} onClick={() => setConfirm(false)} />
          </div>
        </div>
      )}
      {result && (
        <div style={{ fontSize: 11.5, color: t.body, maxWidth: 400, display: "flex", flexDirection: "column", gap: 4, alignItems: align === "end" ? "flex-end" : "flex-start" }}>
          <span><b style={{ color: t.heading }}>{result.name}</b> ({result.number ?? result.id}) created — {result.lines} line item(s){result.attributes ? `, ${result.attributes} attribute value(s)` : ""}{result.relationships ? `, ${result.relationships} bundle link(s)` : ""}.</span>
          {result.pricing && <span style={{ color: result.pricing.ok ? t.dim : t.warn }}>{result.pricing.message}</span>}
          {result.skipped.map((s, i) => <span key={i} style={{ color: t.warn }}>{s}</span>)}
          {onOpen && <PrimaryButton label="Open copy" icon="arrow-right" isDark={isDark} onClick={() => onOpen(result.id)} />}
        </div>
      )}
      {error && <div style={{ fontSize: 11.5, color: t.error, maxWidth: 400 }}>{error}</div>}
    </div>
  );
}
