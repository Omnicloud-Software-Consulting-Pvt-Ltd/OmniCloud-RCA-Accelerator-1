"use client";

import { useEffect, useState } from "react";
import { tokens, PageShell, PrimaryButton, inputStyle } from "@/components/data/quotes/shared";
import type { BulkResult } from "@/lib/crm/server/records";
import CrmRecordTable, { salesforceUrl } from "./CrmRecordTable";

/**
 * Convert Lead card: tick the leads to convert, pick the converted status, Convert. Each lead goes through Salesforce's native
 * conversion (new Account + Contact + Opportunity, lead marked converted); the results list links to what was created.
 */
export default function CrmLeadConvert({ isDark, onChanged }: { isDark: boolean; onChanged?: () => void }) {
  const t = tokens(isDark);
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [statuses, setStatuses] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<(BulkResult & { name: string })[] | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetch("/api/crm/leads/convert").then(async r => {
      const d = await r.json();
      if (!r.ok) { setError(d.error ?? "Couldn't load the lead statuses"); return; }
      setStatuses(d.statuses ?? []); setStatus(d.statuses?.[0] ?? "");
    }).catch(() => setError("Network error — could not reach Salesforce."));
  }, []);

  const convert = async () => {
    setBusy(true); setError(null); setResults(null);
    const names = new Map(selected);
    try {
      const res = await fetch("/api/crm/leads/convert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [...selected.keys()], status }) });
      const d = await res.json();
      if (!res.ok) { setError(d.error ?? "Couldn't convert the leads"); return; }
      setResults((d.results as BulkResult[]).map(r => ({ ...r, name: names.get(r.id) ?? r.id })));
      setSelected(new Map()); setReload(n => n + 1); onChanged?.();
    } catch { setError("Network error — could not reach Salesforce."); }
    finally { setBusy(false); }
  };

  const ok = results?.filter(r => r.ok).length ?? 0;
  return (
    <PageShell>
      <div style={{ padding: "20px 24px 28px", display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 800, color: t.heading, letterSpacing: "-0.02em" }}>Convert Leads</h2>
          <p style={{ fontSize: 12, color: t.dim, marginTop: 4, maxWidth: 700 }}>
            Tick the leads to convert. Salesforce converts each one natively: it creates an <b>Account</b>, a <b>Contact</b> and an <b>Opportunity</b> from the lead and marks the lead converted. Only leads that aren&apos;t converted yet are listed.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "flex-end", gap: 12, flexWrap: "wrap", padding: 12, border: `1px solid ${t.border}`, borderRadius: 10, background: t.surfaceAlt }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, fontWeight: 600, color: t.dim }}>
            Converted status
            <select value={status} onChange={e => setStatus(e.target.value)} style={{ ...inputStyle(t), minWidth: 220 }} disabled={!statuses.length}>
              {!statuses.length && <option value="">No converted status in this org</option>}
              {statuses.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <PrimaryButton isDark={isDark} icon="arrow-right" onClick={convert} disabled={busy || !selected.size || !status}
            label={busy ? "Converting…" : `Convert ${selected.size || ""} lead${selected.size === 1 ? "" : "s"}`.replace("  ", " ")} />
          <span style={{ fontSize: 11.5, color: t.dim }}>{selected.size ? `${selected.size} selected` : "Nothing selected yet"}</span>
        </div>

        {error && <div style={{ fontSize: 12, color: t.error }}>{error}</div>}
        {results && (
          <div style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 6, background: t.surface }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: ok === results.length ? "#00C875" : t.warn }}>{ok} of {results.length} lead{results.length === 1 ? "" : "s"} converted in Salesforce</div>
            {results.map(r => (
              <div key={r.id} style={{ fontSize: 12, color: t.body }}>
                <b>{r.name}</b>{" → "}
                {r.ok && r.conversion ? r.conversion.records.map(c => {
                  const url = salesforceUrl(c.sobject, c.id);
                  return <span key={c.id} style={{ marginRight: 10 }}>{url ? <a href={url} target="_blank" rel="noreferrer" style={{ color: "#1E90FF", textDecoration: "underline" }}>{c.sobject} {c.name}</a> : `${c.sobject} ${c.name}`}</span>;
                }) : <span style={{ color: t.error }}>{r.error}</span>}
              </div>
            ))}
          </div>
        )}

        <CrmRecordTable isDark={isDark} object="leads" filter="unconverted" selectable reloadKey={reload}
          selected={new Set(selected.keys())}
          onToggle={row => setSelected(prev => { const n = new Map(prev); if (n.has(row.id)) n.delete(row.id); else n.set(row.id, row.name); return n; })}
          onToggleAll={(rows, on) => setSelected(prev => { const n = new Map(prev); for (const r of rows) { if (on) n.set(r.id, r.name); else n.delete(r.id); } return n; })}
          emptyHint="No unconverted leads match." />
      </div>
    </PageShell>
  );
}
