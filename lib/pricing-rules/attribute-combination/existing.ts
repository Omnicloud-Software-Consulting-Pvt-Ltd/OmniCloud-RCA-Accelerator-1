/**
 * Compares requested rules with a saved procedure's rules, then merges them only as the user decides.
 * Nothing existing is ever overwritten by default: a requested rule that hits an existing rule's exact conditions
 * starts as "keep existing" unless the prompt explicitly asked to change it (an update), and even then the user
 * confirms on the review screen.
 */
import { adjustmentText, conditionSignature, expressionText, sameAdjustment } from "./expression";
import type { ChangeSummary, RuleSpec } from "./types";

export type RequestedClass = "new" | "update" | "unchanged" | "conflict";
export type RowDecision = "apply" | "skip";

export interface RequestedRule extends RuleSpec { action: "set" | "update" }

export interface RuleDiffRow {
  requested: RequestedRule;
  classification: RequestedClass;
  existing: RuleSpec | null;
  /** Existing rules whose conditions overlap this one (they share an attribute value) without being identical. */
  overlaps: string[];
  defaultDecision: RowDecision;
  note: string;
}

export interface ConfigDiff {
  rows: RuleDiffRow[];
  /** Existing rules the request doesn't touch. These are always kept. */
  retained: RuleSpec[];
}

function attrKeys(r: RuleSpec): Set<string> {
  const s = new Set<string>();
  for (const c of r.conditions) if (c.kind === "attribute") for (const v of c.values) s.add(`${c.attributeName.toLowerCase()}=${v.toLowerCase()}`);
  return s;
}

export function diffRules(existing: RuleSpec[], requested: RequestedRule[]): ConfigDiff {
  const bySig = new Map(existing.map(r => [conditionSignature(r.logic, r.conditions), r]));
  const touched = new Set<string>();
  const rows: RuleDiffRow[] = requested.map(req => {
    const match = bySig.get(conditionSignature(req.logic, req.conditions)) ?? null;
    const keys = attrKeys(req);
    const overlaps = existing.filter(e => e !== match && [...attrKeys(e)].some(k => keys.has(k))).map(e => e.label);
    if (!match) {
      return {
        requested: req, classification: "new", existing: null, overlaps, defaultDecision: "apply",
        note: req.action === "update" ? "You asked to change this rule, but no existing rule has these exact conditions. It will be added as a new rule." : "New rule.",
      };
    }
    touched.add(match.id);
    if (sameAdjustment(match.adjustment, req.adjustment)) {
      return { requested: req, classification: "unchanged", existing: match, overlaps, defaultDecision: "skip", note: "Already configured with the same adjustment." };
    }
    const change = `${adjustmentText(match.adjustment)} → ${adjustmentText(req.adjustment)}`;
    if (req.action === "update") {
      return { requested: req, classification: "update", existing: match, overlaps, defaultDecision: "apply", note: `Update ${change}.` };
    }
    return { requested: req, classification: "conflict", existing: match, overlaps, defaultDecision: "skip", note: `Conflicts with the existing rule (${change}). The existing rule is kept unless you choose to replace it.` };
  });
  return { rows, retained: existing.filter(e => !touched.has(e.id)) };
}

/** Builds the next version's rules from the existing rules plus the decisions the user confirmed. */
export function mergeRules(existing: RuleSpec[], diff: ConfigDiff, decisions: Record<string, RowDecision>, removeIds: string[] = []): { rules: RuleSpec[]; changeSummary: ChangeSummary } {
  const summary: ChangeSummary = { added: [], updated: [], retained: [], removed: [], conflictsResolved: [] };
  const remove = new Set(removeIds);
  const rules = existing.filter(r => {
    if (remove.has(r.id)) { summary.removed.push(r.label); return false; }
    return true;
  }).map(r => ({ ...r, adjustment: { ...r.adjustment } }));
  let nextSeq = Math.max(0, ...rules.map(r => r.sequence)) + 10;

  for (const row of diff.rows) {
    const decision = decisions[row.requested.id] ?? row.defaultDecision;
    if (row.classification === "unchanged") continue;
    if (decision !== "apply") {
      if (row.classification === "conflict") summary.conflictsResolved.push(`${row.existing!.label}: kept the existing adjustment.`);
      continue;
    }
    if (row.existing && !remove.has(row.existing.id)) {
      const target = rules.find(r => r.id === row.existing!.id)!;
      const from = adjustmentText(target.adjustment);
      target.adjustment = { ...row.requested.adjustment };
      target.label = `${expressionText(target.logic, target.conditions)} → ${adjustmentText(target.adjustment)}`;
      target.sourceText = row.requested.sourceText;
      summary.updated.push({ ruleId: target.id, label: target.label, from, to: adjustmentText(target.adjustment) });
      if (row.classification === "conflict") summary.conflictsResolved.push(`${target.label}: replaced with the requested adjustment.`);
      continue;
    }
    const { action: _action, ...rule } = row.requested;
    void _action;
    rules.push({ ...rule, sequence: nextSeq });
    nextSeq += 10;
    summary.added.push(rule.label);
  }
  const changed = new Set(summary.updated.map(u => u.ruleId));
  summary.retained = rules.filter(r => !changed.has(r.id) && existing.some(e => e.id === r.id)).map(r => r.label);
  return { rules, changeSummary: summary };
}

