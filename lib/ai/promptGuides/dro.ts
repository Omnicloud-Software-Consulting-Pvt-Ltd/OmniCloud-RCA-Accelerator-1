import type { PromptGuideConfig, PromptGuideField } from "@/lib/ai/promptGuideConfig";
import { getBillingModule } from "@/lib/billing/registry";

/**
 * Prompt guides for each Dynamic Revenue Orchestrator page's AI box (BillingCreateWorkspace with a dro-* module). Required fields and
 * values come from the p10 / p13 describe (2026-11-18); examples are the module's own aiExamples (lib/dro/modules.ts).
 */

const ORDER = "Create in this order: 1 Step Definition Groups → 2 Step Definitions → 3 Dependencies → 4 Fulfillment Scenarios → 5 Decomposition Rules → 6 Jeopardy & Fallout Rules → Submit to Orchestration. The Orchestration Plan Builder does 1–4 and 6 in one go.";

interface PageGuide { title: string; whatItCreates: string; required: PromptGuideField[]; optional: PromptGuideField[]; prerequisites?: string[]; errors?: string[]; next?: string[]; notes?: string[] }

const PAGES: Record<string, PageGuide> = {
  "dro-step-definition-groups": {
    title: "Step Definition Group", whatItCreates: "A reusable block of fulfillment work (e.g. Procure, Ship, Install) — optionally with its step definitions.",
    required: [{ label: "Group name" }], optional: [{ label: "Steps", hint: "List them with their type (callout, auto task, manual task, milestone, pause, assetize) and the integration / flow / queue each uses." }],
    next: ["Wire step dependencies (Orchestration Dependencies) — or use the Orchestration Plan Builder to do group, steps and dependencies together.", "Link the group to products with a Fulfillment Scenario."],
  },
  "dro-step-definitions": {
    title: "Fulfillment Step Definition", whatItCreates: "One unit of fulfillment work inside a group.",
    required: [{ label: "Name, group and step type" }, { label: "What runs it", hint: "Callout → integration provider definition; Auto Task → flow API name (active autolaunched flow); Manual Task → queue or user." }],
    optional: [{ label: "Scope", hint: "Plan (default), Bundle or LineItem (one step per fulfillment line)." }, { label: "Execute-on / resume-on rules, task allocation, OmniScript" }],
    prerequisites: ["The step definition group.", "The flow, integration provider definition or queue it uses must already exist."],
    errors: ["An Auto Task whose flow doesn't exist fails at run time — the Dependency Designer flags missing / inactive flows."],
  },
  "dro-step-dependency-defs": {
    title: "Step Dependency Definition", whatItCreates: "\"Step B waits for step A\" — the orchestration order.",
    required: [{ label: "Name, the waiting step and the step it waits for" }], optional: [{ label: "Dependency scope", hint: "Plan (default), LineItem, Bundle, CrossPlan." }],
    notes: ["Loops (A waits for B, B waits for A) can never start — the Dependency Designer shows them."],
  },
  "dro-fulfillment-scenarios": {
    title: "Fulfillment Scenario", whatItCreates: "Which step definition group runs for which product (or product classification) and order action.",
    required: [{ label: "Name, step definition group" }, { label: "Product or product classification" }, { label: "Actions", hint: "Add, Amend, Renew, No Change, Cancel (several allowed)." }],
    optional: [{ label: "Scenario rule", hint: "A ruleset that further limits when it applies." }],
    next: ["Submit an order containing the product to see the plan (Submit to Orchestration → Plans & Status Tracking)."],
  },
  "dro-technical-products": {
    title: "Technical Product", whatItCreates: "A fulfillment (technical) product — Technical record type, active, assetizable, with a Decomposition Scope — that decomposition rules can target.",
    required: [{ label: "Name" }], optional: [{ label: "Decomposition Scope (default Order Line Item), product code, description" }],
  },
  "dro-decomposition-rules": {
    title: "Decomposition Rule", whatItCreates: "Commercial product → fulfillment product; optional field / attribute enrichment.",
    required: [{ label: "Name, source product (or classification), destination product" }], optional: [{ label: "Priority, execute-on rule, enrichment rules" }],
  },
  "dro-jeopardy-rules": {
    title: "Jeopardy Rule", whatItCreates: "Expected duration and jeopardy threshold for a step type (optionally one flow / integration).",
    required: [{ label: "Step type, estimated duration, jeopardy threshold (with units)" }], optional: [{ label: "Flow or integration", hint: "Narrows the rule to steps running it." }],
    notes: ["Rules apply org-wide to every step of the type."],
  },
  "dro-fallout-rules": {
    title: "Fallout Rule", whatItCreates: "Exception handling for failed Callout / Auto Task steps: retry policy and fallout queue.",
    required: [{ label: "Step type (Callout / AutoTask)" }, { label: "Retry policy", hint: "Immediate + retries; Monotonous + retries + one interval; Staggered + intervals \"3,5,7\"." }],
    optional: [{ label: "Error code", hint: "Empty = any error." }, { label: "Fallout queue", hint: "Receives the step after retries run out." }, { label: "Integration / flow" }],
  },
  "dro-task-assignment-rules": {
    title: "Task Assignment Rule", whatItCreates: "Routes manual / fallout tasks from a source queue to a destination queue or user.",
    required: [{ label: "Name, source queue, destination, priority" }], optional: [{ label: "Allocation (ContextBased / LeastLoaded / RoundRobin), condition" }],
  },
  "dro-workspaces": {
    title: "Fulfillment Workspace", whatItCreates: "A designer workspace listing the groups of one fulfillment flow.",
    required: [{ label: "Name" }], optional: [{ label: "Groups to show, in order" }],
  },
  "dro-value-transform-groups": {
    title: "Value Transformation Group", whatItCreates: "A static input → output lookup used by enrichment rules.",
    required: [{ label: "Name, source and destination primitive types" }], optional: [{ label: "Mapping rows", hint: "e.g. GOLD → 1000, SILVER → 500." }],
  },
};

