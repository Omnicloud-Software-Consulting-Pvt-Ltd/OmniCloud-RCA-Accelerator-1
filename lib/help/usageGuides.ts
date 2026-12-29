import type { ModuleGuide, ModuleGuideConcept } from "./moduleGuides";

/**
 * "Learn about this module" for the Usage Management pages (sidebar group "usage", keys "um:<sidebar item id>"). Static content that
 * matches what the app does; per-model rules were verified live in p13 (2026-11-18). Linked prompts: lib/usage/recipes.ts.
 */

const UM_FLOW = ["Units of Measure", "Usage Resource (Draft)", "Usage Policies", "Usage Product (+ grant, policy)", "Price", "Rate Card + Entry (INR)", "Attach to Price Book", "Grant Binding (optional)", "Set Active → Validate → Activate", "Refresh lookup tables", "Quote"];

const UM_CONCEPTS: ModuleGuideConcept[] = [
  { term: "Usage model type", meaning: "Anchor — a subscription with included usage and overage. It is the only usage model type this app supports." },
  { term: "Usage resource", meaning: "What is consumed (SMS, API requests, minutes)." },
  { term: "Product usage resource", meaning: "The link between a product and a usage resource. It is what makes a product usage-billable." },
  { term: "Grant", meaning: "Usage included with the product (type Grant), per period." },
  { term: "Rate card entry", meaning: "The price per unit of usage, in the org currency (INR) — what Manage Usage Resources shows as the Applicable Rate." },
  { term: "Price book rate card", meaning: "Links a rate card to the price book the product is sold from. Without it, validation fails." },
  { term: "Lookup (decision) tables", meaning: "Salesforce caches prices and rates in decision tables; refresh them after adding prices or rates, or quotes can't find them." },
];

const prereqProduct = "A product needs its units (1), usage resource (2) and the policies it references (3) first.";

