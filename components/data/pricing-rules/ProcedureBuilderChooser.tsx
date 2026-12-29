"use client";

import { useRouter } from "next/navigation";
import { Ic, tokens } from "./shared";
import { PROCEDURE_BUILDERS } from "./procedureBuilders";

/** The pricing-rules Ic helper has no "wand" glyph; the dashboard shell does. */
const chooserIcon = (icon: string) => (icon === "wand" ? "zap" : icon);

/**
 * "Create Pricing Rule": lists every pricing procedure builder the app has (the same list as the dashboard cards).
 * Picking one opens that builder's own workspace; nothing is created here.
 */
export default function ProcedureBuilderChooser({ isDark }: { isDark: boolean }) {
  const router = useRouter();
  const t = tokens(isDark);
  return (
    <div style={{ padding: 20, overflowY: "auto", height: "100%" }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: t.heading, marginBottom: 4 }}>Choose a pricing procedure to create</div>
      <div style={{ fontSize: 12.5, color: t.dim, marginBottom: 16 }}>Each option opens its own builder. Nothing is created in Salesforce until you review and confirm there.</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 14 }}>
        {PROCEDURE_BUILDERS.map(b => (
          <button
            key={b.id}
            type="button"
            onClick={() => router.push(b.route)}
            style={{ textAlign: "left", padding: 16, borderRadius: 14, border: `1px solid ${t.border}`, background: t.surface, cursor: "pointer", display: "flex", flexDirection: "column", gap: 8 }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", color: t.accent }}>
              <Ic n={chooserIcon(b.icon)} s={18} />
              {b.badge && <span style={{ fontSize: 10.5, fontWeight: 700, padding: "2px 8px", borderRadius: 999, border: `1px solid ${t.borderBright}`, color: t.accent }}>{b.badge}</span>}
            </div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: t.heading }}>{b.title}</div>
            <div style={{ fontSize: 12, lineHeight: 1.5, color: t.body }}>{b.desc}</div>
            <div style={{ marginTop: "auto", display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: t.accent }}>
              Open <Ic n="arrow-right" s={13} />
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