/** The Prompt Guide for a DRO page's AI box. */
export function droPromptGuide(moduleKey: string): PromptGuideConfig {
  const def = getBillingModule(moduleKey);
  const page = PAGES[moduleKey];
  const examples = (def?.aiExamples ?? []).map((prompt, i) => ({ label: def?.aiExampleLabels?.[i] ?? `Example ${i + 1}`, prompt }));
  return {
    title: `AI Prompt Guide — ${page?.title ?? def?.singular ?? "Dynamic Revenue Orchestrator"}`,
    whatItCreates: `${page?.whatItCreates ?? def?.description ?? ""} Nothing is created until you review the form, Validate and click Create in Salesforce.`,
    requiredFields: page?.required ?? [{ label: "The org's required fields", hint: "Marked with * in the form." }],
    optionalFields: page?.optional ?? [],
    capabilities: [page?.whatItCreates ?? def?.description ?? "", ORDER],
    interpretationNotes: [
      "Names (groups, steps, products, queues, integrations, flows) are resolved against Salesforce: exactly one match is selected; several or none are shown for you to pick — the AI never supplies Ids.",
      "Fields, required flags and picklist values come from the connected org's describe.",
    ],
    example: examples[0] ?? { label: "Example", prompt: def?.description ?? "" },
    moreExamples: examples.slice(1),
    multipleNote: "To create a whole orchestration (group, steps, dependencies, scenarios, rules) from one prompt, use the Orchestration Plan Builder. It also builds MULTI-STAGE flows in one prompt: say \"Stage 1 <name>: …, Stage 2 <name>: …\" — each stage becomes its own step definition group (a lane in the workspace), and a step in one stage can wait for a step in any other stage (\"Quality Check in stage 4 waits for Credit Check in stage 1\"). Everything, including the workspace, is created in one all-or-nothing save.",
    reviewNote: "Generate fills an editable form. Review it, Validate, then Create — nothing reaches Salesforce before that.",
    prerequisites: page?.prerequisites,
    commonErrors: page?.errors,
    nextSteps: page?.next,
    notes: page?.notes,
  };
}