export const USAGE_MGMT_GUIDES: Record<string, ModuleGuide> = {
  "um:usage-management": {
    title: "Usage Management",
    summary: "Build and sell usage-based products: a fixed price plus charges for what the customer actually consumes.",
    why: "Many products are priced on consumption — SMS sent, API calls, minutes streamed. Usage Management lets you include an allowance with an Anchor product and charge overage at a rate per unit.",
    where: "Salesforce Revenue Cloud Usage Management (Product2.UsageModelType, UsageResource, ProductUsageResource, ProductUsageGrant, the usage policies, RateCard / RateCardEntry, PriceBookRateCard), validated and activated through Salesforce's Usage Product Validation and Activation APIs.",
    how: [
      "The sidebar is in creation order: each page only needs records from the pages above it.",
      "Configure Usage Product walks one product through every step, validates it with Salesforce and activates it — with step-by-step example prompts for each usage model.",
      "A quote shows the product's fixed list price; the usage terms (grant, rate, binding) appear in the quote line's Manage Usage Resources in Salesforce.",
      "After the sale, usage records flow through Consumption Management to the invoice.",
    ],
    prerequisites: ["Usage Management enabled in the org.", "A price book, selling models, and tax / billing policies for quoting and ordering.", "An INR (org currency) unit of measure in the Currency class for rates."],
    next: ["Open Configure Usage Product and follow Example A (Anchor)."],
    connects: ["Products and price books", "Quotes and orders (Manage Usage Resources)", "Assets and entitlements", "Billing (usage billing schedules)"],
    concepts: UM_CONCEPTS,
    flow: UM_FLOW,
  },
  "um:usage-setup": {
    title: "Configure Usage Product",
    summary: "The guided path for one usage product: pick or create it, add every usage record, then Salesforce validation and activation.",
    why: "Usage products need many linked records in a strict order, and Salesforce only accepts them in specific states. This page shows what's missing and fixes it in order.",
    where: "Runs Salesforce's Usage Product Validation and Activation APIs and refreshes the pricing / rating decision tables.",
    how: [
      "Step 1: select a product, or create one — the \"Usage product examples\" panel gives every prompt for an Anchor product.",
      "Steps 2–9: each step lists the product's records and creates missing ones; Set Active promotes Draft records (they can't go back to Draft).",
      "Step 10 Review shows the app's checks (Draft records, missing rates, rate cards not attached to a price book).",
      "Step 11 Validate runs Salesforce's validation; Step 12 Activate activates the product and offers to refresh the lookup tables.",
    ],
    prerequisites: [prereqProduct],
    next: ["Create a quote for the product and check Manage Usage Resources on the line."],
    connects: ["Every Usage Management page", "Quotes"],
    flow: UM_FLOW,
  },
  "um:usage-units": {
    title: "Units of Measure",
    summary: "The units usage is counted in (SMS MESSAGES, API REQUESTS) and the currency unit rates are charged in (INR).",
    why: "Every usage resource, grant and rate needs a unit. Rates must use a Currency unit, not the usage unit.",
    where: "UnitOfMeasure and UnitOfMeasureClass (type Usage, or Currency for the rate currency).",
    how: ["Create the unit in a class (Count, Data…).", "New classes are created in Draft and activated afterwards."],
    prerequisites: ["None — this is the first step."],
    next: ["Usage Resources."],
    connects: ["Usage Resources", "Grants", "Rate Card Entries (rate unit)"],
  },
  "um:usage-resources": {
    title: "Usage Resources",
    summary: "What customers consume (category Usage).",
    why: "Usage is recorded, granted and rated per resource.",
    where: "UsageResource — created in Draft, set Active from Configure Usage Product.",
    how: ["Pick the unit and unit class from step 1.", "Add an aggregation policy (how usage is summed)."],
    prerequisites: ["Its unit of measure (1)."],
    next: ["Usage Policies."],
    connects: ["Product Usage Resources", "Rate Card Entries", "Consumption Management"],
  },
  "um:usage-policies": {
    title: "Usage Policies",
    summary: "Rules for how usage is summed, rated, charged and granted.",
    why: "Policies decide what happens to consumption: how often it's priced, whether overage is charged, whether grants reset or roll over.",
    where: "Rating Frequency, Usage Overage, Usage Aggregation, Grant Refresh, Grant Rollover and Grant Binding policies.",
    how: [
      "Anchor: rating frequency + overage + aggregation on the product usage resource policy; binding Self.",
    ],
    prerequisites: ["A usage resource (2) for resource-level policies."],
    next: ["Usage Products — reference the policies by name."],
    connects: ["Usage Products", "Product Usage Grants"],
  },
  "um:usage-products": {
    title: "Usage Products",
    summary: "The product with its usage model type, selling model, usage resource link, grant and policy — then its price.",
    why: "This is what's sold. The usage model type decides how the usage is charged.",
    where: "Product2 (UsageModelType) with ProductSellingModelOption, ProductUsageResource, ProductUsageGrant, ProductUsageResourcePolicy; PricebookEntry for the price.",
    how: ["Create the product and its children in one request.", "Add the list price with the Create Price Book Entry card (it can't be added in the same request)."],
    prerequisites: [prereqProduct],
    next: ["Rate Cards, then Configure Usage Product."],
    connects: ["Rate Cards", "Quotes", "Configure Usage Product"],
  },
  "um:usage-product-resources": {
    title: "Product Usage Resources",
    summary: "The links between products and the resources they consume (usually created with the product).",
    why: "Without this link a product isn't usage-billable.",
    where: "ProductUsageResource — Draft first, then Set Active (it can't go back).",
    how: ["Associate the resource the product consumes; its grant and policy go under it."],
    prerequisites: ["The product and the usage resource."],
    next: ["Grants and policies under it."],
    connects: ["Usage Products", "Grants", "Policies"],
  },
  "um:usage-grants": {
    title: "Product Usage Grants",
    summary: "Included usage (type Grant) per period.",
    why: "Grants are what the customer gets with the product — drawn down before overage is charged.",
    where: "ProductUsageGrant, with drawdown order, validity and optional refresh / rollover policies.",
    how: ["Grants can stay Draft — activation sets them Active."],
    prerequisites: ["A product usage resource."],
    next: ["Rates."],
    connects: ["Grant Refresh / Rollover policies", "Entitlements after the order"],
  },
  "um:usage-rate-cards": {
    title: "Rate Cards",
    summary: "The usage price list and its link to the price book.",
    why: "The Applicable Rate on the quote comes from here.",
    where: "RateCard (Base / Tier / Attribute) and PriceBookRateCard.",
    how: ["Base card with a flat rate in INR, or a Tier card whose entries use tier adjustments (Override) instead of a rate.", "Always attach the card to the price book."],
    prerequisites: ["The product and usage resource."],
    next: ["Configure Usage Product: Set Active, Validate, Activate, refresh lookup tables."],
    connects: ["Price Books", "Quotes (Applicable Rate)"],
  },
  "um:usage-rate-card-entries": {
    title: "Rate Card Entries",
    summary: "The per-unit rate for a product + usage resource + selling model, in the org currency.",
    why: "This is the actual usage price.",
    where: "RateCardEntry (Draft → Active) with optional tier / attribute adjustments.",
    how: ["Rate unit = INR, never the usage unit.", "The selling model must match the product's."],
    prerequisites: ["A rate card (7)."],
    next: ["Set Active, then refresh the lookup tables."],
    connects: ["Rate Cards", "Decision tables", "Quotes"],
  },
  "um:usage-consumption": {
    title: "Consumption Management",
    summary: "After the sale: the usage customers sent, how it was summed, drawn from grants, priced, and what they owe.",
    why: "To monitor and troubleshoot usage — how much a customer used, what's left of their allowance, and why they were charged.",
    where: "Transaction journals → usage summaries → entitlement accounts / buckets / entries → ratable summaries → liable summaries → billing. Read-only; Salesforce's usage processing creates them.",
    how: ["Entitlements are created when an order with usage products is activated.", "Summaries appear only when usage records are sent and Salesforce's usage processing runs."],
    prerequisites: ["An activated order with usage products, and usage records sent to Salesforce."],
    next: ["Invoices include the usage charges."],
    connects: ["Orders and assets", "Billing and invoices"],
  },
};
