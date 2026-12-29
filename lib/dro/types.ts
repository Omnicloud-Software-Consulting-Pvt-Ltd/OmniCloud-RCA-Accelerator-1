import type { BillingModuleStatus } from "@/lib/billing/types";
import type { BlueprintOptions } from "./blueprint";
import type { AppJeopardy, DesignCheck, PlanProgress, RecoveryAction } from "./orchestration";

export interface DroRef { id: string; name: string | null }

export interface DroOverview {
  success: true;
  apiVersion: string;
  actionApiVersion: string;
  modules: BillingModuleStatus[];
  /** Invocable actions this org exposes (GET /actions/standard/<name>: 200 = available, 404 = not). */
  actions: Record<"orchestrate" | "decompose", "available" | "unavailable" | "unknown">;
  instanceUrl: string;
}

/** An order with its latest DRO fulfillment request (if any). */
export interface DroOrderRow {
  id: string; orderNumber: string | null; status: string | null; account: string | null; amount: number | null; effectiveDate: string | null; activatedDate: string | null;
  request: DroRequestInfo | null;
}

export interface DroRequestInfo {
  id: string; name: string | null; status: string | null; type: string | null;
  decompositionStatus: string | null; planCompositionStatus: string | null; assetizationStatus: string | null; planExecutionStatus: string | null;
  planId: string | null; createdDate: string | null;
}

export interface DroPlanRow {
  id: string; name: string | null; state: string | null; usageType: string | null; sourceType: string | null; sourceId: string | null; source: string | null;
  priority: string | null; createdDate: string | null; lastModifiedDate: string | null;
  progress: PlanProgress;
  request: DroRequestInfo | null;
}

export interface DroStep {
  id: string; name: string | null; state: string | null; stepType: string | null; scope: string | null;
  definition: DroRef | null; group: string | null;
  assignedTo: DroRef | null; falloutQueue: DroRef | null; integration: DroRef | null; flowDefinitionName: string | null; task: DroRef | null;
  executionMessage: string | null; retryAttempts: number | null;
  jeopardyStatus: string | null; jeopardyThreshold: number | null; jeopardyThresholdUnit: string | null;
  plannedStart: string | null; plannedCompletion: string | null; actualStart: string | null; actualCompletion: string | null; nextRun: string | null;
  scopeIdentifier: string | null; lastModifiedDate: string | null;
  /** Lines this step works on (FulfillmentStepSource). */
  sources: { id: string; line: DroRef | null; sobject: string | null }[];
  /** The APP's jeopardy estimate from the matching jeopardy rule (Salesforce's verdict is jeopardyStatus). */
  appJeopardy: AppJeopardy;
  allowedActions: RecoveryAction[];
  /** Ids of failed / held steps this one is waiting behind. */
  blockedBy: string[];
}

/** A Fatally Failed step the app put in its fallout rule's queue automatically (see autoRouteFallout). */
export interface DroAutoRouted { stepId: string; stepName: string | null; queueName: string | null; ruleName: string | null }
export interface DroPlanDetail {
  plan: Omit<DroPlanRow, "progress" | "request">;
  request: DroRequestInfo | null;
  steps: DroStep[];
  dependencies: { id: string; stepId: string; dependsOnId: string | null; definition: string | null }[];
  layers: string[][];
  cycle: string[];
  /** Steps routed to their fallout queue automatically while this plan was read. */
  autoRouted?: DroAutoRouted[];
  progress: PlanProgress;
  fulfillmentOrders: { id: string; number: string | null; status: string | null; items: number | null }[];
}

export interface DroExceptionRow {
  step: DroStep;
  plan: DroRef & { state: string | null; sourceId: string | null };
  kind: "failed" | "on-hold" | "jeopardy";
  falloutRule: (DroRef & { policy: string; queue: string | null }) | null;
  /** Fatally Failed, not in a queue yet, and its fallout rule names one — the app can route it (Salesforce doesn't). */
  needsRouting?: boolean;
}

export interface DroRuleSummary { id: string; name: string | null; stepType: string | null; detail: string; problems: string[] }

export interface DroDesign {
  groups: { id: string; name: string; usageType: string | null; stepCount: number; scenarioCount: number }[];
  steps: { id: string; name: string; groupId: string | null; group: string | null; stepType: string | null; scope: string | null; flowDefinitionName: string | null; integration: DroRef | null; assignedTo: DroRef | null }[];
  dependencies: { id: string; name: string; stepId: string | null; dependsOnId: string | null; scope: string | null }[];
  scenarios: { id: string; name: string; groupId: string | null; product: DroRef | null; classification: DroRef | null; action: string | null }[];
  layers: string[][];
  cycle: string[];
  checks: DesignCheck[];
}

export interface DroBuilderOptions {
  options: BlueprintOptions;
  integrations: DroRef[];
  queues: DroRef[];
  flows: { apiName: string; label: string | null; active: boolean }[];
  existingGroups: string[];
}

export interface DroResolution {
  kind: "flow" | "integration" | "assignee" | "queue" | "product" | "classification" | "group";
  name: string;
  status: "found" | "not-found" | "ambiguous" | "inactive" | "exists";
  id: string | null;
  message: string;
}

export interface DroCreatedRecord { referenceId: string; sobject: string; label: string; id: string | null }
