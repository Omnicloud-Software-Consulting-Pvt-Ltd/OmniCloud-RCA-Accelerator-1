import type { PromptGuideExample } from "@/lib/ai/promptGuideConfig";

/**
 * A worked, linked example ("recipe") for building an Anchor usage product — the only usage model type the app supports. Every step's prompt uses
 * the exact names created by the earlier steps of the same recipe, so a recipe can be run top to bottom and tested.
 *
 * Each recipe follows the patterns verified live in p13 on 2026-11-18 , including the Salesforce rules in
 * lib/usage/modelRules.ts. Org-specific names (tax policy, billing policy,
 * aggregation / refresh / rollover policies) are the p10/p13 names — the steps say to swap in your org's own.
 *
 * Static content: shown by the Usage Prompt Guides (lib/ai/promptGuides/usage.ts) and the recipes panel on Configure Usage Product.
 */

export interface UsageRecipeStep {
  /** Where in the app: sidebar page → card / button. */
  where: string;
  /** Registry module the prompt is typed into (null for steps without an AI prompt, e.g. Set Active / Validate / Activate). */
  moduleKey: string | null;
  /** Prompt to paste into that page's AI box (null = do the listed actions instead). */
  prompt: string | null;
  /** What to do instead of / in addition to the prompt. */
  actions?: string[];
  /** What to check in the form before saving. */
  checks?: string[];
  /** Earlier records this step uses (the links between steps). */
  uses?: string[];
  /** Skip note, e.g. "Already created in Example A". */
  skipIf?: string;
}

export interface UsageRecipe {
  id: "anchor";
  letter: string;
  title: string;
  /** Product2.UsageModelType API value and its label. */
  model: string;
  modelLabel: string;
  summary: string;
  /** Real-life equivalent, to explain when to choose this model. */
  whenToUse: string;
  dependsOn?: string;
  steps: UsageRecipeStep[];
  /** What Salesforce shows in the quote line's Manage Usage Resources when it worked. */
  expected: string[];
}

const ORG_NAMES = "\"Tax Policy for LE\" and \"Billing Policy - Advance\" are the p10/p13 names — use your org's tax and billing policy.";
const AGG = "\"Default Usage Resource Billing Policy\" is the p10/p13 aggregation policy — use your org's (Usage Policies → Usage Aggregation Policies).";
const ACTIVATE_TAIL = [
  "Step 11 Validate → Validate in Salesforce. Expect \"passed\" (a Draft-grant warning is fine).",
  "Step 12 Activate → Activate in Salesforce → Activate.",
  "Same screen, Pricing & rating lookup tables → Refresh … table(s) in Salesforce → Refresh, and wait for \"Every table includes the latest prices and rates\".",
];
const quoteStep = (name: string, products: string[]): UsageRecipeStep => ({
  where: "Quotes → Create Quote",
  moduleKey: null,
  prompt: `Create a quote named "${name}" for account "<your account>", Standard Price Book, start date today, expiration date 30 days from today.`,
  actions: [
    `Next: Add Line Items → search and Add ${products.map(p => `"${p}"`).join(" and ")} → wait for "Resolving product configuration…" to finish.`,
    "Preview → Create Quote.",
    "Quote History → open the quote → Price in Salesforce.",
    "In Salesforce: open the quote → the line's ▾ menu → Manage Usage Resources.",
  ],
  checks: ["Effective dates of the usage records must be on or before the quote start date — \"effective from today\" (or earlier) is safe."],
});

