/**
 * Strict coercion of request bodies. Rules, intents, and decisions sent by the browser are rebuilt field by field here;
 * anything malformed is rejected with a clear message rather than stored.
 */
import type { IntentCondition, RuleIntent } from "./validate";
import type { RequestedRule, RowDecision } from "./existing";
import type { CalculationMode, Condition, RuleSpec } from "./types";

export class SchemaError extends Error {}

const str = (v: unknown, label: string, max = 500): string => {
  if (typeof v !== "string") throw new SchemaError(`${label} must be text.`);
  const s = v.trim();
  if (s.length > max) throw new SchemaError(`${label} is too long.`);
  return s;
};
const num = (v: unknown, label: string): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new SchemaError(`${label} must be a number.`);
  return n;
};
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], label: string): T => {
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new SchemaError(`${label} must be one of: ${allowed.join(", ")}.`);
  return v as T;
};
const arr = (v: unknown, label: string, max = 200): unknown[] => {
  if (!Array.isArray(v)) throw new SchemaError(`${label} must be a list.`);
  if (v.length > max) throw new SchemaError(`${label} has too many entries.`);
  return v;
};

function condition(raw: unknown, label: string): Condition {
  const c = (raw ?? {}) as Record<string, unknown>;
  if (c.kind === "quantity") {
    return { kind: "quantity", operator: oneOf(c.operator, ["gt", "gte", "lt", "lte", "eq"] as const, `${label} operator`), value: num(c.value, `${label} value`), scope: c.scope === "quote" ? "quote" : "line" };
  }
  if (c.kind === "attribute") {
    const values = arr(c.values, `${label} values`, 50).map((v, i) => str(v, `${label} value ${i + 1}`, 255)).filter(Boolean);
    const defId = typeof c.attributeDefinitionId === "string" && /^[a-zA-Z0-9]{15,18}$/.test(c.attributeDefinitionId) ? c.attributeDefinitionId : null;
    return { kind: "attribute", attributeName: str(c.attributeName, `${label} attribute`, 255), attributeDefinitionId: defId, operator: oneOf(c.operator, ["eq", "neq", "in"] as const, `${label} operator`), values };
  }
  throw new SchemaError(`${label} has an unknown condition type.`);
}

export function parseRule(raw: unknown, index: number): RuleSpec {
  const r = (raw ?? {}) as Record<string, unknown>;
  const label = `Rule ${index + 1}`;
  const a = (r.adjustment ?? {}) as Record<string, unknown>;
  const id = str(r.id, `${label} id`, 64);
  if (!/^[A-Za-z0-9_\-]+$/.test(id)) throw new SchemaError(`${label} id is invalid.`);
  return {
    id,
    sequence: num(r.sequence, `${label} sequence`),
    label: typeof r.label === "string" ? r.label.slice(0, 500) : label,
    logic: r.logic === "OR" ? "OR" : "AND",
    conditions: arr(r.conditions, `${label} conditions`, 20).map((c, i) => condition(c, `${label} condition ${i + 1}`)),
    adjustment: {
      direction: oneOf(a.direction, ["charge", "discount"] as const, `${label} adjustment type`),
      method: oneOf(a.method, ["percent", "amount", "override"] as const, `${label} adjustment method`),
      value: num(a.value, `${label} adjustment value`),
    },
    sourceText: typeof r.sourceText === "string" ? r.sourceText.slice(0, 1000) : null,
  };
}

export function parseRules(raw: unknown): RuleSpec[] {
  return arr(raw, "rules").map(parseRule);
}

export function parseRequested(raw: unknown): RequestedRule[] {
  return arr(raw, "requested rules").map((r, i) => ({ ...parseRule(r, i), action: (r as Record<string, unknown>)?.action === "update" ? "update" : "set" }));
}

export function parseIntents(raw: unknown): RuleIntent[] {
  return arr(raw, "intents").map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const a = (r.adjustment ?? {}) as Record<string, unknown>;
    const conditions: IntentCondition[] = arr(r.conditions ?? [], `Intent ${i + 1} conditions`, 20).map(c => {
      const cc = (c ?? {}) as Record<string, unknown>;
      if (cc.kind === "quantity") return { kind: "quantity", operator: oneOf(cc.operator, ["gt", "gte", "lt", "lte", "eq"] as const, "quantity operator"), value: num(cc.value, "quantity"), scope: cc.scope === "quote" ? "quote" : "line" };
      return { kind: "attribute", attribute: str(cc.attribute, "attribute", 255), operator: oneOf(cc.operator ?? "eq", ["eq", "neq", "in"] as const, "operator"), values: arr(cc.values ?? [], "values", 50).map(v => str(v, "value", 255)) };
    });
    const id = typeof r.id === "string" && /^[A-Za-z0-9_\-]{1,64}$/.test(r.id) ? r.id : `r_${i}_${Date.now().toString(36)}`;
    return {
      id,
      logic: r.logic === "OR" ? "OR" : "AND",
      conditions,
      adjustment: {
        direction: a.direction === "charge" || a.direction === "discount" ? a.direction : null,
        method: a.method === "percent" || a.method === "amount" || a.method === "override" ? a.method : null,
        value: a.value === null || a.value === undefined || a.value === "" ? null : Math.abs(num(a.value, "adjustment value")),
      },
      action: r.action === "update" ? "update" : "set",
      sourceText: typeof r.sourceText === "string" ? r.sourceText.slice(0, 1000) : "",
      problems: [],
    };
  });
}

export function parseDecisions(raw: unknown): Record<string, RowDecision> {
  const out: Record<string, RowDecision> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (v === "apply" || v === "skip") out[k] = v;
  return out;
}

export function parseMode(raw: unknown): CalculationMode {
  return oneOf(raw, ["sequential", "additive", "priority"] as const, "Calculation mode");
}