/** One row of the "edit existing adjustments" list. */
export interface EditableRule {
  origin: "existing" | "prompt-change" | "prompt-new";
  /** The saved rule (null for a new one). */
  base: RuleSpec | null;
  /** The rule as it starts in the editor: the saved rule, or the prompt's change laid over it. */
  rule: RuleSpec;
}

/**
 * Lays the prompt's rules over the existing ones for editing: a prompt rule with exactly the same conditions changes
 * that existing rule (keeping its id and sequence); any other prompt rule is new and goes to the end.
 */
export function editableRules(existing: RuleSpec[], requested: RequestedRule[]): EditableRule[] {
  const rows: EditableRule[] = existing.map(r => ({ origin: "existing", base: r, rule: { ...r, adjustment: { ...r.adjustment } } }));
  let seq = Math.max(0, ...existing.map(r => r.sequence));
  for (const { action: _a, ...req } of requested) {
    void _a;
    const sig = conditionSignature(req.logic, req.conditions);
    const hit = rows.find(r => r.base && conditionSignature(r.base.logic, r.base.conditions) === sig);
    if (hit) {
      if (!sameAdjustment(hit.base!.adjustment, req.adjustment)) {
        hit.origin = "prompt-change";
        hit.rule = { ...hit.rule, adjustment: { ...req.adjustment }, sourceText: req.sourceText, label: `${expressionText(hit.rule.logic, hit.rule.conditions)} → ${adjustmentText(req.adjustment)}` };
      }
      continue;
    }
    seq += 10;
    rows.push({ origin: "prompt-new", base: null, rule: { ...req, sequence: seq } });
  }
  return rows;
}

export function summaryForNew(rules: RuleSpec[]): ChangeSummary {
  return { added: rules.map(r => r.label), updated: [], retained: [], removed: [], conflictsResolved: [] };
}

/** Change summary between a base version's rules and an edited final rule list, matched by rule id. */
export function computeChangeSummary(base: RuleSpec[], final: RuleSpec[], conflictsResolved: string[] = []): ChangeSummary {
  const baseById = new Map(base.map(r => [r.id, r]));
  const finalIds = new Set(final.map(r => r.id));
  const summary: ChangeSummary = { added: [], updated: [], retained: [], removed: [], conflictsResolved: [...conflictsResolved] };
  for (const r of final) {
    const b = baseById.get(r.id);
    if (!b) { summary.added.push(r.label); continue; }
    const sameConditions = conditionSignature(b.logic, b.conditions) === conditionSignature(r.logic, r.conditions);
    if (sameConditions && sameAdjustment(b.adjustment, r.adjustment) && b.sequence === r.sequence) { summary.retained.push(r.label); continue; }
    const from = `${sameConditions ? "" : `${expressionText(b.logic, b.conditions)} `}${adjustmentText(b.adjustment)}${b.sequence !== r.sequence ? ` (seq ${b.sequence})` : ""}`;
    const to = `${sameConditions ? "" : `${expressionText(r.logic, r.conditions)} `}${adjustmentText(r.adjustment)}${b.sequence !== r.sequence ? ` (seq ${r.sequence})` : ""}`;
    summary.updated.push({ ruleId: r.id, label: r.label, from, to });
  }
  for (const b of base) if (!finalIds.has(b.id)) summary.removed.push(b.label);
  return summary;
}
