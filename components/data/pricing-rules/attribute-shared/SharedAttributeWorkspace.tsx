"use client";

import { useEffect, useState } from "react";
import { tokens, Ic, Spinner } from "../shared";
import AttributeCombinationWorkspace from "../attribute-combination/AttributeCombinationWorkspace";
import { AbpcApiProvider, SHARED_API } from "../attribute-combination/apiBase";
import { api } from "../attribute-combination/ui";
import type { SharedProcedureState } from "@/lib/pricing-rules/attribute-shared/server/sharedProcedure";
import { recordFormColors } from "@/components/forms/RecordForm";

/**
 * Reusable Attribute Based Pricing: the same prompt-driven create flow and saved procedures as the Combination card (its screens,
 * pointed at this card's API), but every product uses ONE reusable Salesforce pricing procedure with no product filter.
 * The Combination card is unchanged.
 */
export default function SharedAttributeWorkspace({ isDark, onBack }: { isDark: boolean; onBack: () => void }) {
  return (
    <AbpcApiProvider value={SHARED_API}>
      <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <div style={{ flex: 1, minHeight: 0 }}><AttributeCombinationWorkspace isDark={isDark} onBack={onBack} banner={<SharedStatus isDark={isDark} />} /></div>
      </div>
    </AbpcApiProvider>
  );
}

function SharedStatus({ isDark }: { isDark: boolean }) {
  const t = tokens(isDark);
  const c = recordFormColors(isDark);
  const [state, setState] = useState<SharedProcedureState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api<SharedProcedureState>(`${SHARED_API.base}/shared-procedure`)
      .then(s => { if (!cancelled) setState(s); })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "8px 24px", borderBottom: c.barBorder, background: c.stripBg, fontSize: 12, color: c.text, flexShrink: 0 }}>
      <span style={{ color: c.sectionIcon, display: "inline-flex" }}><Ic n="layers" s={13} /></span>
      <b style={{ color: c.heading }}>One pricing procedure for every product.</b>
      {error ? <span style={{ color: t.warn }}>Couldn&apos;t read it from Salesforce: {error}</span>
        : !state ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center", color: t.dim }}><Spinner isDark={isDark} size={12} /> Checking Salesforce…</span>
        : state.activeVersion ? (
          <span>
            {state.label} is in Salesforce (version {state.activeVersion.number}, active) and is reused for each product.{" "}
            {state.url && <a href={state.url} target="_blank" rel="noopener noreferrer" style={{ color: t.accent, fontWeight: 600 }}>Open in Salesforce ↗</a>}
          </span>
        ) : (
          <span>{state.label} isn&apos;t in Salesforce yet. It&apos;s created the first time you choose Create in Salesforce for a product, then reused.</span>
        )}
    </div>
  );
}
