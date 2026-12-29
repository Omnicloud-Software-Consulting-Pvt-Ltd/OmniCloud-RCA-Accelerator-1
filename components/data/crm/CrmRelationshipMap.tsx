"use client";

import { useEffect, useState } from "react";
import { Ic } from "@/components/data/dashboardShell";
import { tokens, PageShell, GhostButton, Spinner } from "@/components/data/quotes/shared";
import { LookupInput } from "@/components/data/crm/CrmFieldInputs";
import type { RelationshipMap, RelationshipItem } from "@/lib/crm/server/records";
import { salesforceUrl } from "./CrmRecordTable";

const NODE_COLOR: Record<string, string> = { Account: "#1E90FF", Contact: "#00C875", Opportunity: "#F59E0B", Quote: "#8B5CF6", Order: "#0EA5E9", Case: "#E84444" };

/**
 * Relationship Map for an Account or a Contact: the record in the middle, every related group around it (parent/child accounts,
 * contacts, opportunities, quotes, orders, cases — or a contact's account, manager, direct reports, opportunity roles, cases,
 * colleagues), each read live from Salesforce. Clicking a related Account/Contact re-centres the map on it.
 */
export default function CrmRelationshipMap({ isDark, object, initialId, onBack }: {
  isDark: boolean; object: "accounts" | "contacts"; initialId?: string | null; onBack?: () => void;
}) {
  const t = tokens(isDark);
  const [stack, setStack] = useState<{ object: "accounts" | "contacts"; id: string }[]>(initialId ? [{ object, id: initialId }] : []);
  const [search, setSearch] = useState("");
  // The map/error belong to the record they were loaded for (key); while the current key differs, it's loading.
  const [loaded, setLoaded] = useState<{ key: string; map: RelationshipMap | null; error: string | null } | null>(null);
  const current = stack[stack.length - 1] ?? null;
  const key = current ? `${current.object}/${current.id}` : "";
  const loading = !!current && loaded?.key !== key;
  const map = loaded?.key === key ? loaded.map : null;
  const error = loaded?.key === key ? loaded.error : null;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    fetch(`/api/crm/${key.split("/")[0]}/relationships/${key.split("/")[1]}`)
      .then(async r => { const d = await r.json(); if (!cancelled) setLoaded(r.ok ? { key, map: d, error: null } : { key, map: null, error: d.error ?? "Couldn't load the relationships" }); })
      .catch(() => { if (!cancelled) setLoaded({ key, map: null, error: "Network error — could not reach Salesforce." }); });
    return () => { cancelled = true; };
  }, [key]);

  const open = (it: RelationshipItem) => {
    if (it.mappable && (it.sobject === "Account" || it.sobject === "Contact")) { setStack(s => [...s, { object: it.sobject === "Account" ? "accounts" : "contacts", id: it.id }]); return; }
    const url = salesforceUrl(it.sobject, it.id);
    if (url) window.open(url, "_blank", "noopener");
  };
  const lookup = object === "accounts" ? "Account" : "Contact";

  const node = (it: RelationshipItem, big = false) => {
    const c = NODE_COLOR[it.sobject] ?? t.accent;
    return (
      <button type="button" onClick={() => !big && open(it)} title={big ? undefined : it.mappable ? "Show this record's map" : "Open in Salesforce"}
        style={{ textAlign: "left", width: "100%", cursor: big ? "default" : "pointer", borderRadius: big ? 14 : 9, padding: big ? "14px 18px" : "8px 10px",
          background: isDark ? `${c}14` : `${c}12`, border: `1px solid ${c}${big ? "70" : "40"}`, boxShadow: big ? `0 0 0 4px ${c}14` : "none" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: big ? 15 : 12.5, fontWeight: 700, color: t.heading }}>
          <span style={{ width: big ? 10 : 7, height: big ? 10 : 7, borderRadius: 99, background: c, flexShrink: 0 }} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.name || "—"}</span>
          {!big && it.mappable && <span style={{ marginLeft: "auto", color: t.dim, display: "flex" }}><Ic n="git-branch" s={11} /></span>}
        </div>
        {(it.sub || big) && <div style={{ fontSize: big ? 12 : 11, color: t.dim, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{big ? `${it.sobject}${it.sub ? " · " + it.sub : ""}` : it.sub}</div>}
      </button>
    );
  };

  return (
    <PageShell>
      <div style={{ padding: "20px 24px 28px", display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: t.heading, letterSpacing: "-0.02em" }}>Relationship Map</h2>
            <p style={{ fontSize: 12, color: t.dim, marginTop: 4, maxWidth: 680 }}>
              Pick {object === "accounts" ? "an account" : "a contact"} to see everything linked to it in Salesforce. Click a linked account or contact to move the map to it; other records open in Salesforce.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {stack.length > 1 && <GhostButton isDark={isDark} label="Previous record" icon="arrow-left" onClick={() => setStack(s => s.slice(0, -1))} />}
            {onBack && <GhostButton isDark={isDark} label="Back" icon="arrow-left" onClick={onBack} />}
          </div>
        </div>

        <div style={{ maxWidth: 420 }}>
          <LookupInput isDark={isDark} value={search} pickedId=""
            field={{ id: "mapRecord", label: `Find ${object === "accounts" ? "an account" : "a contact"}`, type: "text", lookup, placeholder: `Search ${object}…` }}
            onType={setSearch} onPick={r => { if (r) { setStack([{ object, id: r.id }]); setSearch(""); } }} />
        </div>

        {loading && <div style={{ padding: 30, display: "flex", justifyContent: "center" }}><Spinner isDark={isDark} /></div>}
        {error && <div style={{ fontSize: 12, color: t.error }}>{error}</div>}
        {!current && !loading && <div style={{ fontSize: 12.5, color: t.dim }}>No record picked yet.</div>}

        {map && !loading && current && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
            <div style={{ width: "min(420px, 100%)" }}>{node(map.center, true)}</div>
            <div style={{ width: 2, height: 22, background: t.borderBright }} />
            <div style={{ width: "100%", borderTop: `2px solid ${t.borderBright}` }} />
            <div style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 14 }}>
              {map.groups.map(g => {
                const c = NODE_COLOR[g.sobject] ?? t.accent;
                return (
                  <div key={g.key} style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>
                    <div style={{ alignSelf: "center", width: 2, height: 16, background: t.borderBright }} />
                    <div style={{ border: `1px solid ${t.border}`, borderRadius: 12, background: t.surface, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700, color: c, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                        <Ic n={g.icon} s={13} />{g.label}
                        <span style={{ marginLeft: "auto", color: t.dim, fontWeight: 600 }}>{g.total}</span>
                      </div>
                      {g.error && <div style={{ fontSize: 11, color: t.warn }}>Couldn&apos;t read: {g.error}</div>}
                      {!g.error && !g.items.length && <div style={{ fontSize: 11.5, color: t.dim }}>None</div>}
                      {g.items.map(it => <div key={g.key + it.id}>{node(it)}</div>)}
                      {g.total > g.items.length && <div style={{ fontSize: 11, color: t.dim }}>+ {g.total - g.items.length} more in Salesforce</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </PageShell>
  );
}
