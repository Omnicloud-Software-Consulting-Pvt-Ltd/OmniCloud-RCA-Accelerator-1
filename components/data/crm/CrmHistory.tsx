"use client";

import { useState } from "react";
import { tokens, PageShell, GhostButton } from "@/components/data/quotes/shared";
import { CRM_OBJECTS, type CrmObjectMeta } from "@/lib/crm/objects";
import CrmRecordTable, { salesforceUrl, SOBJECT_OF, type CrmTableObject } from "./CrmRecordTable";
import CrmRecordEditor from "./CrmRecordEditor";
import CrmRelationshipMap from "./CrmRelationshipMap";

/**
 * History card (Leads / Accounts / Contacts / Opportunities / Cases): every record of the object in the connected org, newest
 * first, searchable. Edit opens the record in the Edit form; Accounts and Contacts also open their Relationship Map.
 */
export default function CrmHistory({ isDark, object, meta, onChanged }: {
  isDark: boolean; object: CrmTableObject; meta: CrmObjectMeta | null; onChanged?: () => void;
}) {
  const t = tokens(isDark);
  const spec = CRM_OBJECTS[object];
  const [editing, setEditing] = useState<string | null>(null);
  const [mapping, setMapping] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const plural = spec.singular === "Opportunity" ? "Opportunities" : spec.singular + "s";

  if (editing) {
    return (
      <CrmRecordEditor isDark={isDark} object={object} id={editing} meta={meta}
        onClose={() => setEditing(null)} onSaved={() => { setReload(n => n + 1); onChanged?.(); }} />
    );
  }
  if (mapping && (object === "accounts" || object === "contacts")) {
    return <CrmRelationshipMap isDark={isDark} object={object} initialId={mapping} onBack={() => setMapping(null)} />;
  }

  return (
    <PageShell>
      <div style={{ padding: "20px 24px 28px", display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 800, color: t.heading, letterSpacing: "-0.02em" }}>{spec.singular} History</h2>
          <p style={{ fontSize: 12, color: t.dim, marginTop: 4, maxWidth: 680 }}>
            Every {spec.singular.toLowerCase()} in your connected Salesforce org, newest first. Click <b>Edit</b> to change a record — the changes are saved straight to Salesforce.
          </p>
        </div>
        <CrmRecordTable isDark={isDark} object={object} reloadKey={reload}
          emptyHint={`No ${plural.toLowerCase()} match. Create one from the ${plural} dashboard.`}
          rowActions={row => {
            const url = salesforceUrl(SOBJECT_OF[object], row.id);
            return (
              <div style={{ display: "inline-flex", gap: 6 }}>
                <GhostButton isDark={isDark} label={row.converted ? "View" : "Edit"} icon={row.converted ? "eye" : "edit"} onClick={() => setEditing(row.id)} />
                {(object === "accounts" || object === "contacts") && <GhostButton isDark={isDark} label="Map" icon="link" onClick={() => setMapping(row.id)} />}
                {url && <GhostButton isDark={isDark} label="Salesforce" icon="external-link" onClick={() => window.open(url, "_blank", "noopener")} />}
              </div>
            );
          }} />
      </div>
    </PageShell>
  );
}