export const USAGE_RECIPES: UsageRecipe[] = [
  {
    id: "anchor", letter: "A", title: "SMS Gateway — Anchor", model: "Anchor", modelLabel: "Anchor",
    summary: "₹199 a month including 5,000 SMS; every SMS above that is charged at ₹0.25.",
    whenToUse: "A subscription with included usage and pay-as-you-go overage — like a phone plan with included minutes, or a SaaS plan with included API calls.",
    steps: [
      { where: "Units of Measure → Create Unit of Measure card", moduleKey: "um-units-of-measure",
        prompt: "Create a unit of measure named \"SMS MESSAGES\", unit code SMSMSG, type Count, conversion factor 1, unit of measure class Count, status Active, description \"Outbound SMS messages\"." },
      { where: "Usage Resources → Create Usage Resource card", moduleKey: "um-usage-resources",
        prompt: "Create a usage resource named \"SMS Messages\", code SMS_MESSAGES, category Usage, unit of measure SMS MESSAGES, unit of measure class Count, usage aggregation policy \"Default Usage Resource Billing Policy\", status Draft.",
        uses: ["Unit SMS MESSAGES (step 1)"], checks: ["Status must be Draft — Salesforce only creates usage resources in Draft.", AGG] },
      { where: "Usage Policies → Create Rating Frequency Policy card", moduleKey: "um-rating-frequency-policies",
        prompt: "Create a rating frequency policy named \"SMS Monthly Rating\" with rating period Monthly." },
      { where: "Usage Products → Create Usage Product card", moduleKey: "um-usage-products",
        prompt: "Create a usage product named \"OmniCloud SMS Gateway\", product code UM-SMS-GATEWAY, active, usage model type Anchor, tax policy \"Tax Policy for LE\", billing policy \"Billing Policy - Advance\".\nAdd the product selling model option \"Term Based - Monthly\" as the default.\nAdd a product usage resource for \"SMS Messages\", status Draft, effective from today.\nUnder it add a usage grant labelled \"SMS Monthly Grant\", type Grant, quantity 5000, unit of measure class Count, unit of measure SMS MESSAGES, validity period unit None, drawdown order Expiring First, status Draft, effective from today.\nAdd a product usage resource policy with overage policy \"Overage Chargeable - Yes\", rating frequency policy \"SMS Monthly Rating\", aggregation policy \"Default Usage Resource Billing Policy\".",
        uses: ["Usage resource SMS Messages (step 2)", "Unit SMS MESSAGES (step 1)", "Rating policy SMS Monthly Rating (step 3)"],
        checks: ["Usage Model Type = Anchor.", "Effective Start Date on the resource and grant = today, 12:00 AM.", ORG_NAMES] },
      { where: "Usage Products → Create Price Book Entry card", moduleKey: "um-pricebook-entries",
        prompt: "Create a price book entry in Standard Price Book for product \"OmniCloud SMS Gateway\" with selling model \"Term Based - Monthly\", list price 199, active.",
        uses: ["Product OmniCloud SMS Gateway (step 4)"] },
      { where: "Rate Cards → Create Rate Card card", moduleKey: "um-rate-cards",
        prompt: "Create a rate card named \"SMS Gateway Rate Card\", type Base, effective from today, with one rate card entry: product \"OmniCloud SMS Gateway\", selling model \"Term Based - Monthly\", usage resource \"SMS Messages\", rate 0.25, negotiable, rate unit of measure INR, status Draft, effective from today.",
        uses: ["Product (step 4)", "Usage resource (step 2)"], checks: ["Rate Unit of Measure = INR (the org currency), never SMS MESSAGES."] },
      { where: "Rate Cards → Assign Rate Card to Price Book card", moduleKey: "um-price-book-rate-cards",
        prompt: "Attach rate card \"SMS Gateway Rate Card\" to Standard Price Book.", uses: ["Rate card (previous step)"] },
      { where: "Usage Policies → Create Usage Product Grant Binding Policy card", moduleKey: "um-grant-binding-policies",
        prompt: "Create a usage product grant binding policy named \"SMS Gateway Grants\" for product \"OmniCloud SMS Gateway\" with binding type Self.", uses: ["Product (step 4)"] },
      { where: "Configure Usage Product → search UM-SMS-GATEWAY → select it", moduleKey: null, prompt: null,
        actions: ["Set Active on the Draft rows in step 5 Usage Resources, step 6 Product Usage Resources and step 9 Rates (each can't go back to Draft).", "Step 10 Review: no red items.", ...ACTIVATE_TAIL] },
      quoteStep("SMS Gateway Quote", ["OmniCloud SMS Gateway"]),
    ],
    expected: ["SMS Messages · Grant Quantity 5,000 SMS MESSAGES · Applicable Rate 0.25 INR", "Binding Type: Self"],
  },
];

/** Every recipe step that is typed into a given module's AI box, as Prompt Guide examples ("Example A · step 4 of 10 — …"). */
export function recipeExamplesFor(moduleKey: string): PromptGuideExample[] {
  const out: PromptGuideExample[] = [];
  for (const r of USAGE_RECIPES) r.steps.forEach((s, i) => {
    if (s.moduleKey !== moduleKey || !s.prompt) return;
    out.push({
      label: `Example ${r.letter} · ${r.modelLabel} · step ${i + 1} of ${r.steps.length} — ${r.title}`,
      prompt: s.prompt,
      details: [...(s.skipIf ? [`Skip if: ${s.skipIf}`] : []), ...(s.uses?.length ? [`Uses: ${s.uses.join("; ")}`] : []), ...(s.checks ?? []), ...(r.dependsOn ? [`Depends on ${r.dependsOn}`] : [])],
    });
  });
  return out;
}
