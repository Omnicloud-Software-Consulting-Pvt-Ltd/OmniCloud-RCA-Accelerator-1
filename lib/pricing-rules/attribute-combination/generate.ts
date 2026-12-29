/**
 * Generates the technical configuration from validated rules:
 *  - a lookup table for each attribute that has two or more single-value rules (for example SSD = 256 GB / 512 GB / 1 TB),
 *    because a table keyed on that attribute replaces several separate comparisons;
 *  - an expression step for every other rule (combinations, quantity conditions, OR logic, IN lists, or a lone single-value rule,
 *    where a direct expression is enough and a table would be unnecessary);
 *  - one Expression Set that runs those steps in sequence.
 * Deterministic: the same rules always produce the same artifacts.
 */
import { createHash } from "node:crypto";
import type { DiscoveredAttribute } from "@/lib/pricing-rules/attribute-based/types";
import { conditionText, expressionText, normalizeValue } from "./expression";
import { findAttribute } from "./validate";
import type { AttributeCondition, ExpressionSet, ExpressionSetStep, LookupTable, RuleSpec, ValidationIssue } from "./types";

const shortHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10);

/** Fills in AttributeDefinition Ids that discovery knows, without changing anything else. Returns new objects. */
export function withDefinitionIds(rules: RuleSpec[], attributes: DiscoveredAttribute[]): RuleSpec[] {
  return rules.map(r => ({
    ...r,
    conditions: r.conditions.map(c => {
      if (c.kind !== "attribute" || c.attributeDefinitionId) return { ...c };
      return { ...c, attributeDefinitionId: findAttribute(c.attributeName, attributes)?.attributeDefinitionId ?? null };
    }),
  }));
}

function isLookupCandidate(r: RuleSpec): r is RuleSpec & { conditions: [AttributeCondition] } {
  const c = r.conditions[0];
  return r.conditions.length === 1 && c.kind === "attribute" && c.operator === "eq" && c.values.length === 1;
}

export interface GeneratedArtifacts {
  expressionSet: ExpressionSet;
  lookupTables: LookupTable[];
  issues: ValidationIssue[];
}

export function generateArtifacts(input: {
  procedureName: string;
  productId: string;
  productName: string;
  rules: RuleSpec[];
  version: number;
}): GeneratedArtifacts {
  const { procedureName, productId, productName, version } = input;
  const rules = [...input.rules].sort((a, b) => a.sequence - b.sequence);
  const issues: ValidationIssue[] = [];

  const byAttr = new Map<string, (RuleSpec & { conditions: [AttributeCondition] })[]>();
  for (const r of rules) {
    if (!isLookupCandidate(r)) continue;
    const key = r.conditions[0].attributeName.toLowerCase();
    byAttr.set(key, [...(byAttr.get(key) ?? []), r]);
  }

  const lookupTables: LookupTable[] = [];
  const tabled = new Set<string>();
  for (const group of byAttr.values()) {
    if (group.length < 2) continue;
    const attr = group[0].conditions[0];
    const rows: LookupTable["rows"] = [];
    const seen = new Map<string, string>();
    for (const r of group) {
      const value = r.conditions[0].values[0];
      const key = normalizeValue(value);
      if (seen.has(key)) {
        issues.push({ area: "lookup", severity: "error", ruleId: r.id, message: `Lookup table for ${attr.attributeName} would have two rows for "${value}". Remove the duplicate rule.` });
        continue;
      }
      seen.set(key, r.id);
      rows.push({ key, inputs: { [attr.attributeName]: value }, output: { ...r.adjustment }, ruleId: r.id, sequence: r.sequence, label: r.label });
      tabled.add(r.id);
    }
    lookupTables.push({
      id: `lt_${shortHash(`${productId}|${attr.attributeName}|${version}`)}`,
      name: `${productName} ${attr.attributeName} Pricing`,
      description: `Adjustment for each ${attr.attributeName} value of ${productName}. Generated for version ${version}.`,
      inputAttributes: [{ name: attr.attributeName, attributeDefinitionId: attr.attributeDefinitionId }],
      outputColumns: ["Adjustment Type", "Adjustment Method", "Adjustment Value"],
      rows,
      version,
    });
  }

  const steps: ExpressionSetStep[] = [];
  for (const t of lookupTables) {
    const attrName = t.inputAttributes[0].name;
    steps.push({
      kind: "lookup",
      id: `st_${shortHash(`${t.id}|lookup`)}`,
      name: `Lookup ${t.name}`,
      lookupTableId: t.id,
      sequence: Math.min(...t.rows.map(r => r.sequence)),
      expressionText: `LOOKUP("${t.name}", ${attrName})`,
    });
  }
  for (const r of rules) {
    if (tabled.has(r.id)) continue;
    steps.push({
      kind: "expression",
      id: `st_${shortHash(`${r.id}|${version}`)}`,
      name: `Rule ${r.sequence}`,
      ruleId: r.id,
      sequence: r.sequence,
      logic: r.logic,
      conditions: r.conditions,
      expressionText: expressionText(r.logic, r.conditions),
      output: { ...r.adjustment },
    });
  }
  steps.sort((a, b) => a.sequence - b.sequence);

  // Expression check: every step must render to a non-empty expression from its own conditions.
  for (const s of steps) {
    if (s.kind === "expression" && (s.conditions.length === 0 || s.conditions.some(c => !conditionText(c)))) {
      issues.push({ area: "expression", severity: "error", ruleId: s.ruleId, message: `Expression for rule ${s.sequence} is empty.` });
    }
  }

  const inputs = new Map<string, { name: string; attributeDefinitionId: string | null }>();
  for (const r of rules) for (const c of r.conditions) if (c.kind === "attribute") inputs.set(c.attributeName.toLowerCase(), { name: c.attributeName, attributeDefinitionId: c.attributeDefinitionId });

  const expressionSet: ExpressionSet = {
    id: `es_${shortHash(`${productId}|${procedureName}|${version}`)}`,
    name: `${procedureName} Expression Set`,
    description: `Evaluates ${rules.length} attribute pricing rule(s) for ${productName}.`,
    productId,
    productName,
    inputAttributes: [...inputs.values()],
    usesQuantity: rules.some(r => r.conditions.some(c => c.kind === "quantity")),
    steps,
    validationStatus: issues.some(i => i.severity === "error") ? "Requires Attention" : "Validated",
  };

  return { expressionSet, lookupTables, issues };
}
