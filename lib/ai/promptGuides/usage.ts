import { promptGuideConfig, type PromptGuideConfig, type PromptGuideField } from "@/lib/ai/promptGuideConfig";
import { recipeExamplesFor } from "@/lib/usage/recipes";

/**
 * Prompt guides for each Usage Management page's AI box (BillingCreateWorkspace with a um-* module). Each page gets its own required /
 * optional fields, the errors Salesforce actually returned in p13 testing (2026-11-17/18), and — as examples — that page's step from every
 * linked recipe in lib/usage/recipes.ts, so "Example A step 2" here uses the unit created by "Example A step 1" on the Units page.
 */

const BASE = promptGuideConfig.usage;
const ORDER = "Create in this order (sidebar): 1 Units of Measure → 2 Usage Resources → 3 Usage Policies → 4 Usage Products (+ price) → 7 Rate Cards (+ attach to price book) → grant binding policy → Configure Usage Product (Set Active, Validate, Activate, refresh lookup tables) → Quote.";

interface PageGuide { title: string; whatItCreates: string; required: PromptGuideField[]; optional: PromptGuideField[]; prerequisites?: string[]; errors?: string[]; next?: string[]; notes?: string[] }

const PAGES: Record<string, PageGuide> = {
  "um-units-of-measure": {
    title: "Unit of Measure", whatItCreates: "A unit usage is counted in (SMS MESSAGES, API REQUESTS, GB) or a currency unit rates are charged in (INR).",
    required: [{ label: "Name and unit code", hint: "e.g. \"SMS MESSAGES\", code SMSMSG." }, { label: "Unit of measure class", hint: "Count / Data / Storage for usage; Currency for INR." }, { label: "Type and conversion factor", hint: "Count, factor 1 for a base unit." }],
    optional: [{ label: "Description, status", hint: "Active when the class is Active." }],
    next: ["Create the usage resource measured in this unit (Usage Resources)."],
    notes: ["Rates are charged in a CURRENCY unit (INR), not the usage unit — make sure the org has an INR unit in the Currency class."],
  },
  "um-unit-of-measure-classes": {
    title: "Unit of Measure Class", whatItCreates: "A family of units (type Usage, or Currency for INR).",
    required: [{ label: "Name, code and type", hint: "Usage, or Currency for the rate currency." }],
    optional: [{ label: "Base / default unit", hint: "Set after the class's units exist." }],
    errors: ["\"You can create the record when it's in Draft status only\" — create the class in Draft, then set it Active."],
  },
  "um-usage-resources": {
    title: "Usage Resource", whatItCreates: "The thing customers consume (SMS Messages, API Requests).",
    required: [{ label: "Name and code" }, { label: "Category", hint: "Usage." }, { label: "Unit of measure + unit class", hint: "From step 1." }],
    optional: [{ label: "Usage aggregation policy", hint: "How usage is summed — e.g. \"Default Usage Resource Billing Policy\"." }],
    prerequisites: ["The unit of measure and its class (Units of Measure)."],
    errors: ["\"Status must be Draft when a Usage Resource is created\" — Salesforce only accepts Draft; set it Active in Configure Usage Product (step 5)."],
    next: ["Usage Policies (rating frequency, overage, aggregation), then Usage Products."],
  },
  "um-rating-frequency-policies": {
    title: "Rating Frequency Policy", whatItCreates: "How often usage is priced — Daily or Monthly. Used by Anchor products.",
    required: [{ label: "Name and rating period", hint: "Monthly or Daily." }], optional: [{ label: "Rating delay", hint: "Wait for late usage before rating." }],
    next: ["Reference it in the usage product's product usage resource policy (Usage Products)."],
  },
  "um-overage-policies": {
    title: "Usage Overage Policy", whatItCreates: "Whether usage above the included grant is charged (Overage Chargeable Yes / No). Used by Anchor products.",
    required: [{ label: "Name and Overage Chargeable", hint: "Yes or No." }], optional: [],
    notes: ["Most orgs already have \"Overage Chargeable - Yes\" and \"Overage Chargeable - No\" — reuse them."],
  },
  "um-aggregation-policies": {
    title: "Usage Aggregation Policy", whatItCreates: "How raw usage records are added up before rating (e.g. Sum, daily).",
    required: [{ label: "Name, method and period" }], optional: [],
    notes: ["Reuse the org's default (p10/p13: \"Default Usage Resource Billing Policy\") unless you need a different method."],
  },
  "um-grant-refresh-policies": {
    title: "Grant Refresh (Renewal) Policy", whatItCreates: "Resets a grant every period (e.g. monthly).",
    required: [{ label: "Name, code, renewal allowed, frequency" }], optional: [],
    notes: ["Attach it to a grant (Renewal Policy) — e.g. an allowance that resets every month."],
  },
  "um-grant-rollover-policies": {
    title: "Grant Rollover Policy", whatItCreates: "Lets unused grant units carry into the next period.",
    required: [{ label: "Name, code, rollover allowed, rollover expiry" }], optional: [{ label: "Maximum rollover count" }],
    notes: ["Attach it to a grant (Rollover Policy)."],
  },
  "um-grant-binding-policies": {
    title: "Usage Product Grant Binding Policy", whatItCreates: "Where a product's grants are bound: Self (this product) or Target (another product / account / contract).",
    required: [{ label: "Name, product and binding type" }, { label: "Grant binding target type", hint: "Required when the type is Target — Product for a pack topping up an anchor." }], optional: [],
    errors: ["\"Select a Product with the Usage Model Type as Anchor…\" — binding policies are for Anchor products.", "\"Complete this field: Grant Binding Target\" — set a target type for Target."],
  },
  "um-usage-products": {
    title: "Usage Product", whatItCreates: "The product (with its usage model type), its selling model, the product usage resource(s), the grant and the product usage resource policy — all in one request.",
    required: [{ label: "Name, product code, usage model type", hint: "Anchor (the only usage model type this app supports)." }, { label: "Selling model", hint: "e.g. \"Term Based - Monthly\"." }, { label: "Usage resource + effective date", hint: "Created in step 2; \"effective from today\"." }],
    optional: [{ label: "Grant", hint: "Type Grant (included usage)." }, { label: "Policy", hint: "Overage + rating frequency + aggregation." }, { label: "Tax and billing policy", hint: "Needed to quote and order." }],
    prerequisites: ["Units (1), usage resources (2) and the policies the product references (3)."],
    errors: [
    ],
    next: ["Add the price (Create Price Book Entry card), then Rate Cards."],
    notes: ["A list price can't be added in the same request — add it next with the Create Price Book Entry card."],
  },
  "um-pricebook-entries": {
    title: "Price Book Entry", whatItCreates: "The product's fixed price for a selling model (₹199 / month).",
    required: [{ label: "Product, price book, selling model, list price" }], optional: [],
    notes: ["This is what the quote shows as the list price. Usage charges come from the rate card."],
  },
  "um-rate-cards": {
    title: "Rate Card (+ entries)", whatItCreates: "The usage price list, with its rate card entries (and tier adjustments for Tier cards).",
    required: [{ label: "Name, type, effective from", hint: "Base (flat rate) or Tier (tier adjustments)." }, { label: "Entry: product, selling model, usage resource, rate unit INR", hint: "Rate on Base cards; tier adjustment (Override) on Tier cards." }],
    optional: [{ label: "Negotiable, effective to" }],
    errors: ["\"Wrong Unit Of Measure Type\" — the rate unit must be INR (currency), not the usage unit.", "\"Rate Not Allowed\" — Tier entries have no flat rate; use a tier adjustment."],
    next: ["Attach the card to the price book (Assign Rate Card to Price Book card) — otherwise validation fails with UsageRating_ProductPBRC_Pricebook_Mismatch."],
  },
  "um-price-book-rate-cards": {
    title: "Price Book Rate Card", whatItCreates: "Links a rate card to the price book the product is sold from.",
    required: [{ label: "Price book and rate card" }], optional: [],
    errors: ["Without it: UsageRating_ProductPBRC_Pricebook_Mismatch at validation."],
  },
  "um-rate-card-entries": {
    title: "Rate Card Entry", whatItCreates: "One per-unit rate for a product + usage resource + selling model on a rate card.",
    required: [{ label: "Rate card, usage resource, product, selling model, rate unit (INR), status Draft" }], optional: [{ label: "Rate", hint: "Base cards only." }],
    errors: ["Status must be Draft on create; Set Active in Configure Usage Product (step 9)."],
  },
  "um-product-usage-grants": {
    title: "Product Usage Grant", whatItCreates: "Included usage (type Grant), with drawdown order, validity and optional refresh / rollover policies.",
    required: [{ label: "Product usage resource, type, quantity, unit class, effective start" }], optional: [{ label: "Renewal (refresh) and rollover policy" }],
    notes: ["Usually created with the product (Usage Products). A Draft grant is set Active by Salesforce's activation."],
  },
  "um-product-usage-resources": {
    title: "Product Usage Resource", whatItCreates: "Links a usage resource to a product (usually created with the product).",
    required: [{ label: "Product, usage resource, effective start" }], optional: [],
  },
};

/** The Prompt Guide for a Usage Management page's AI box. */
export function usagePromptGuide(moduleKey: string): PromptGuideConfig {
  const page = PAGES[moduleKey];
  const examples = recipeExamplesFor(moduleKey);
  if (!page) return examples.length ? { ...BASE, example: examples[0], multipleExample: undefined, moreExamples: examples.slice(1) } : BASE;
  return {
    ...BASE,
    title: `AI Prompt Guide — ${page.title}`,
    whatItCreates: `${page.whatItCreates} Nothing is created until you review the form, Validate and click Create in Salesforce.`,
    requiredFields: page.required,
    optionalFields: page.optional,
    capabilities: [page.whatItCreates, ORDER],
    example: examples[0] ?? BASE.example,
    multipleExample: undefined,
    moreExamples: examples.slice(1),
    multipleNote: examples.length ? "The examples are linked: Example A's step here uses the records created by Example A's earlier steps. Run one example top to bottom (full list: Configure Usage Product → Usage product examples)." : BASE.multipleNote,
    prerequisites: page.prerequisites,
    commonErrors: page.errors,
    nextSteps: page.next,
    notes: [...(page.notes ?? []), ...(BASE.notes ?? [])],
  };
}
