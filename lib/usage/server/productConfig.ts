import type { SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { billingDescribe } from "@/lib/billing/server/discovery";
import { USAGE_MODEL_TYPES } from "@/lib/usage/modules";
import type { UsageProductConfig, UsageProductResource, UsageRateEntry } from "@/lib/usage/types";
import { b, hasObject, idList, n, ref, relField, s, selectFor } from "./soql";

/**
 * READ-ONLY: one usage product's complete Salesforce configuration — selling models, price book entries, product usage resources
 * (with their usage resource, grants, product-level and resource-level policies), rate card entries (by product or by resource) and
 * price book rate cards. Each object is read only when the org has it; missing objects are listed in `unavailable`.
 */
export async function loadUsageProductConfig(client: SalesforceClient, productId: string): Promise<UsageProductConfig> {
  const unavailable: string[] = [];
  const avail = async (o: string) => { const ok = await hasObject(client, o); if (!ok) unavailable.push(o); return ok; };

  const p = await selectFor(client, "Product2", ["Name", "ProductCode", "UsageModelType", "IsActive", "Description"]);
  const prod = (await client.query<Record<string, unknown>>(`SELECT ${p.select} FROM Product2 WHERE Id = ${idList([productId])} LIMIT 1`)).records[0];
  if (!prod) throw Object.assign(new Error("Product not found in this org."), { status: 404 });
  const modelValue = s(prod, "UsageModelType");
  let modelLabel: string | null = USAGE_MODEL_TYPES.find(t => t.value === modelValue)?.label ?? modelValue;
  try {
    const pv = (await billingDescribe(client, "Product2")).fields.find(f => f.name === "UsageModelType")?.picklistValues?.find(x => x.value === modelValue);
    if (pv?.label) modelLabel = pv.label;
  } catch { /* keep the registry label */ }

  const config: UsageProductConfig = {
    product: { id: productId, name: s(prod, "Name") ?? productId, code: s(prod, "ProductCode"), usageModelType: modelValue, usageModelLabel: modelLabel, isActive: b(prod, "IsActive"), description: s(prod, "Description"), salesforceUrl: buildSalesforceRecordUrl(client.instanceUrl, "Product2", productId) },
    sellingModels: [], pricebookEntries: [], resources: [], rateCardEntries: [], priceBookRateCards: [], bindingPolicies: [], unavailable,
  };

  const reads: Promise<void>[] = [];
  if (await avail("ProductSellingModelOption")) reads.push((async () => {
    const q = await selectFor(client, "ProductSellingModelOption", ["IsDefault"], { ProductSellingModelId: ["Name", "SellingModelType"] });
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM ProductSellingModelOption WHERE Product2Id = ${idList([productId])} LIMIT 50`)).records;
    config.sellingModels = rows.map(r => ({ id: s(r, "Id")!, modelId: s(r, "ProductSellingModelId"), name: relField(r, q.rel("ProductSellingModelId"), "Name") as string | null, type: relField(r, q.rel("ProductSellingModelId"), "SellingModelType") as string | null, isDefault: b(r, "IsDefault") }));
  })());
  reads.push((async () => {
    const q = await selectFor(client, "PricebookEntry", ["UnitPrice", "IsActive"], { Pricebook2Id: ["Name"], ProductSellingModelId: ["Name"] });
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM PricebookEntry WHERE Product2Id = ${idList([productId])} LIMIT 100`)).records;
    config.pricebookEntries = rows.map(r => ({ id: s(r, "Id")!, pricebook: relField(r, q.rel("Pricebook2Id"), "Name") as string | null, modelId: s(r, "ProductSellingModelId"), modelName: relField(r, q.rel("ProductSellingModelId"), "Name") as string | null, unitPrice: n(r, "UnitPrice"), isActive: b(r, "IsActive") }));
  })());
  if (await avail("UsagePrdGrantBindingPolicy")) reads.push((async () => {
    const q = await selectFor(client, "UsagePrdGrantBindingPolicy", ["Name", "GrantBindingType", "GrantBindingTargetType"]);
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM UsagePrdGrantBindingPolicy WHERE Product2Id = ${idList([productId])} LIMIT 20`)).records;
    config.bindingPolicies = rows.map(r => ({ id: s(r, "Id")!, name: s(r, "Name"), bindingType: s(r, "GrantBindingType"), targetType: s(r, "GrantBindingTargetType") }));
  })());

  let resources: UsageProductResource[] = [];
  if (await avail("ProductUsageResource")) {
    const q = await selectFor(client, "ProductUsageResource", ["Name", "Status", "EffectiveStartDate", "EffectiveEndDate", "IsOptional"], {
      UsageResourceId: ["Name", "Code", "Category", "Status", "UnitOfMeasureClassId", "DefaultUnitOfMeasureId"], TokenResourceId: ["Name"],
    });
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM ProductUsageResource WHERE ProductId = ${idList([productId])} ORDER BY CreatedDate LIMIT 100`)).records;
    resources = rows.map(r => {
      const rel = q.rel("UsageResourceId");
      const ur = s(r, "UsageResourceId");
      return {
        purId: s(r, "Id")!, purName: s(r, "Name"), status: s(r, "Status"), effectiveStart: s(r, "EffectiveStartDate"), effectiveEnd: s(r, "EffectiveEndDate"), isOptional: b(r, "IsOptional"),
        resource: ur ? {
          id: ur, name: relField(r, rel, "Name") as string | null, code: relField(r, rel, "Code") as string | null, category: relField(r, rel, "Category") as string | null, status: relField(r, rel, "Status") as string | null,
          unitClass: relField(r, rel, "UnitOfMeasureClassId") ? { id: relField(r, rel, "UnitOfMeasureClassId") as string, name: null } : null,
          defaultUnit: relField(r, rel, "DefaultUnitOfMeasureId") ? { id: relField(r, rel, "DefaultUnitOfMeasureId") as string, name: null } : null,
        } : null,
        tokenResource: ref(r, "TokenResourceId", q.rel("TokenResourceId")),
        grants: [], policies: [], resourcePolicies: [],
      };
    });
  }
  const purIds = resources.map(r => r.purId);
  const resourceIds = [...new Set(resources.map(r => r.resource?.id).filter((x): x is string => !!x))];

  if (purIds.length && (await avail("ProductUsageGrant"))) reads.push((async () => {
    const q = await selectFor(client, "ProductUsageGrant", ["Name", "Label", "Status", "Quantity", "Type", "DrawdownOrder", "ValidityPeriodTerm", "ValidityPeriodUnit", "EffectiveStartDate", "ProductUsageResourceId"], {
      UnitOfMeasureId: ["Name"], UnitOfMeasureClassId: ["Name"], RenewalPolicyId: ["Name"], RolloverPolicyId: ["Name"], ProductSellingModelId: ["Name"],
    });
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM ProductUsageGrant WHERE ProductUsageResourceId IN (${idList(purIds)}) LIMIT 200`)).records;
    for (const r of rows) {
      const pur = resources.find(x => x.purId === s(r, "ProductUsageResourceId"));
      pur?.grants.push({
        id: s(r, "Id")!, name: s(r, "Name"), label: s(r, "Label"), status: s(r, "Status"), quantity: n(r, "Quantity"), type: s(r, "Type"), drawdownOrder: s(r, "DrawdownOrder"),
        validityTerm: n(r, "ValidityPeriodTerm"), validityUnit: s(r, "ValidityPeriodUnit"), effectiveStart: s(r, "EffectiveStartDate"),
        unit: ref(r, "UnitOfMeasureId", q.rel("UnitOfMeasureId")), unitClass: ref(r, "UnitOfMeasureClassId", q.rel("UnitOfMeasureClassId")),
        renewalPolicy: ref(r, "RenewalPolicyId", q.rel("RenewalPolicyId")), rolloverPolicy: ref(r, "RolloverPolicyId", q.rel("RolloverPolicyId")), sellingModel: ref(r, "ProductSellingModelId", q.rel("ProductSellingModelId")),
      });
    }
  })());
  const policyRefs = { UsageAggregationPolicyId: ["Name"], UsageOveragePolicyId: ["Name"], RatingFrequencyPolicyId: ["Name"], UsageCommitmentPolicyId: ["Name"] };
  if (purIds.length && (await avail("ProductUsageResourcePolicy"))) reads.push((async () => {
    const q = await selectFor(client, "ProductUsageResourcePolicy", ["Name", "ProductUsageResourceId"], { ...policyRefs, ProductSellingModelId: ["Name"] });
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM ProductUsageResourcePolicy WHERE ProductUsageResourceId IN (${idList(purIds)}) LIMIT 200`)).records;
    for (const r of rows) {
      resources.find(x => x.purId === s(r, "ProductUsageResourceId"))?.policies.push({
        id: s(r, "Id")!, name: s(r, "Name"), aggregation: ref(r, "UsageAggregationPolicyId", q.rel("UsageAggregationPolicyId")), overage: ref(r, "UsageOveragePolicyId", q.rel("UsageOveragePolicyId")),
        ratingFrequency: ref(r, "RatingFrequencyPolicyId", q.rel("RatingFrequencyPolicyId")), commitment: ref(r, "UsageCommitmentPolicyId", q.rel("UsageCommitmentPolicyId")), sellingModel: ref(r, "ProductSellingModelId", q.rel("ProductSellingModelId")),
      });
    }
  })());
  if (resourceIds.length && (await avail("UsageResourcePolicy"))) reads.push((async () => {
    const q = await selectFor(client, "UsageResourcePolicy", ["Name", "UsageResourceId"], policyRefs);
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM UsageResourcePolicy WHERE UsageResourceId IN (${idList(resourceIds)}) LIMIT 200`)).records;
    for (const r of rows) for (const pur of resources.filter(x => x.resource?.id === s(r, "UsageResourceId"))) {
      pur.resourcePolicies.push({ id: s(r, "Id")!, name: s(r, "Name"), aggregation: ref(r, "UsageAggregationPolicyId", q.rel("UsageAggregationPolicyId")), overage: ref(r, "UsageOveragePolicyId", q.rel("UsageOveragePolicyId")), ratingFrequency: ref(r, "RatingFrequencyPolicyId", q.rel("RatingFrequencyPolicyId")), commitment: ref(r, "UsageCommitmentPolicyId", q.rel("UsageCommitmentPolicyId")) });
    }
  })());
  // Unit names for the resources' class / default unit (one query each, only for the Ids we saw).
  reads.push((async () => {
    const unitIds = [...new Set(resources.flatMap(r => [r.resource?.defaultUnit?.id, r.resource?.unitClass?.id]).filter((x): x is string => !!x))];
    if (!unitIds.length) return;
    const [units, classes] = await Promise.all([
      client.query<Record<string, unknown>>(`SELECT Id, Name FROM UnitOfMeasure WHERE Id IN (${idList(unitIds)})`).then(x => x.records).catch(() => []),
      client.query<Record<string, unknown>>(`SELECT Id, Name FROM UnitOfMeasureClass WHERE Id IN (${idList(unitIds)})`).then(x => x.records).catch(() => []),
    ]);
    const name = new Map([...units, ...classes].map(r => [s(r, "Id")!, s(r, "Name")]));
    for (const r of resources) {
      if (r.resource?.defaultUnit) r.resource.defaultUnit.name = name.get(r.resource.defaultUnit.id) ?? null;
      if (r.resource?.unitClass) r.resource.unitClass.name = name.get(r.resource.unitClass.id) ?? null;
    }
  })());

  let entries: UsageRateEntry[] = [];
  if (await avail("RateCardEntry")) reads.push((async () => {
    const q = await selectFor(client, "RateCardEntry", ["Name", "Status", "Rate", "EffectiveFrom", "EffectiveTo"], {
      RateCardId: ["Name", "Type", "EffectiveFrom", "EffectiveTo"], UsageResourceId: ["Name"], ProductId: ["Name"], ProductSellingModelId: ["Name"], RateUnitOfMeasureId: ["Name"],
    });
    const where = [`ProductId = ${idList([productId])}`, ...(resourceIds.length && q.has("UsageResourceId") ? [`(UsageResourceId IN (${idList(resourceIds)}) AND ProductId = null)`] : [])];
    const rows = (await client.query<Record<string, unknown>>(`SELECT ${q.select} FROM RateCardEntry WHERE ${where.join(" OR ")} LIMIT 200`)).records;
    const card = q.rel("RateCardId");
    entries = rows.map(r => ({
      id: s(r, "Id")!, name: s(r, "Name"), status: s(r, "Status"), rate: n(r, "Rate"), effectiveFrom: s(r, "EffectiveFrom"), effectiveTo: s(r, "EffectiveTo"), tiers: 0,
      rateCard: s(r, "RateCardId") ? { id: s(r, "RateCardId")!, name: relField(r, card, "Name") as string | null, type: relField(r, card, "Type") as string | null, effectiveFrom: relField(r, card, "EffectiveFrom") as string | null, effectiveTo: relField(r, card, "EffectiveTo") as string | null } : null,
      resource: ref(r, "UsageResourceId", q.rel("UsageResourceId")), product: ref(r, "ProductId", q.rel("ProductId")), sellingModel: ref(r, "ProductSellingModelId", q.rel("ProductSellingModelId")), unit: ref(r, "RateUnitOfMeasureId", q.rel("RateUnitOfMeasureId")),
    }));
    if (entries.length && (await hasObject(client, "RateAdjustmentByTier"))) {
      const tiers = (await client.query<Record<string, unknown>>(`SELECT RateCardEntryId, COUNT(Id) c FROM RateAdjustmentByTier WHERE RateCardEntryId IN (${idList(entries.map(e => e.id))}) GROUP BY RateCardEntryId`)).records;
      for (const t of tiers) { const e = entries.find(x => x.id === s(t, "RateCardEntryId")); if (e) e.tiers = n(t, "c") ?? 0; }
    }
    const cardIds = [...new Set(entries.map(e => e.rateCard?.id).filter((x): x is string => !!x))];
    if (cardIds.length && (await hasObject(client, "PriceBookRateCard"))) {
      const pq = await selectFor(client, "PriceBookRateCard", [], { PriceBookId: ["Name"], RateCardId: ["Name"] });
      const prows = (await client.query<Record<string, unknown>>(`SELECT ${pq.select} FROM PriceBookRateCard WHERE RateCardId IN (${idList(cardIds)}) LIMIT 100`)).records;
      config.priceBookRateCards = prows.map(r => ({ id: s(r, "Id")!, pricebook: ref(r, "PriceBookId", pq.rel("PriceBookId")), rateCard: ref(r, "RateCardId", pq.rel("RateCardId")) }));
    }
  })());

  await Promise.all(reads);
  config.resources = resources;
  config.rateCardEntries = entries;
  return config;
}
