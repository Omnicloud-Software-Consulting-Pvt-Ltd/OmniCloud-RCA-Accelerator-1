import type { DroBlueprint } from "./blueprint";

/**
 * Orchestration Plan Builder templates — common Revenue Cloud fulfillment patterns as editable blueprints, each with the equivalent
 * natural-language prompt. Org-specific names (flows, integrations, queues, products) are left EMPTY on purpose: the builder flags
 * them and the user picks real ones from the org — a template never points at a record that may not exist.
 */
export interface DroTemplate { id: string; label: string; summary: string; prompt: string; blueprint: () => DroBlueprint }

export const DRO_TEMPLATES: DroTemplate[] = [
  {
    id: "physical", label: "Physical product — procure, ship, install", summary: "Hardware sale: analyse the order, procure and ship through integrations, install on site, then mark fulfilled and create assets.",
    prompt: "Create a fulfillment flow called Hardware Fulfillment. First the Order Desk queue analyses the order (manual task). Then procure the parts through the integration Procurement API, then ship them through the integration Shipping Provider. After shipping, run the flow Schedule_Installation to install on site. When installation is done, mark the milestone Fulfilled and create the customer's assets. Run it when a Laptop is added. Callouts should take 2 hours and are late 30 minutes after that. If a callout fails with 503, retry 3 times immediately, then send it to the Fulfillment Fallout queue.",
    blueprint: () => ({
      group: { name: "Hardware Fulfillment", usageType: "Fulfillment" },
      steps: [
        { key: "s1", name: "Analyze Order", stepType: "ManualTask", scope: "Plan", assignedTo: null, taskAllocationType: "RoundRobin" },
        { key: "s2", name: "Procure Components", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s3", name: "Ship Components", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s4", name: "Install On Site", stepType: "AutoTask", scope: "Plan", flowDefinitionName: null },
        { key: "s5", name: "Fulfilled", stepType: "Milestone", scope: "Plan" },
        { key: "s6", name: "Create Assets", stepType: "StagedAssetize", scope: "Plan" },
      ],
      dependencies: [
        { step: "s2", dependsOn: "s1", scope: "Plan" }, { step: "s3", dependsOn: "s2", scope: "Plan" }, { step: "s4", dependsOn: "s3", scope: "Plan" },
        { step: "s5", dependsOn: "s4", scope: "Plan" }, { step: "s6", dependsOn: "s5", scope: "Plan" },
      ],
      scenarios: [{ name: "Hardware (Add)", product: null, actions: ["Add"] }],
      jeopardyRules: [{ stepType: "Callout", estimatedDuration: 2, estimatedDurationUnit: "Hours", jeopardyThreshold: 30, jeopardyThresholdUnit: "Minutes" }],
      falloutRules: [{ stepType: "Callout", errorCode: "503", retryPolicy: "Immediate", retriesAllowed: 3, retryIntervals: null, falloutQueue: null }],
      workspace: null,
    }),
  },
  {
    id: "saas", label: "SaaS subscription — provision and activate", summary: "Cloud subscription: provision the tenant through an integration, configure and notify in parallel, create assets, go live.",
    prompt: "Create a fulfillment flow called Cloud Subscription Provisioning. Provision the tenant through the integration Tenant Provisioning API. After that, in parallel, run the flow Configure_Tenant_Defaults and the flow Send_Welcome_Email. When both are done, create the assets and mark the milestone Live. Run it when Cloud Workspace is added or amended. For callout timeouts (408) use a staggered retry at 5, 15 and 60, then send to the Fulfillment Fallout queue.",
    blueprint: () => ({
      group: { name: "Cloud Subscription Provisioning", usageType: "Fulfillment" },
      steps: [
        { key: "s1", name: "Provision Tenant", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s2", name: "Configure Tenant Defaults", stepType: "AutoTask", scope: "Plan", flowDefinitionName: null },
        { key: "s3", name: "Send Welcome Email", stepType: "AutoTask", scope: "Plan", flowDefinitionName: null },
        { key: "s4", name: "Create Assets", stepType: "StagedAssetize", scope: "Plan" },
        { key: "s5", name: "Live", stepType: "Milestone", scope: "Plan" },
      ],
      dependencies: [
        { step: "s2", dependsOn: "s1", scope: "Plan" }, { step: "s3", dependsOn: "s1", scope: "Plan" },
        { step: "s4", dependsOn: "s2", scope: "Plan" }, { step: "s4", dependsOn: "s3", scope: "Plan" }, { step: "s5", dependsOn: "s4", scope: "Plan" },
      ],
      scenarios: [{ name: "Cloud Subscription (Add, Amend)", product: null, actions: ["Add", "Amend"] }],
      jeopardyRules: [],
      falloutRules: [{ stepType: "Callout", errorCode: "408", retryPolicy: "Immediate", retriesAllowed: 3, retryIntervals: null, falloutQueue: null }],
      workspace: null,
    }),
  },
  {
    id: "cancel", label: "Cancellation — deactivate, then stop billing", summary: "Cancel order: deactivate the service and the e-commerce channel in parallel, then cancel billing, then mark cancelled.",
    prompt: "Create a fulfillment flow called Service Cancellation. In parallel, deactivate the service through the integration Service Platform API and disable the storefront through the integration Commerce API. When both are done, cancel billing through the integration Billing API, then mark the milestone Cancelled. Run it when Retail POS is cancelled.",
    blueprint: () => ({
      group: { name: "Service Cancellation", usageType: "Fulfillment" },
      steps: [
        { key: "s1", name: "Deactivate Service", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s2", name: "Disable Storefront", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s3", name: "Cancel Billing", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s4", name: "Cancelled", stepType: "Milestone", scope: "Plan" },
      ],
      dependencies: [{ step: "s3", dependsOn: "s1", scope: "Plan" }, { step: "s3", dependsOn: "s2", scope: "Plan" }, { step: "s4", dependsOn: "s3", scope: "Plan" }],
      scenarios: [{ name: "Service (Cancel)", product: null, actions: ["Cancel"] }],
      jeopardyRules: [], falloutRules: [], workspace: null,
    }),
  },
  {
    id: "amend", label: "Amendment — review, apply, update assets", summary: "Upgrade / change: a person reviews the change, an integration applies it per line, assets are updated.",
    prompt: "Create a fulfillment flow called Subscription Change. The Change Review queue reviews the change (manual task, round robin). Then apply the change for each line item through the integration Service Platform API, then update the assets. Run it when Cloud Workspace is amended or renewed. Manual tasks should take 1 day and are late 4 hours after that.",
    blueprint: () => ({
      group: { name: "Subscription Change", usageType: "Fulfillment" },
      steps: [
        { key: "s1", name: "Review Change", stepType: "ManualTask", scope: "Plan", assignedTo: null, taskAllocationType: "RoundRobin" },
        { key: "s2", name: "Apply Change", stepType: "Callout", scope: "LineItem", integrationDefinition: null },
        { key: "s3", name: "Update Assets", stepType: "StagedAssetize", scope: "Plan" },
      ],
      dependencies: [{ step: "s2", dependsOn: "s1", scope: "Plan" }, { step: "s3", dependsOn: "s2", scope: "Plan" }],
      scenarios: [{ name: "Subscription (Amend)", product: null, actions: ["Amend"] }],
      jeopardyRules: [{ stepType: "ManualTask", estimatedDuration: 1, estimatedDurationUnit: "Days", jeopardyThreshold: 4, jeopardyThresholdUnit: "Hours" }],
      falloutRules: [], workspace: null,
    }),
  },
  {
    id: "renew", label: "Renewal — confirm term, extend service, notify", summary: "Subscription renewal: a person confirms the new term, an integration extends the service, the customer is notified, then Renewed.",
    prompt: "Create a fulfillment flow called Subscription Renewal. The Renewals queue confirms the new term (manual task, round robin). Then extend the service through the integration Service Platform API. After that run the flow Send_Renewal_Notice, then mark the milestone Renewed. Run it when Cloud Workspace is renewed.",
    blueprint: () => ({
      group: { name: "Subscription Renewal", usageType: "Fulfillment" },
      steps: [
        { key: "s1", name: "Confirm Renewal Term", stepType: "ManualTask", scope: "Plan", assignedTo: null, taskAllocationType: "RoundRobin" },
        { key: "s2", name: "Extend Service", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s3", name: "Send Renewal Notice", stepType: "AutoTask", scope: "Plan", flowDefinitionName: null },
        { key: "s4", name: "Renewed", stepType: "Milestone", scope: "Plan" },
      ],
      dependencies: [{ step: "s2", dependsOn: "s1", scope: "Plan" }, { step: "s3", dependsOn: "s2", scope: "Plan" }, { step: "s4", dependsOn: "s3", scope: "Plan" }],
      scenarios: [{ name: "Subscription (Renew)", product: null, actions: ["Renew"] }],
      jeopardyRules: [], falloutRules: [], workspace: null,
    }),
  },
  {
    id: "multistage", label: "Multi-stage — 4 lanes with cross-stage links", summary: "Credit, Shipping, Installation and Activation as four step groups (lanes) in one workspace; steps in later stages wait for steps in earlier ones.",
    prompt: "Create a multi-stage fulfillment flow with 4 stages. Stage 1 \"Order Credit\": Credit Check (Callout using integration <billing integration>). Stage 2 \"Order Shipping\": Ship Device (Auto Task running flow <shipping flow>) and Notify Partner (Callout using integration <partner integration>), both waiting for Credit Check. Stage 3 \"Order Installation\": Site Install (Manual Task for queue <install queue>, Round Robin) waits for Ship Device; Customer Window (Pause) waits for Notify Partner. Stage 4 \"Order Activation\": Quality Check (Manual Task for queue <install queue>, Round Robin) waits for Site Install and Customer Window, and also waits for Credit Check in stage 1; then Service Live (Milestone). Run every stage when <product> is added. Put the 4 stages in a workspace called Order Workspace.",
    blueprint: () => ({
      group: { name: "Order Credit", usageType: "Fulfillment" },
      stages: [{ name: "Order Shipping", usageType: "Fulfillment" }, { name: "Order Installation", usageType: "Fulfillment" }, { name: "Order Activation", usageType: "Fulfillment" }],
      steps: [
        { key: "s1", name: "Credit Check", stepType: "Callout", scope: "Plan", integrationDefinition: null },
        { key: "s2", name: "Ship Device", stepType: "AutoTask", scope: "Plan", flowDefinitionName: null, stage: "Order Shipping" },
        { key: "s3", name: "Notify Partner", stepType: "Callout", scope: "Plan", integrationDefinition: null, stage: "Order Shipping" },
        { key: "s4", name: "Site Install", stepType: "ManualTask", scope: "Plan", assignedTo: null, taskAllocationType: "RoundRobin", stage: "Order Installation" },
        { key: "s5", name: "Customer Window", stepType: "Pause", scope: "Plan", stage: "Order Installation" },
        { key: "s6", name: "Quality Check", stepType: "ManualTask", scope: "Plan", assignedTo: null, taskAllocationType: "RoundRobin", stage: "Order Activation" },
        { key: "s7", name: "Service Live", stepType: "Milestone", scope: "Plan", stage: "Order Activation" },
      ],
      dependencies: [
        { step: "s2", dependsOn: "s1", scope: "Plan" }, { step: "s3", dependsOn: "s1", scope: "Plan" },
        { step: "s4", dependsOn: "s2", scope: "Plan" }, { step: "s5", dependsOn: "s3", scope: "Plan" },
        { step: "s6", dependsOn: "s4", scope: "Plan" }, { step: "s6", dependsOn: "s5", scope: "Plan" }, { step: "s6", dependsOn: "s1", scope: "Plan" },
        { step: "s7", dependsOn: "s6", scope: "Plan" },
      ],
      scenarios: [{ name: "Order (Add)", product: null, actions: ["Add"] }],
      jeopardyRules: [], falloutRules: [],
      workspace: { name: "Order Workspace", description: "Credit → Shipping → Installation → Activation" },
    }),
  },
];
