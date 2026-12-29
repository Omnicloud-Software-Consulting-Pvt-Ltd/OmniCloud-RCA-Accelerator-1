import type { BlueprintFalloutRule, BlueprintIssue, BlueprintJeopardyRule } from "@/lib/dro/blueprint";
import type { FalloutRuleLike, JeopardyRuleLike } from "@/lib/dro/orchestration";

type Named = { name: string | null };
const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();

/**
 * Blueprint fallout / jeopardy rules that repeat a rule ALREADY in the org (p15 2026-11-26: the builder happily validated a second
 * DROOrderFulfillmentServiceErrorCodeSTG / 503 fallout rule next to 000000007). Fallout: same step type + error code + integration /
 * flow → two rows of the FulfillmentFalloutRules decision table match the same failure and Salesforce applies only one — an ERROR
 * (edit the existing rule instead). Jeopardy: same step type + integration / flow → the duplicate's timing is ambiguous — a WARNING.
 * `integrationIds` maps the blueprint's integration names to IntegrationProviderDef Ids (resolved by the builder).
 */
export function duplicateRuleIssues(
  bp: { falloutRules: BlueprintFalloutRule[]; jeopardyRules: BlueprintJeopardyRule[] },
  integrationIds: Record<string, string>,
  existing: { fallout: (FalloutRuleLike & Named)[]; jeopardy: (JeopardyRuleLike & Named)[] },
): BlueprintIssue[] {
  const issues: BlueprintIssue[] = [];
  const integ = (name: string | null | undefined) => (name ? integrationIds[name.trim()] ?? null : null);
  bp.falloutRules.forEach((r, i) => {
    const id = integ(r.integrationDefinition);
    if (r.integrationDefinition && !id) return; // unresolved — the builder already reports it
    const dup = existing.fallout.find(e => norm(e.stepType) === norm(r.stepType) && norm(e.errorCode) === norm(r.errorCode)
      && (e.integrationDefinitionId ?? null) === id && norm(e.flowDefinitionName) === norm(r.flowDefinitionName));
    if (dup) issues.push({ path: `falloutRules.${i}`, severity: "error", message: `Fallout rule ${dup.name ?? ""} already handles ${r.stepType}${r.errorCode ? ` error ${r.errorCode}` : ""}${r.integrationDefinition ? ` on ${r.integrationDefinition}` : ""} — a second rule for the same failure conflicts. Remove this row and edit the existing rule on Fallout Rules instead.`.replace("rule  already", "rule already") });
  });
  bp.jeopardyRules.forEach((r, i) => {
    const id = integ(r.integrationDefinition);
    if (r.integrationDefinition && !id) return;
    const dup = existing.jeopardy.find(e => norm(e.stepType) === norm(r.stepType) && (e.integrationDefinitionId ?? null) === id && norm(e.flowDefinition) === norm(r.flowDefinition));
    if (dup) issues.push({ path: `jeopardyRules.${i}`, severity: "warning", message: `Jeopardy rule ${dup.name ?? ""} already times ${r.stepType} steps${r.integrationDefinition ? ` on ${r.integrationDefinition}` : ""} — two rules for the same steps make the timing ambiguous. Prefer editing the existing rule on Jeopardy Rules.`.replace("rule  already", "rule already") });
  });
  return issues;
}
