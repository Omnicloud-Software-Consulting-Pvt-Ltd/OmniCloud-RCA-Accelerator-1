/**
 * Prompt-guide examples (2026-12-09): every guide in Core CRM, Revenue Cloud, Billing, Tax and Asset Lifecycle shows 3–5
 * examples — at least one continuing the Northwind storyline and (where the guide works on demo-org data) one on records that
 * exist in a Salesforce demo org. Ramp, Usage Management and DRO keep their own examples and are not checked here.
 *
 * Run: `npx tsx --test lib/ai/promptGuides/storyline.test.ts`
 */
import test from "node:test";
import assert from "node:assert/strict";
import { promptGuideConfig, type PromptGuideConfig } from "@/lib/ai/promptGuideConfig";
import { billingPromptGuides } from "./billing";
import { crmPromptGuide } from "./crm";
import { pricingPromptGuides } from "./pricing";
import { taxConfigPromptGuides } from "./taxConfig";
import { assetLifecyclePromptGuides } from "./assetLifecycle";
import { DEMO_LABEL, STORY, STORY_LABEL } from "./storyline";
import { CRM_OBJECT_IDS } from "@/lib/crm/objects";

const examples = (g: PromptGuideConfig) => [g.example, g.multipleExample, ...(g.moreExamples ?? [])].filter(Boolean) as NonNullable<PromptGuideConfig["example"]>[];

const IN_SCOPE: Record<string, PromptGuideConfig> = {
  ...Object.fromEntries(CRM_OBJECT_IDS.map(id => [`crm.${id}`, crmPromptGuide(id)])),
  ...Object.fromEntries((["product", "productMulti", "attribute", "bundle", "quote", "order", "contract", "billing"] as const).map(k => [k, promptGuideConfig[k]])),
  ...Object.fromEntries(Object.entries(billingPromptGuides).map(([k, v]) => [`billing.${k}`, v])),
  ...Object.fromEntries(Object.entries(pricingPromptGuides).map(([k, v]) => [`pricing.${k}`, v])),
  ...Object.fromEntries(Object.entries(taxConfigPromptGuides).filter(([k]) => k !== "taxObject").map(([k, v]) => [`tax.${k}`, v])),
  ...Object.fromEntries(Object.entries(assetLifecyclePromptGuides).map(([k, v]) => [`lifecycle.${k}`, v])),
};

test("every in-scope guide has 3–5 examples, at least one from the Northwind story, and no leftover placeholder customers", () => {
  for (const [key, g] of Object.entries(IN_SCOPE)) {
    const all = examples(g);
    assert.ok(all.length >= 3 && all.length <= 5, `${key}: ${all.length} examples`);
    assert.ok(all.some(e => e.label?.startsWith(STORY_LABEL)), `${key}: has a Northwind story example`);
    for (const e of all) assert.doesNotMatch(e.prompt, /Acme|Laptop Pro 15|Enterprise Widget|DOC-…/, `${key}: "${e.prompt}"`);
  }
});

test("guides that work on demo-org records also show at least one demo-org example", () => {
  const storyOnly = new Set(["tax.tax-engines", "tax.tax-policies", "tax.tax-treatments", "tax.tax-rates", "tax.geo-countries", "tax.geo-states", "tax.legal-entities", "lifecycle.renew"]);
  for (const [key, g] of Object.entries(IN_SCOPE)) {
    if (storyOnly.has(key) || key === "crm.leads" || key === "crm.catalogs") continue;
    assert.ok(examples(g).some(e => e.label?.startsWith(DEMO_LABEL)), `${key}: has a demo-org example`);
  }
});

test("story names carry across modules (the names one guide creates are the names the next guide uses)", () => {
  const text = (g: PromptGuideConfig) => examples(g).map(e => e.prompt).join("\n");
  assert.match(text(crmPromptGuide("accounts")), new RegExp(`Create an account ${STORY.account}`));
  for (const k of ["contacts", "opportunities", "cases"] as const) assert.match(text(crmPromptGuide(k)), new RegExp(STORY.account));
  assert.match(text(promptGuideConfig.product), new RegExp(`Create ${STORY.laptop} .*catalog ${STORY.catalog}`));
  for (const g of [promptGuideConfig.attribute, promptGuideConfig.bundle, pricingPromptGuides.attributeBasedPricing, pricingPromptGuides.volumeBasedPricing, taxConfigPromptGuides.taxConfigure, assetLifecyclePromptGuides.amend]) assert.match(text(g), new RegExp(STORY.laptop));
  assert.match(text(promptGuideConfig.quote), new RegExp(`${STORY.quote} for ${STORY.account}, opportunity ${STORY.opportunity}`));
  assert.match(text(promptGuideConfig.order), new RegExp(`bill to ${STORY.contact}`));
  assert.match(text(billingPromptGuides.assignPolicy), new RegExp(STORY.billingPolicy));
  assert.match(text(taxConfigPromptGuides["tax-treatments"]), new RegExp(`${STORY.taxTreatment} on ${STORY.taxPolicy} using ${STORY.taxEngine}`));
  assert.match(text(assetLifecyclePromptGuides.renew), new RegExp(`Renew ${STORY.support} for ${STORY.account}`));
});
