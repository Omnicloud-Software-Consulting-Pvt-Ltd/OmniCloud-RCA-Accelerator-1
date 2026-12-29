"use client";

import { useState, type ReactNode } from "react";
import { Ic } from "../shared";
import { RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, recordFormColors } from "@/components/forms/RecordForm";
import ConfigureFlow from "./ConfigureFlow";
import ProceduresPanel from "./ProceduresPanel";
import { useAbpcApi } from "./apiBase";

type Tab = "create" | "procedures";

/**
 * Attribute-Based Pricing Procedure Combination. Separate from the existing Attribute-Based Pricing Procedure
 * (/pricing-rules/create/attribute-based), which is left untouched. Laid out with the shared Record Form kit: the
 * header (Cancel · title · tabs), the create screen in the centred form column, and a footer Back button. Quote lines are
 * priced from the Quotes module, not here. The create flow draws this frame itself (via `frame`) so its Preview Record and
 * Record Created screens can replace the whole frame, like the Core CRM create flow.
 */
export default function AttributeCombinationWorkspace({ isDark, onBack, banner }: { isDark: boolean; onBack: () => void; /** Optional strip under the header (e.g. the reusable procedure status). */ banner?: ReactNode }) {
  const { title } = useAbpcApi();
  const c = recordFormColors(isDark);
  const [tab, setTab] = useState<Tab>("create");
  const [procedureId, setProcedureId] = useState<string | null>(null);
  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: "create", label: "Create Pricing Procedure", icon: "zap" },
    { id: "procedures", label: "Saved Procedures", icon: "layers" },
  ];
  const frame = (body: ReactNode) => (
    <RecordFormShell
      header={
        <>
          <RecordFormHeader isDark={isDark} icon="sliders" title={title} subtitle="Describe the product and how its attribute values change the price"
            onCancel={onBack} cancelLabel="Pricing Rules" />
          {banner}
          <div className="flex gap-1.5 flex-wrap px-6 py-2 shrink-0" style={{ borderBottom: c.barBorder }}>
            {tabs.map(x => {
              const on = tab === x.id;
              return (
                <button key={x.id} type="button" onClick={() => setTab(x.id)} className="flex items-center gap-1.5 text-[11.5px] font-semibold px-3 py-1.5 rounded-lg cursor-pointer" style={{
                  color: on ? (isDark ? "#00D4FF" : "#0047AB") : c.dim,
                  background: on ? (isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.10)") : "transparent",
                  border: on ? (isDark ? "1px solid rgba(0,212,255,0.22)" : "1px solid rgba(0,71,171,0.25)") : "1px solid transparent",
                }}><Ic n={x.icon} s={12} /> {x.label}</button>
              );
            })}
          </div>
        </>
      }
      footer={<RecordFormFooter isDark={isDark} onCancel={onBack} cancelLabel="Back" />}
    >
      {/* Keeps the create flow's form mounted while Saved Procedures is open. */}
      <div className="flex-1 min-h-0 flex flex-col" style={{ display: tab === "create" ? "flex" : "none" }}>
        <RecordFormBody>{body}</RecordFormBody>
      </div>
      {tab === "procedures" && (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <ProceduresPanel isDark={isDark} selectedId={procedureId} onSelect={setProcedureId} />
        </div>
      )}
    </RecordFormShell>
  );
  // ConfigureFlow stays mounted at the root (its state survives tab switches and the preview/created screens).
  return <ConfigureFlow isDark={isDark} frame={frame} onReturn={onBack} onOpenProcedure={id => { setProcedureId(id); setTab("procedures"); }} />;
}
