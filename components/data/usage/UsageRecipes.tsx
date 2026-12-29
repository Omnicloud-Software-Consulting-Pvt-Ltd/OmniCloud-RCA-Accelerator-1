"use client";

import { useState } from "react";
import { Ic } from "@/components/data/dashboardShell";
import { tokens } from "@/components/data/quotes/shared";
import { USAGE_RECIPES } from "@/lib/usage/recipes";

/**
 * "Usage product examples" — the linked recipes (lib/usage/recipes.ts) as a step-by-step panel on Configure Usage Product. Each step
 * says where to go in the app, the prompt to paste (with Copy), what to check and which earlier record it uses. Static content.
 */
export default function UsageRecipes({ isDark, defaultOpen = false }: { isDark: boolean; defaultOpen?: boolean }) {
  const t = tokens(isDark);
  const [open, setOpen] = useState(defaultOpen);
  const [active, setActive] = useState(USAGE_RECIPES[0].id);
  const [copied, setCopied] = useState<string | null>(null);
  const recipe = USAGE_RECIPES.find(r => r.id === active) ?? USAGE_RECIPES[0];

  const copy = (key: string, text: string) => {
    try { void navigator.clipboard?.writeText(text); } catch { /* clipboard unavailable — the text is selectable */ }
    setCopied(key); setTimeout(() => setCopied(c => (c === key ? null : c)), 1500);
  };
  const small = { fontSize: 11.5, color: t.dim, margin: "4px 0 0", lineHeight: 1.45 } as const;

  return (
    <div style={{ borderRadius: 14, border: `1px solid ${t.border}`, background: t.surface, overflow: "hidden" }}>
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: "transparent", border: "none", cursor: "pointer", textAlign: "left" }}>
        <div style={{ width: 26, height: 26, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", background: `${t.accent}18`, border: `1px solid ${t.accent}30`, color: t.accent, flexShrink: 0 }}>
          <Ic n="book-open" s={14} />
        </div>
        <span style={{ flex: 1 }}>
          <span style={{ display: "block", fontSize: 12.5, fontWeight: 800, color: t.heading }}>Usage product examples — step-by-step prompts</span>
          <span style={{ display: "block", fontSize: 11.5, color: t.dim }}>Anchor usage product, step by step: units → resource → policies → product → price → rates → activate → quote</span>
        </span>
        <span style={{ color: t.dim }}><Ic n={open ? "chevron-down" : "chevron-right"} s={14} /></span>
      </button>

      {open && (
        <div style={{ padding: "0 14px 14px" }}>
          <div role="tablist" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
            {USAGE_RECIPES.map(r => (
              <button key={r.id} role="tab" aria-selected={r.id === active} type="button" onClick={() => setActive(r.id)}
                style={{ fontSize: 11.5, fontWeight: 700, padding: "5px 11px", borderRadius: 999, cursor: "pointer", border: `1px solid ${r.id === active ? t.accent : t.border}`, background: r.id === active ? `${t.accent}18` : t.surfaceAlt, color: r.id === active ? t.accent : t.body }}>
                Example {r.letter} · {r.modelLabel}
              </button>
            ))}
          </div>

          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: t.heading }}>Example {recipe.letter}: {recipe.title}</div>
            <p style={{ fontSize: 12.5, color: t.body, margin: "4px 0 0" }}>{recipe.summary}</p>
            <p style={small}><b>When to use {recipe.modelLabel}:</b> {recipe.whenToUse}</p>
            {recipe.dependsOn && <p style={{ ...small, color: t.warn }}><b>Do first:</b> {recipe.dependsOn}</p>}
          </div>

          <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
            {recipe.steps.map((s, i) => {
              const key = `${recipe.id}-${i}`;
              return (
                <li key={key} style={{ borderRadius: 12, border: `1px solid ${t.border}`, background: t.surfaceAlt, padding: "10px 12px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ width: 22, height: 22, borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 800, color: t.accent, border: `1px solid ${t.accent}55`, flexShrink: 0 }}>{i + 1}</span>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: t.heading }}>{s.where}</span>
                  </div>
                  {s.skipIf && <p style={{ ...small, color: t.warn }}>Skip if: {s.skipIf}</p>}
                  {s.uses?.length ? <p style={small}><b>Uses:</b> {s.uses.join(" · ")}</p> : null}
                  {s.prompt && (
                    <div style={{ marginTop: 8, position: "relative", borderRadius: 10, border: `1px solid ${t.border}`, background: t.surface, padding: "8px 10px 8px 10px" }}>
                      <p style={{ fontSize: 12, color: t.body, margin: 0, whiteSpace: "pre-wrap", paddingRight: 64 }}>{s.prompt}</p>
                      <button type="button" onClick={() => copy(key, s.prompt!)} title="Copy prompt"
                        style={{ position: "absolute", top: 6, right: 6, fontSize: 11, fontWeight: 700, padding: "3px 8px", borderRadius: 8, border: `1px solid ${t.border}`, background: t.surfaceAlt, color: copied === key ? t.accent : t.body, cursor: "pointer" }}>
                        {copied === key ? "Copied" : "Copy"}
                      </button>
                    </div>
                  )}
                  {s.actions?.length ? <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>{s.actions.map(a => <li key={a} style={{ fontSize: 12, color: t.body, lineHeight: 1.5 }}>{a}</li>)}</ul> : null}
                  {s.checks?.length ? <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{s.checks.map(c => <li key={c} style={{ fontSize: 11.5, color: t.dim, lineHeight: 1.45 }}>Check: {c}</li>)}</ul> : null}
                </li>
              );
            })}
          </ol>

          <div style={{ marginTop: 12, borderRadius: 12, border: `1px solid ${t.accent}40`, background: `${t.accent}0d`, padding: "10px 12px" }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: t.heading }}>Expected in Salesforce (quote line → Manage Usage Resources)</div>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{recipe.expected.map(e => <li key={e} style={{ fontSize: 12, color: t.body }}>{e}</li>)}</ul>
          </div>
        </div>
      )}
    </div>
  );
}
