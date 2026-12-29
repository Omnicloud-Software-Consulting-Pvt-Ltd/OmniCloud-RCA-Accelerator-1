/**
 * Attribute-Based Pricing Procedure Combination (ABPC): domain model.
 *
 * This module is separate from `lib/pricing-rules/attribute-based` (the existing Attribute-Based Pricing
 * Procedure, which deploys native Salesforce Expression Sets and adjustment records). It never writes to that
 * procedure's records. Its own configuration is stored per org in the app's server-side store
 * (`server/store.ts`), and quote lines are priced by this module's deterministic engine (`engine.ts`).
 *
 * The pipeline runs in this order:
 *   prompt → RuleIntent[] (intent.ts, AI or rules)
 *          → validated RuleSpec[] (validate.ts, against the product's real Salesforce attributes)
 *          → ExpressionSet + LookupTable[] (generate.ts)
 *          → saved ProcedureVersion (store) → activated → evaluated on quote lines (engine.ts + server/quoteLines.ts).
 */

/* ── Adjustments ── */

export type AdjustmentDirection = "charge" | "discount";
/** "override" sets the unit price to `value` (Salesforce's Override adjustment type); `direction` is ignored for it. */
export type AdjustmentMethod = "percent" | "amount" | "override";

/** A price adjustment. `value` is always a positive magnitude, and `direction` sets the sign. Amounts are per unit. */
export interface Adjustment {
  direction: AdjustmentDirection;
  method: AdjustmentMethod;
  value: number;
}

/* ── Conditions ── */

export type AttributeOperator = "eq" | "neq" | "in";
export type QuantityOperator = "gt" | "gte" | "lt" | "lte" | "eq";
/** "line": this quote line's quantity. "quote": the total quantity of this product across every line of the quote. */
export type QuantityScope = "line" | "quote";

export interface AttributeCondition {
  kind: "attribute";
  attributeName: string;
  /** The real Salesforce AttributeDefinition Id, when discovery resolved it. Quote line attributes are matched on this first. */
  attributeDefinitionId: string | null;
  operator: AttributeOperator;
  /** One value for eq/neq, and one or more for in. Always the product's real Salesforce values after validation. */
  values: string[];
}

export interface QuantityCondition {
  kind: "quantity";
  operator: QuantityOperator;
  value: number;
  scope: QuantityScope;
}

export type Condition = AttributeCondition | QuantityCondition;
export type LogicOperator = "AND" | "OR";

/* ── Rules (the editable source of truth for a procedure version) ── */

export interface RuleSpec {
  id: string;
  /** The execution order. Lower numbers run first. */
  sequence: number;
  label: string;
  logic: LogicOperator;
  conditions: Condition[];
  adjustment: Adjustment;
  /** The prompt text this rule came from, kept for audit. */
  sourceText: string | null;
}

/**
 * How several matching rules combine. This must always be chosen explicitly, never assumed:
 *  - sequential: each matching rule applies, in sequence order, to the price left by the rule before it (compounding).
 *  - additive: each matching rule is computed against the base price, and the results are summed.
 *  - priority: only the first matching rule (lowest sequence) applies. Rules are mutually exclusive.
 */
export type CalculationMode = "sequential" | "additive" | "priority";

export const CALCULATION_MODE_LABELS: Record<CalculationMode, string> = {
  sequential: "Sequential (each rule applies to the running price, in sequence order)",
  additive: "Additive (every rule is computed on the base price, then summed)",
  priority: "Priority (only the first matching rule by sequence applies)",
};

/* ── Generated technical artifacts ── */

export interface ExpressionStep {
  kind: "expression";
  id: string;
  name: string;
  ruleId: string;
  sequence: number;
  logic: LogicOperator;
  conditions: Condition[];
  /** A human-readable form, e.g. SSD == "512 GB" AND RAM == "16 GB". */
  expressionText: string;
  output: Adjustment;
}

export interface LookupStep {
  kind: "lookup";
  id: string;
  name: string;
  lookupTableId: string;
  /** The lowest sequence among the table's rows. Each matched row still applies at its own sequence. */
  sequence: number;
  expressionText: string;
}

export type ExpressionSetStep = ExpressionStep | LookupStep;

export interface ExpressionSet {
  id: string;
  name: string;
  description: string;
  productId: string;
  productName: string;
  inputAttributes: { name: string; attributeDefinitionId: string | null }[];
  usesQuantity: boolean;
  steps: ExpressionSetStep[];
  /** Every step's expression parsed and checked. */
  validationStatus: "Validated" | "Requires Attention";
}

export interface LookupRow {
  /** A normalized key built from the inputs. It is unique within the table. */
  key: string;
  inputs: Record<string, string>;
  output: Adjustment;
  ruleId: string;
  sequence: number;
  label: string;
}

export interface LookupTable {
  id: string;
  name: string;
  description: string;
  inputAttributes: { name: string; attributeDefinitionId: string | null }[];
  outputColumns: ["Adjustment Type", "Adjustment Method", "Adjustment Value"];
  rows: LookupRow[];
  /** The procedure version this table was generated for. A table is regenerated, never edited in place, on each new version. */
  version: number;
}

