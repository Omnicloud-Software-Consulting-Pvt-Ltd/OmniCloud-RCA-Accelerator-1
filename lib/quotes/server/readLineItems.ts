import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { resolveQuoteLineItemFieldSchema } from "@/lib/quotes/metadata/lineItemFields";
import { resolveBundleObjectDiscovery, resolveQuoteLineRelationshipSchema } from "@/lib/quotes/metadata/relationshipFields";
import type { ExistingQuoteLineItem } from "@/lib/quotes/types";

/**
 * A quote's persisted line items as a bundle tree (roots with children), read through whichever bundle mechanism this org
 * supports — shared by the Quotes workspace and contract documents, so both show the same lines. Flat with
 * hierarchySupported:false when the org has no usable hierarchy (never a guessed one).
 */
export async function readQuoteLineTree(client: SalesforceClient, quoteId: string): Promise<{ lineItems: ExistingQuoteLineItem[]; hierarchySupported: boolean }> {
  const qliSchema = await resolveQuoteLineItemFieldSchema(client);
  const discovery = await resolveBundleObjectDiscovery(client);
  const qlrSchema = await resolveQuoteLineRelationshipSchema(client, discovery);

  const selectFields = ["Id"];
  // Dot-walk the product relationship using Describe's own relationshipName (e.g. "Product2" for Product2Id) — never guessed.
  if (qliSchema.productField) {
    selectFields.push(qliSchema.productField.apiName);
    if (qliSchema.productField.relationshipName) selectFields.push(`${qliSchema.productField.relationshipName}.Name`);
  }
  if (qliSchema.quantityField) selectFields.push(qliSchema.quantityField.apiName);
  if (qliSchema.unitPriceField) selectFields.push(qliSchema.unitPriceField.apiName);
  if (qliSchema.listPriceField) selectFields.push(qliSchema.listPriceField.apiName);
  if (qliSchema.discountField) selectFields.push(qliSchema.discountField.apiName);
  if (qliSchema.totalPriceField) selectFields.push(qliSchema.totalPriceField.apiName);
  if (qliSchema.netUnitPriceField) selectFields.push(qliSchema.netUnitPriceField.apiName);
  if (qliSchema.netTotalPriceField) selectFields.push(qliSchema.netTotalPriceField.apiName);
  if (qliSchema.pricingStatusField) selectFields.push(qliSchema.pricingStatusField.apiName);
  if (qlrSchema.mechanism === "self-reference") {
    if (qlrSchema.mainQuoteLineField) selectFields.push(qlrSchema.mainQuoteLineField.apiName);
    if (qlrSchema.associatedQuoteLineField) selectFields.push(qlrSchema.associatedQuoteLineField.apiName);
  }

  const quoteFilterField = qliSchema.quoteField?.apiName ?? "QuoteId";
  const res = await client.query<Record<string, unknown>>(
    `SELECT ${[...new Set(selectFields)].join(", ")} FROM QuoteLineItem WHERE ${quoteFilterField} = '${soqlEscape(quoteId)}' LIMIT 2000`,
  );

  const nodeById = new Map<string, ExistingQuoteLineItem>();
  const productRelName = qliSchema.productField?.relationshipName ?? null;
  for (const row of res.records) {
    const productRel = productRelName ? (row[productRelName] as Record<string, unknown> | undefined) : undefined;
    // §$0.00 pricing bug: prefer Revenue Cloud's own NetUnitPrice/NetTotalPrice over plain UnitPrice/TotalPrice whenever this
    // org exposes them — same rule as the just-created path (lineItemCreate.ts readBackLineItems).
    const rawUnitPrice = qliSchema.netUnitPriceField
      ? (row[qliSchema.netUnitPriceField.apiName] as number | null | undefined)
      : qliSchema.unitPriceField ? (row[qliSchema.unitPriceField.apiName] as number | null | undefined) : undefined;
    const rawTotalPrice = qliSchema.netTotalPriceField
      ? (row[qliSchema.netTotalPriceField.apiName] as number | null | undefined)
      : qliSchema.totalPriceField ? (row[qliSchema.totalPriceField.apiName] as number | null | undefined) : undefined;
    nodeById.set(row.Id as string, {
      id: row.Id as string,
      productId: qliSchema.productField ? ((row[qliSchema.productField.apiName] as string) ?? "") : "",
      productName: (productRel?.Name as string) ?? "Unknown product",
      quantity: qliSchema.quantityField ? ((row[qliSchema.quantityField.apiName] as number) ?? 1) : 1,
      unitPrice: rawUnitPrice ?? 0,
      listPrice: qliSchema.listPriceField ? ((row[qliSchema.listPriceField.apiName] as number) ?? 0) : 0,
      discount: qliSchema.discountField ? ((row[qliSchema.discountField.apiName] as number) ?? 0) : 0,
      totalPrice: rawTotalPrice ?? 0,
      pricingStatus: qliSchema.pricingStatusField ? ((row[qliSchema.pricingStatusField.apiName] as string) ?? null) : null,
      // Set below once bundle-relationship edges are resolved; a standalone/root line always stays false.
      pricingInclusion: false,
      parentDraftId: null,
      rootItemId: qlrSchema.mechanism === "self-reference" && qlrSchema.mainQuoteLineField ? ((row[qlrSchema.mainQuoteLineField.apiName] as string) ?? null) : null,
      parentItemId: qlrSchema.mechanism === "self-reference" && qlrSchema.associatedQuoteLineField ? ((row[qlrSchema.associatedQuoteLineField.apiName] as string) ?? null) : null,
      children: [],
    });
  }

  if (qlrSchema.mechanism === "relationship-object" && qlrSchema.objectName && qlrSchema.mainQuoteLineField && qlrSchema.associatedQuoteLineField) {
    const idList = [...nodeById.keys()].map(i => `'${soqlEscape(i)}'`).join(",");
    if (idList) {
      try {
        const edgeSelectFields = [qlrSchema.mainQuoteLineField.apiName, qlrSchema.associatedQuoteLineField.apiName];
        if (qlrSchema.pricingInclusionField) edgeSelectFields.push(qlrSchema.pricingInclusionField.apiName);
        const edgeRes = await client.query<Record<string, unknown>>(
          `SELECT ${[...new Set(edgeSelectFields)].join(", ")} FROM ${qlrSchema.objectName} WHERE ${qlrSchema.mainQuoteLineField.apiName} IN (${idList})`,
        );
        const childIds = new Set<string>();
        for (const edge of edgeRes.records) {
          const parent = nodeById.get(edge[qlrSchema.mainQuoteLineField.apiName] as string);
          const child = nodeById.get(edge[qlrSchema.associatedQuoteLineField.apiName] as string);
          if (parent && child) {
            parent.children.push(child);
            childIds.add(child.id);
            // The relationship record carries the real AssociatedQuoteLinePricing/IsComponentPriceIncluded value — read it back.
            if (qlrSchema.pricingInclusionField) {
              const raw = edge[qlrSchema.pricingInclusionField.apiName];
              child.pricingInclusion = qlrSchema.pricingInclusionKind === "picklist" ? raw === qlrSchema.pricingInclusionIncludedValue : !!raw;
            }
          }
        }
        return { lineItems: [...nodeById.values()].filter(n => !childIds.has(n.id)), hierarchySupported: true };
      } catch {
        // fall through to a flat list
      }
    }
  } else if (qlrSchema.mechanism === "self-reference") {
    const childIds = new Set<string>();
    for (const node of nodeById.values()) {
      if (node.parentItemId && nodeById.has(node.parentItemId)) {
        nodeById.get(node.parentItemId)!.children.push(node);
        childIds.add(node.id);
      }
    }
    return { lineItems: [...nodeById.values()].filter(n => !childIds.has(n.id)), hierarchySupported: true };
  }

  // Unsupported mechanism, or the hierarchy query failed — a genuinely flat list (never imply a false hierarchy).
  return { lineItems: [...nodeById.values()], hierarchySupported: false };
}
