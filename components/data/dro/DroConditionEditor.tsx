"use client";

import { tokens, inputStyle, GhostButton } from "@/components/data/quotes/shared";
import { CONDITION_ACTIONS, describeCondition, type BlueprintCondition, type BlueprintConditionRule } from "@/lib/dro/blueprint";

/**
 * "Runs only when …" editor for a DRO step — plain rules (the product / the order action, is / is not, joined by and / or). The app turns
 * them into Salesforce's ExecuteOnConditionData; nobody types JSON. Used by the Plan Builder (new steps) and Step conditions (existing).
 */
export default function ConditionEditor({ isDark, value, onChange, productsListId, label }: {
  isDark: boolean; value: BlueprintCondition | null | undefined; onChange: (c: BlueprintCondition | null) => void; productsListId?: string; label: string;
}) {
  const t = tokens(isDark);
  const small = { ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "0 1 auto" } as const;
  const c = value;
  const set = (fn: (x: BlueprintCondition) => BlueprintCondition | null) => {
    const cur = c ?? { logic: "AND" as const, rules: [] };
    onChange(fn({ ...cur, rules: cur.rules.map(r => ({ ...r })) }));
  };
  const setRule = (j: number, patch: Partial<BlueprintConditionRule>) => set(x => { x.rules[j] = { ...x.rules[j], ...patch }; return x; });
  if (!c) return <div><GhostButton isDark={isDark} label="Add condition (run only when…)" icon="plus" onClick={() => onChange({ logic: "AND", rules: [{ field: "product", operator: "Equals", value: "" }] })} /></div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontSize: 11.5, color: t.body }}><b>Runs only when</b> {describeCondition(c) ?? "…"} <span style={{ color: t.dim }}>— otherwise Salesforce skips this step (a skipped step doesn&apos;t block the steps after it).</span></span>
      {c.rules.map((r, j) => (
        <div key={j} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, color: t.dim, width: 34 }}>{j === 0 ? "when" : c.logic === "OR" ? "or" : "and"}</span>
          <select aria-label={`${label} rule ${j + 1} field`} value={r.field} onChange={e => setRule(j, { field: e.target.value as BlueprintConditionRule["field"], value: "" })} style={small}>
            <option value="product">the product</option><option value="action">the order action</option>
          </select>
          <select aria-label={`${label} rule ${j + 1} operator`} value={r.operator} onChange={e => setRule(j, { operator: e.target.value as BlueprintConditionRule["operator"] })} style={small}>
            <option value="Equals">is</option><option value="NotEquals">is not</option>
          </select>
          {r.field === "action"
            ? <select aria-label={`${label} rule ${j + 1} action`} value={r.value} onChange={e => setRule(j, { value: e.target.value })} style={small}>
                <option value="">—</option>{CONDITION_ACTIONS.map(a => <option key={a} value={a}>{a}</option>)}
              </select>
            : <input aria-label={`${label} rule ${j + 1} product`} list={productsListId} value={r.value} placeholder="Product name (the fulfillment product on the order line)" onChange={e => setRule(j, { value: e.target.value })} style={{ ...inputStyle(t), padding: "6px 8px", width: "auto", flex: "1 1 220px", minWidth: 160 }} />}
          <GhostButton isDark={isDark} label="Remove rule" icon="trash" danger onClick={() => set(x => { x.rules.splice(j, 1); return x.rules.length ? x : null; })} />
        </div>
      ))}
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <GhostButton isDark={isDark} label="Add rule" icon="plus" onClick={() => set(x => { x.rules.push({ field: "action", operator: "Equals", value: "" }); return x; })} />
        {c.rules.length > 1 && (
          <select aria-label={`${label} logic`} value={c.logic ?? "AND"} onChange={e => set(x => ({ ...x, logic: e.target.value as "AND" | "OR" }))} style={small}>
            <option value="AND">all rules must match (and)</option><option value="OR">any rule may match (or)</option>
          </select>
        )}
        <GhostButton isDark={isDark} label="Remove condition" icon="trash" danger onClick={() => onChange(null)} />
      </div>
    </div>
  );
}