/* ── Validation ── */

export type IssueSeverity = "error" | "warning";
export type ValidationArea = "attribute" | "expression" | "lookup" | "rule" | "dependency";

export interface ValidationIssue {
  area: ValidationArea;
  severity: IssueSeverity;
  message: string;
  ruleId?: string;
  /** For an unknown attribute value: the values that do exist, so the user can pick one. */
  availableValues?: string[];
  attributeName?: string;
  enteredValue?: string;
  suggestion?: string | null;
}

export interface ValidationReport {
  ok: boolean;
  areas: Record<ValidationArea, "Validated" | "Requires Attention" | "Failed">;
  issues: ValidationIssue[];
}

/* ── Persisted procedure ── */

export type ProcedureStatus = "Draft" | "Active" | "Inactive";

export interface ProcedureVersion {
  version: number;
  createdAt: string;
  createdBy: string | null;
  rules: RuleSpec[];
  calculationMode: CalculationMode;
  expressionSet: ExpressionSet;
  lookupTables: LookupTable[];
  validation: ValidationReport;
  changeSummary: ChangeSummary;
}

export interface ChangeSummary {
  added: string[];
  updated: { ruleId: string; label: string; from: string; to: string }[];
  retained: string[];
  removed: string[];
  conflictsResolved: string[];
}

export interface AuditEvent {
  at: string;
  by: string | null;
  action: "created" | "version-saved" | "activated" | "deactivated" | "applied-to-quote" | "quote-attribute-changed" | "published-native" | "unpublished-native" | "procedure-deployed";
  detail: string;
}

export interface AttributeComboProcedure {
  id: string;
  orgId: string;
  name: string;
  description: string;
  productId: string;
  productName: string;
  productCode: string | null;
  status: ProcedureStatus;
  /** The version quote lines are priced with. Null until it is activated. */
  activeVersion: number | null;
  latestVersion: number;
  versions: ProcedureVersion[];
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  audit: AuditEvent[];
  /** The Salesforce attribute adjustment records published from a version (see native.ts). Absent when never published. */
  native?: NativePublication | null;
  /** This procedure's own Salesforce pricing procedure (ExpressionSetDefinition), when generated. */
  salesforceProcedure?: SalesforceProcedureInfo | null;
}

export interface SalesforceProcedureInfo {
  apiName: string;
  label: string;
  expressionSetId: string | null;
  versionId: string | null;
  versionNumber: number;
  active: boolean;
  /** The steps it was composed from (compose.ts BlockKind values), in run order. */
  steps: { sequence: number; label: string; kind: string; elements: string[] }[];
  referenceApiName: string;
  deployedAt: string;
  deployedBy: string | null;
  fromVersion: number;
}

/** Everything published to Salesforce for a procedure, so it can be verified, replaced, or removed exactly. */
export interface NativePublication {
  version: number;
  publishedAt: string;
  publishedBy: string | null;
  productId: string;
  scheduleId: string;
  sellingModelIds: (string | null)[];
  ruleIds: string[];
  conditionIds: string[];
  adjustmentIds: string[];
  rowCount: number;
  /** Price-impacting flags this publish changed, with the previous value, so unpublishing can restore them. */
  flagChanges: { productAttributeDefinitionId: string; attributeName: string; from: boolean; to: boolean }[];
  decisionTable: { name: string | null; refreshed: boolean; message: string | null };
}

/* ── Quote line application ── */

export interface BreakdownComponent {
  ruleId: string;
  sequence: number;
  label: string;
  expressionText: string;
  source: "expression" | "lookup";
  lookupTableName: string | null;
  adjustment: Adjustment;
  /** The price this adjustment was computed from. */
  basis: number;
  /** The signed amount per unit: positive for a charge, negative for a discount. */
  amount: number;
  applied: boolean;
  /** Why a matching rule was not applied (for example, priority mode). */
  skippedReason: string | null;
}

export interface PricingBreakdown {
  basePrice: number;
  calculationMode: CalculationMode;
  components: BreakdownComponent[];
  /** The per-unit price after this procedure's adjustments. */
  adjustedUnitPrice: number;
  /** The line's own manual discount percent, which is kept and applied after the procedure. */
  lineDiscountPercent: number;
  lineDiscountAmount: number;
  finalUnitPrice: number;
  quantity: number;
  finalTotalPrice: number;
  errors: string[];
}

export interface QuoteLineApplication {
  id: string;
  orgId: string;
  quoteId: string;
  quoteLineId: string;
  procedureId: string;
  version: number;
  inputHash: string;
  breakdown: PricingBreakdown;
  fieldsWritten: Record<string, number>;
  appliedAt: string;
  appliedBy: string | null;
}

/** The facts the engine needs from one quote line. */
export interface EvaluationContext {
  basePrice: number;
  quantity: number;
  /** The total quantity of this product across the quote, used by quote-scoped quantity conditions. */
  quoteQuantity: number;
  lineDiscountPercent: number;
  /** Selected attribute values keyed by AttributeDefinition Id, when known. */
  attributesById: Record<string, string>;
  /** Selected attribute values keyed by lower-cased attribute name. */
  attributesByName: Record<string, string>;
}
