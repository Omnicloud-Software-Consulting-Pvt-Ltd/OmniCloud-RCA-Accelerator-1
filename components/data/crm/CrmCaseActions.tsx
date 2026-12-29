"use client";

import { useEffect, useState } from "react";
import { tokens, PageShell, PrimaryButton, inputStyle } from "@/components/data/quotes/shared";
import type { BulkResult, CaseEscalationInfo, CaseOwnerOption } from "@/lib/crm/server/records";
import CrmRecordTable from "./CrmRecordTable";

/**
 * Escalate / Bulk Assign cards for Cases. Both list the org's OPEN cases with checkboxes:
 * - Escalate: Status → the org's "Escalated" value (and Priority → High, optional).
 * - Bulk Assign: Owner → a user or a Case queue picked from Salesforce.
 */
export default function CrmCaseActions({ isDark, mode, onChanged }: { isDark: boolean; mode: "escalate" | "assign"; onChanged?: () => void }) {
  const t = tokens(isDark);
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<(BulkResult & { name: string })[] | null>(null);
  const [reload, setReload] = useState(0);
  // Escalate
  const [info, setInfo] = useState<CaseEscalationInfo | null>(null);
  const [raisePriority, setRaisePriority] = useState(true);
  // Assign
  const [ownerQ, setOwnerQ] = useState("");
  const [owners, setOwners] = useState<CaseOwnerOption[]>([]);
  const [owner, setOwner] = useState<CaseOwnerOption | null>(null);

  useEffect(() => {
    if (mode !== "escalate") return;
    fetch("/api/crm/cases/escalate").then(async r => { const d = await r.json(); if (!r.ok) setError(d.error ?? "Couldn't read the Case picklists"); else setInfo(d); })
      .catch(() => setError("Network error — could not reach Salesforce."));
  }, [mode]);

  useEffect(() => {
    if (mode !== "assign") return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/crm/cases/assign?q=" + encodeURIComponent(ownerQ), { signal: ctl.signal })
        .then(async r => { const d = await r.json(); if (r.ok) setOwners(d.owners ?? []); else setError(d.error ?? "Couldn't search users and queues"); })
        .catch(() => {});
    }, 250);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [mode, ownerQ]);

  const run = async () => {
    setBusy(true); setError(null); setResults(null);
    const names = new Map(selected);
    const body = mode === "escalate" ? { ids: [...selected.keys()], raisePriority } : { ids: [...selected.keys()], ownerId: owner?.id };
    try {
      const res = await fetch(`/api/crm/cases/${mode}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) { setError(d.error ?? "Salesforce rejected the change"); return; }
      setResults((d.results as BulkResult[]).map(r => ({ ...r, name: names.get(r.id) ?? r.id })));
      setSelected(new Map()); setReload(n => n + 1); onChanged?.();
    } catch { setError("Network error — could not reach Salesforce."); }
    finally { setBusy(false); }
  };

  const ok = results?.filter(r => r.ok).length ?? 0;
  const n = selected.size;
  const canRun = n > 0 && !busy && (mode === "escalate" ? !!info?.escalatedStatus : !!owner);
  return (
    <PageShell>
      <div style={{ padding: "20px 24px 28px", display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 800, color: t.heading, letterSpacing: "-0.02em" }}>{mode === "escalate" ? "Escalate Cases" : "Bulk Assign Cases"}</h2>
          <p style={{ fontSize: 12, color: t.dim, marginTop: 4, maxWidth: 700 }}>
            {mode === "escalate"
              ? <>Tick the open cases to escalate. Their Status is set to <b>{info?.escalatedStatus ?? "Escalated"}</b> in Salesforce{info?.highPriority ? <> (and Priority to <b>{info.highPriority}</b> if ticked below)</> : null}.</>
              : <>Tick the open cases, pick a user or a Case queue, then Assign. The case Owner is changed in Salesforce.</>}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "flex-end", gap: 12, flexWrap: "wrap", padding: 12, border: `1px solid ${t.border}`, borderRadius: 10, background: t.surfaceAlt }}>
          {mode === "escalate" ? (
            info && !info.escalatedStatus ? (
              <span style={{ fontSize: 12, color: t.warn }}>This org&apos;s Case Status picklist has no active &quot;Escalated&quot; value — add it in Salesforce Setup (Case → Fields → Status) to use Escalate.</span>
            ) : (
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: t.body, opacity: info?.highPriority ? 1 : 0.5 }}>
                <input type="checkbox" checked={raisePriority && !!info?.highPriority} disabled={!info?.highPriority} onChange={e => setRaisePriority(e.target.checked)} />
                Also set Priority to {info?.highPriority ?? "High"}
              </label>
            )
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 280, position: "relative" }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: t.dim }}>Assign to</span>
              <input value={owner ? `${owner.name} (${owner.kind})` : ownerQ} onChange={e => { setOwner(null); setOwnerQ(e.target.value); }} placeholder="Search users and queues…" style={inputStyle(t)} />
              {!owner && owners.length > 0 && (
                <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 20, marginTop: 4, maxHeight: 240, overflowY: "auto", border: `1px solid ${t.border}`, borderRadius: 8, background: t.surface, boxShadow: "0 8px 24px rgba(0,0,0,0.2)" }}>
                  {owners.map(o => (
                    <button key={o.id} type="button" onClick={() => setOwner(o)} style={{ display: "block", width: "100%", textAlign: "left", padding: "7px 10px", cursor: "pointer", background: "transparent", border: "none" }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: t.heading }}>{o.name} <span style={{ fontWeight: 500, color: t.dim }}>· {o.kind}</span></div>
                      {o.sub && <div style={{ fontSize: 10.5, color: t.dim }}>{o.sub}</div>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <PrimaryButton isDark={isDark} icon={mode === "escalate" ? "alert" : "user"} onClick={run} disabled={!canRun}
            label={busy ? (mode === "escalate" ? "Escalating…" : "Assigning…") : `${mode === "escalate" ? "Escalate" : "Assign"} ${n || ""} case${n === 1 ? "" : "s"}`.replace("  ", " ")} />
          <span style={{ fontSize: 11.5, color: t.dim }}>{n ? `${n} selected` : "Nothing selected yet"}</span>
        </div>

        {error && <div style={{ fontSize: 12, color: t.error }}>{error}</div>}
        {results && (
          <div style={{ border: `1px solid ${t.border}`, borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 4, background: t.surface }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: ok === results.length ? "#00C875" : t.warn }}>{ok} of {results.length} case{results.length === 1 ? "" : "s"} {mode === "escalate" ? "escalated" : "assigned"} in Salesforce</div>
            {results.filter(r => !r.ok).map(r => <div key={r.id} style={{ fontSize: 12, color: t.error }}><b>{r.name}</b>: {r.error}</div>)}
          </div>
        )}

        <CrmRecordTable isDark={isDark} object="cases" filter="open" selectable reloadKey={reload}
          selected={new Set(selected.keys())}
          onToggle={row => setSelected(prev => { const m = new Map(prev); if (m.has(row.id)) m.delete(row.id); else m.set(row.id, row.name); return m; })}
          onToggleAll={(rows, on) => setSelected(prev => { const m = new Map(prev); for (const r of rows) { if (on) m.set(r.id, r.name); else m.delete(r.id); } return m; })}
          canSelect={row => mode === "assign" || !/escalated/i.test(String(row.cells.status ?? ""))}
          emptyHint="No open cases match." />
      </div>
    </PageShell>
  );
}
