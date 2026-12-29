"use client";

import { RecordFormHeader, RecordGhostButton, recordFormColors } from "@/components/forms/RecordForm";
import BulkPolicyAssignment from "@/components/data/policy-assignment/BulkPolicyAssignment";
import { BULK_ASSIGNMENT_TITLE } from "@/lib/policyAssignment/navigation";
import { POLICY_KIND_LABELS, type PolicyKind } from "@/lib/policyAssignment/types";

/**
 * Dedicated Bulk Product Assignment page (Billing Policies / Tax Policies). Rendered as a view of the Billing or Taxes workspace,
 * which supplies breadcrumbs, Back and URL restore; the "About this module" intro above it comes from the /data page. The
 * workflow itself is the shared BulkPolicyAssignment component — nothing here re-implements assignment logic.
 * Layout: the shared Record Form header + sections (components/forms/RecordForm).
 */
export default function BulkAssignmentPage({ isDark, kind, onBackToPolicies, onAssigned, onSingleAssign }: {
  isDark: boolean;
  kind: PolicyKind;
  onBackToPolicies: () => void;
  onAssigned?: () => void;
  /** Billing only: the existing single-product assignment flow. */
  onSingleAssign?: () => void;
}) {
  const L = POLICY_KIND_LABELS[kind];
  const c = recordFormColors(isDark);
  return (
    <div className="flex-1 min-h-0 overflow-y-auto" style={{ padding: 18 }}>
      <div style={{ maxWidth: 1000, margin: "0 auto", display: "flex", flexDirection: "column", gap: 24 }}>
        <div className="rounded-xl overflow-hidden" style={{ background: c.cardBg, border: c.cardBorder }}>
          <RecordFormHeader isDark={isDark} icon="layers" title={BULK_ASSIGNMENT_TITLE[kind]} onCancel={onBackToPolicies} cancelLabel={`Back to ${L.policies}`}
            subtitle={<>Assign one {L.policy} to many products. Only products without a {L.policy} are listed (their {kind === "billing" ? "Tax" : "Billing"} Policy is ignored),
              existing assignments are never overwritten, and each product&apos;s {kind === "tax" ? "Tax Treatment Item is created or reused" : "shared Billing Treatment Item is verified"} as part of the assignment.</>}
            badges={onSingleAssign ? <span className="ml-2"><RecordGhostButton isDark={isDark} small label="Assign to One Product" icon="link" onClick={onSingleAssign} /></span> : undefined} />
        </div>
        <BulkPolicyAssignment isDark={isDark} kind={kind} onAssigned={onAssigned} />
      </div>
    </div>
  );
}
