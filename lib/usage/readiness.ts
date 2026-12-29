import type { UsageProductConfig, UsageReadinessCheck } from "./types";
import { usageModelIssues } from "./modelRules";
import { isSupportedUsageModel } from "./modules";

/**
 * App-side completeness checks for a usage product's configuration, run on what Salesforce returned. They point the user at the
 * guided-setup step that fixes each gap. They are NOT Salesforce's validation — the guided setup always runs Salesforce's Usage
 * Product Validation API before activation, and only that result decides whether activation is offered.
 */
export function usageReadiness(c: UsageProductConfig): UsageReadinessCheck[] {
  const out: UsageReadinessCheck[] = [];
  const model = c.product.usageModelType;
  const add = (x: UsageReadinessCheck) => out.push(x);

  add(!model
    ? { id: "model", status: "error", label: "Usage model type", detail: "The product has no Usage Model Type — set it to Anchor.", step: "model" }
    : isSupportedUsageModel(model)
      ? { id: "model", status: "ok", label: "Usage model type", detail: `${c.product.usageModelLabel ?? model}`, step: "model" }
      : { id: "model", status: "error", label: "Usage model type", detail: `${c.product.usageModelLabel ?? model} isn't supported in this app — only Anchor usage products can be configured.`, step: "model" });

  add(c.sellingModels.length
    ? { id: "selling-models", status: "ok", label: "Selling models", detail: c.sellingModels.map(s => s.name ?? s.modelId).join(", "), step: "selling-models" }
    : { id: "selling-models", status: "warning", label: "Selling models", detail: "No Product Selling Model Option — the product can't be quoted or ordered.", step: "selling-models" });

  add(c.resources.length
    ? { id: "resources", status: "ok", label: "Product usage resources", detail: `${c.resources.length} usage resource${c.resources.length === 1 ? "" : "s"} associated`, step: "associations" }
    : { id: "resources", status: "error", label: "Product usage resources", detail: "No usage resource is associated with the product.", step: "associations" });

  // The same usage resource associated twice with one product is almost always a duplicate.
  const seen = new Map<string, number>();
  for (const r of c.resources) if (r.resource) seen.set(r.resource.id, (seen.get(r.resource.id) ?? 0) + 1);
  const dupes = c.resources.filter(r => r.resource && (seen.get(r.resource.id) ?? 0) > 1).map(r => r.resource!.name ?? r.resource!.id);
  if (dupes.length) add({ id: "duplicates", status: "warning", label: "Duplicate associations", detail: `Associated more than once: ${[...new Set(dupes)].join(", ")}.`, step: "associations" });

  const noUnit = c.resources.filter(r => r.resource && !r.resource.defaultUnit && !r.resource.unitClass);
  if (noUnit.length) add({ id: "units", status: "warning", label: "Units of measure", detail: `No unit class or default unit on: ${noUnit.map(r => r.resource!.name).join(", ")}.`, step: "units" });

  if (isSupportedUsageModel(model)) {
    const withoutGrant = c.resources.filter(r => r.grants.length === 0);
    if (c.resources.length && withoutGrant.length === c.resources.length) {
      add({ id: "grants", status: "info", label: "Product usage grants", detail: "No grant: every unit consumed is rated (no included usage).", step: "grants" });
    } else if (c.resources.length) {
      add({ id: "grants", status: "ok", label: "Product usage grants", detail: `${c.resources.reduce((n, r) => n + r.grants.length, 0)} grant(s)`, step: "grants" });
    }
  }

  const policyCount = c.resources.reduce((n, r) => n + r.policies.length + r.resourcePolicies.length, 0);
  add(policyCount
    ? { id: "policies", status: "ok", label: "Usage policies", detail: `${policyCount} policy assignment(s)`, step: "policies" }
    : { id: "policies", status: "info", label: "Usage policies", detail: "No product- or resource-level policies (aggregation, overage, rating frequency). Salesforce applies its defaults where it has them.", step: "policies" });

  const ratedResources = new Set(c.rateCardEntries.map(e => e.resource?.id).filter(Boolean));
  const unrated = c.resources.filter(r => r.resource && !ratedResources.has(r.resource.id));
  if (c.resources.length) {
    add(unrated.length
      ? { id: "rates", status: "warning", label: "Rate card entries", detail: `No rate card entry for: ${unrated.map(r => r.resource!.name).join(", ")}.`, step: "rates" }
      : { id: "rates", status: "ok", label: "Rate card entries", detail: `${c.rateCardEntries.length} entr${c.rateCardEntries.length === 1 ? "y" : "ies"}`, step: "rates" });
  }
  // Salesforce rule UsageRating_Inconsistent_Effectivity_Period: the rate card must cover the entry's effective period.
  const badPeriod = c.rateCardEntries.filter(e => e.rateCard && ((e.rateCard.effectiveFrom && e.effectiveFrom && e.effectiveFrom < e.rateCard.effectiveFrom) || (e.rateCard.effectiveTo && (!e.effectiveTo || e.effectiveTo > e.rateCard.effectiveTo))));
  // Salesforce rule UsageRating_ProductPBRC_Pricebook_Mismatch (p13 2026-11-17): every rate card used by the product's entries needs a
  // Price Book Rate Card for the price book the product is priced in.
  const linkedCards = new Set(c.priceBookRateCards.map(p => p.rateCard?.id).filter(Boolean));
  const unlinked = [...new Map(c.rateCardEntries.filter(e => e.rateCard && !linkedCards.has(e.rateCard.id)).map(e => [e.rateCard!.id, e.rateCard!.name ?? e.rateCard!.id])).values()];
  if (unlinked.length) add({ id: "price-book-rate-cards", status: "error", label: "Rate card not attached to a price book", detail: `Attach to the product's price book (Rates → Attach a rate card to a price book): ${unlinked.join(", ")}.`, step: "rates" });
  if (badPeriod.length) add({ id: "rate-periods", status: "warning", label: "Rate card periods", detail: `Entry period outside its rate card's period: ${badPeriod.map(e => e.name ?? e.id).join(", ")}.`, step: "rates" });

  // Verified live on p10 (2026-11-17): Salesforce validation REJECTS a Draft product usage resource ("not associated with an active
  // product usage resource") and a Draft rate card entry ("No effective rate card entry…"), so the product can't reach activation until
  // they're Active. Neither can return to Draft afterwards. Draft grants only produce a validation warning, and the Activation API sets
  // them Active itself.
  const draftPurs = c.resources.filter(r => r.status === "Draft");
  if (draftPurs.length) add({ id: "draft-resources", status: "error", label: "Draft usage resource associations", detail: `Salesforce validation requires Active product usage resources: ${draftPurs.map(r => r.purName ?? r.resource?.name ?? r.purId).join(", ")}. Edit each and set Status to Active (it can't go back to Draft).`, step: "associations" });
  const draftRates = c.rateCardEntries.filter(e => e.status === "Draft");
  if (draftRates.length) add({ id: "draft-rates", status: "error", label: "Draft rate card entries", detail: `Salesforce validation requires Active rate card entries: ${draftRates.map(e => e.name ?? e.id).join(", ")}. Edit each and set Status to Active (it can't go back to Draft).`, step: "rates" });
  // A Draft grant is fine for an Anchor product — Salesforce's activation sets it Active.
  const draftGrants = c.resources.flatMap(r => r.grants).filter(g => g.status === "Draft");
  if (draftGrants.length) add({ id: "drafts", status: "info", label: "Draft grants", detail: `${draftGrants.length} grant(s) are Draft — Salesforce's activation sets them Active.`, step: "review" });

  // Usage model rules (lib/usage/modelRules.ts) on what's already in Salesforce — Inactive records don't count. The model itself is
  // checked above, so only the grant / policy rules are added here.
  const modelIssues = usageModelIssues(model, c.resources.map(r => ({ name: r.resource?.name ?? null, category: r.resource?.category ?? null,
    grants: r.grants.filter(g => g.status !== "Inactive").map(g => ({ label: g.label, type: g.type })),
    policies: r.policies.map(p => ({ overage: !!p.overage, ratingFrequency: !!p.ratingFrequency, aggregation: !!p.aggregation, commitment: !!p.commitment })) })));
  modelIssues.filter(m => m.field !== "UsageModelType").forEach((m, i) => add({ id: `model-rule-${i}`, status: "error", label: "Usage model rules", detail: m.message, step: "policies" }));
  return out;
}
