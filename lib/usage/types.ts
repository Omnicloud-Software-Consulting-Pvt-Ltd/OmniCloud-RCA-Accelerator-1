import type { BillingModuleStatus } from "@/lib/billing/types";

/** A usage product's complete configuration as read from Salesforce (lib/usage/server/productConfig.ts). */
export interface UsageRef { id: string; name: string | null }

export interface UsageProductConfig {
  product: { id: string; name: string; code: string | null; usageModelType: string | null; usageModelLabel: string | null; isActive: boolean | null; description: string | null; salesforceUrl: string };
  sellingModels: { id: string; modelId: string | null; name: string | null; type: string | null; isDefault: boolean | null }[];
  pricebookEntries: { id: string; pricebook: string | null; modelId: string | null; modelName: string | null; unitPrice: number | null; isActive: boolean | null }[];
  resources: UsageProductResource[];
  rateCardEntries: UsageRateEntry[];
  priceBookRateCards: { id: string; pricebook: UsageRef | null; rateCard: UsageRef | null }[];
  bindingPolicies: { id: string; name: string | null; bindingType: string | null; targetType: string | null }[];
  /** Objects this org doesn't have (their sections are empty because they can't exist, not because nothing is configured). */
  unavailable: string[];
}

export interface UsageProductResource {
  purId: string;
  purName: string | null;
  status: string | null;
  effectiveStart: string | null;
  effectiveEnd: string | null;
  isOptional: boolean | null;
  resource: { id: string; name: string | null; code: string | null; category: string | null; status: string | null; unitClass: UsageRef | null; defaultUnit: UsageRef | null } | null;
  tokenResource: UsageRef | null;
  grants: { id: string; name: string | null; label: string | null; status: string | null; quantity: number | null; unit: UsageRef | null; unitClass: UsageRef | null; type: string | null; drawdownOrder: string | null; validityTerm: number | null; validityUnit: string | null; renewalPolicy: UsageRef | null; rolloverPolicy: UsageRef | null; sellingModel: UsageRef | null; effectiveStart: string | null }[];
  policies: { id: string; name: string | null; aggregation: UsageRef | null; overage: UsageRef | null; ratingFrequency: UsageRef | null; commitment: UsageRef | null; sellingModel: UsageRef | null }[];
  resourcePolicies: { id: string; name: string | null; aggregation: UsageRef | null; overage: UsageRef | null; ratingFrequency: UsageRef | null; commitment: UsageRef | null }[];
}

export interface UsageRateEntry {
  id: string; name: string | null; status: string | null; rate: number | null;
  rateCard: { id: string; name: string | null; type: string | null; effectiveFrom: string | null; effectiveTo: string | null } | null;
  resource: UsageRef | null; product: UsageRef | null; sellingModel: UsageRef | null; unit: UsageRef | null;
  effectiveFrom: string | null; effectiveTo: string | null; tiers: number;
}

/** App-side completeness checks shown BEFORE Salesforce validation — clearly labelled as the app's checks, never as Salesforce's verdict. */
export interface UsageReadinessCheck { id: string; status: "ok" | "warning" | "error" | "info"; label: string; detail: string; step: UsageSetupStep }

export type UsageSetupStep = "product" | "model" | "selling-models" | "resources" | "units" | "associations" | "grants" | "policies" | "rates" | "review";

export interface UsageOverview {
  success: true;
  apiVersion: string;
  businessApiVersion: string;
  modules: BillingModuleStatus[];
  businessApis: Record<"validate" | "activate" | "trace" | "usageDetails", "available" | "unavailable" | "unknown">;
  usageModelTypes: { value: string; label: string }[];
  instanceUrl: string;
}

/** A consumption processing failure Salesforce recorded (failed journal, rating or invoicing). */
export interface ConsumptionProblem { sobject: string; id: string; name: string | null; status: string | null; error: string | null; account: string | null; at: string | null }
