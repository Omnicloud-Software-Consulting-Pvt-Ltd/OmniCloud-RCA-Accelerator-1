import type { SalesforceClient, DescribeResult } from "@/lib/salesforce/client";
import { soqlEscape } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";
import { resolveField } from "@/lib/salesforce/describe";
import { createTTLCache } from "@/lib/salesforce/cache";
import type { AttributeDataType, AttributeOption, ProductAttribute } from "@/lib/quotes/types";

interface AttrFieldSchema {
  sequenceField: string;
  requiredField: string;
  defaultValueField: string;
  priceImpactingField: string | null;
  picklistIdField: string | null;
  /** AttributeDefinition.AttributeCategoryId exists (p14 2026-11-24: it does NOT — selecting AttributeDefinition.AttributeCategory failed the whole query). */
  categoryOnDefinition: boolean;
}

const attrFieldCache = createTTLCache<AttrFieldSchema | null>();

async function resolveAttrFieldSchema(client: SalesforceClient): Promise<AttrFieldSchema | null> {
  return attrFieldCache.getOrCompute(client.cacheScope, async () => {
    let junctionDescribe: DescribeResult;
    let defDescribe: DescribeResult;
    try {
      [junctionDescribe, defDescribe] = await Promise.all([
        describeObjectCached(client, "ProductAttributeDefinition"),
        describeObjectCached(client, "AttributeDefinition"),
      ]);
    } catch {
      return null; // Product-attribute-management feature not enabled in this org.
    }
    return {
      sequenceField: resolveField(junctionDescribe, "Sequence", /^sequence$/i)?.name ?? "Sequence",
      requiredField: resolveField(junctionDescribe, "IsRequired", /^required$/i)?.name ?? "IsRequired",
      defaultValueField: resolveField(junctionDescribe, "DefaultValue", /^default value$/i)?.name ?? "DefaultValue",
      priceImpactingField:
        resolveField(junctionDescribe, "IsPriceImpacting", /price impact/i)?.name ??
        resolveField(defDescribe, "IsPriceImpacting", /price impact/i)?.name ??
        null,
      picklistIdField: resolveField(defDescribe, "PicklistId", /^picklist$/i)?.name ?? null,
      categoryOnDefinition: defDescribe.fields.some(f => f.name === "AttributeCategoryId"),
    };
  });
}

function mapDataType(raw: string | undefined): AttributeDataType {
  const t = (raw ?? "").toLowerCase();
  if (t.includes("multipicklist")) return "Multipicklist";
  if (t.includes("picklist")) return "Picklist";
  if (t.includes("checkbox") || t.includes("boolean")) return "Checkbox";
  if (t.includes("currency")) return "Currency";
  if (t.includes("percent")) return "Percent";
  if (t.includes("datetime")) return "Datetime";
  if (t.includes("date")) return "Date";
  if (t.includes("number") || t.includes("int") || t.includes("double")) return "Number";
  return "Text";
}

/**
 * A picklist attribute's values, read with the fields THIS org has. p14 (2026-11-24): AttributePicklistValue has PicklistId (not
 * AttributePicklistId), Status (not IsActive) and DisplayValue (no Label) — the old fixed query failed, so every picklist showed no
 * options. Id + Code are returned because a line attribute must carry AttributePicklistValueId when Code ≠ Value.
 */
async function picklistOptions(client: SalesforceClient, picklistId: string | undefined): Promise<AttributeOption[] | null> {
  if (!picklistId) return null;
  try {
    const d = await describeObjectCached(client, "AttributePicklistValue");
    const has = (n: string) => d.fields.some(f => f.name === n);
    const fk = ["PicklistId", "AttributePicklistId"].find(has);
    if (!fk) return [];
    const label = ["DisplayValue", "Label"].find(has) ?? "Name";
    const active = has("Status") ? " AND Status = 'Active'" : has("IsActive") ? " AND IsActive = true" : "";
    const valuesRes = await client.query<Record<string, unknown>>(
      `SELECT Id, Name, ${has("Value") ? "Value, " : ""}${label !== "Name" ? `${label}, ` : ""}${has("Code") ? "Code, " : ""}${fk} FROM AttributePicklistValue WHERE ${fk} = '${soqlEscape(picklistId)}'${active}${has("Sequence") ? " ORDER BY Sequence" : ""}`,
    );
    return valuesRes.records.map(v => {
      const value = String(v.Value ?? v.Name ?? "");
      return { value, label: String(v[label] ?? value), id: v.Id as string, code: (v.Code as string | null | undefined) ?? null };
    });
  } catch {
    return [];
  }
}

/** The AttributePicklistValue Id for a chosen value (matched on value, label or code, case-insensitive); null when not a picklist / no match. */
export function picklistValueId(attrs: ProductAttribute[], attributeId: string, value: string | null | undefined): string | null {
  const v = (value ?? "").trim().toLowerCase();
  if (!v) return null;
  const opts = attrs.find(a => a.attributeId === attributeId)?.options ?? [];
  const hit = opts.find(o => o.value.toLowerCase() === v) ?? opts.find(o => o.label.toLowerCase() === v) ?? opts.find(o => (o.code ?? "").toLowerCase() === v);
  return hit?.id ?? null;
}

/**
 * Attributes a product INHERITS from its product classification (Product2.BasedOnId → ProductClassificationAttr). In Revenue Cloud a
 * product built from a classification usually has NO ProductAttributeDefinition rows of its own — e.g. p14 Retail POS gets "POS Type"
 * (default "Multichannel POS") only from the "Retail POS" classification — so reading the product junction alone showed no attributes,
 * no value was ever written on the quote line, and DRO attribute enrichment had nothing to map. Never throws.
 */
async function resolveClassificationAttributes(client: SalesforceClient, productId: string, schema: AttrFieldSchema): Promise<ProductAttribute[]> {
  try {
    const pca = await describeObjectCached(client, "ProductClassificationAttr");
    const has = (n: string) => pca.fields.some(f => f.name === n);
    const basedOn = (await client.query<{ BasedOnId?: string | null }>(`SELECT BasedOnId FROM Product2 WHERE Id = '${soqlEscape(productId)}' LIMIT 1`)).records[0]?.BasedOnId;
    if (!basedOn) return [];
    const opt = (n: string) => (has(n) ? `, ${n}` : "");
    const rows = (await client.query<Record<string, unknown>>(`SELECT Id, AttributeDefinitionId, AttributeDefinition.Label, AttributeDefinition.DataType
      ${has("AttributeCategoryId") ? ", AttributeCategory.Name" : ""}${schema.picklistIdField ? `, AttributeDefinition.${schema.picklistIdField}` : ""}${opt("Sequence")}${opt("IsRequired")}${opt("DefaultValue")}${opt("IsPriceImpacting")}${opt("Status")}
      FROM ProductClassificationAttr WHERE ProductClassificationId = '${soqlEscape(basedOn)}'`)).records;
    const out: ProductAttribute[] = [];
    for (const row of rows) {
      if (typeof row.Status === "string" && /^inactive$/i.test(row.Status)) continue;
      const def = (row.AttributeDefinition ?? {}) as Record<string, unknown>;
      const dataType = mapDataType(def.DataType as string | undefined);
      out.push({
        id: row.Id as string,
        attributeId: row.AttributeDefinitionId as string,
        name: (def.Label as string) ?? "Attribute",
        category: ((row.AttributeCategory as Record<string, unknown> | null)?.Name as string) ?? null,
        dataType,
        required: !!row.IsRequired,
        defaultValue: (row.DefaultValue as string) ?? null,
        priceImpacting: !!row.IsPriceImpacting,
        sequence: (row.Sequence as number) ?? 0,
        options: (dataType === "Picklist" || dataType === "Multipicklist") && schema.picklistIdField ? await picklistOptions(client, def[schema.picklistIdField] as string | undefined) : null,
        source: "classification",
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Resolve custom attribute definitions attached to a product (§4.5) — its own (ProductAttributeDefinition) plus those inherited from its
 * product classification; a product-level definition wins over the inherited one for the same attribute.
 * Degrades to an empty array — never throws — if the org doesn't have the
 * product-attribute-management feature enabled, or if any query fails.
 */
export async function resolveProductAttributes(client: SalesforceClient, productId: string): Promise<ProductAttribute[]> {
  const schema = await resolveAttrFieldSchema(client);
  if (!schema) return [];
  const [own, inherited] = await Promise.all([resolveOwnAttributes(client, productId, schema), resolveClassificationAttributes(client, productId, schema)]);
  const seen = new Set(own.map(a => a.attributeId));
  return [...own, ...inherited.filter(a => !seen.has(a.attributeId))].sort((a, b) => a.sequence - b.sequence);
}

async function resolveOwnAttributes(client: SalesforceClient, productId: string, schema: AttrFieldSchema): Promise<ProductAttribute[]> {
  try {
    const soql = `SELECT Id, ${schema.sequenceField}, ${schema.requiredField}, ${schema.defaultValueField},
      AttributeDefinitionId, AttributeDefinition.Label, AttributeDefinition.DataType
      ${schema.categoryOnDefinition ? ", AttributeDefinition.AttributeCategoryId, AttributeDefinition.AttributeCategory.Label" : ""}
      ${schema.picklistIdField ? `, AttributeDefinition.${schema.picklistIdField}` : ""}
      ${schema.priceImpactingField ? `, ${schema.priceImpactingField}` : ""}
      FROM ProductAttributeDefinition WHERE Product2Id = '${soqlEscape(productId)}' ORDER BY ${schema.sequenceField}`;

    const res = await client.query<Record<string, unknown>>(soql);
    const attributes: ProductAttribute[] = [];

    for (const row of res.records) {
      const def = (row.AttributeDefinition ?? {}) as Record<string, unknown>;
      const dataType = mapDataType(def.DataType as string | undefined);
      const options = (dataType === "Picklist" || dataType === "Multipicklist") && schema.picklistIdField ? await picklistOptions(client, def[schema.picklistIdField] as string | undefined) : null;

      attributes.push({
        id: row.Id as string,
        attributeId: row.AttributeDefinitionId as string,
        name: (def.Label as string) ?? "Attribute",
        category: ((def.AttributeCategory as Record<string, unknown>)?.Label as string) ?? null,
        dataType,
        required: !!row[schema.requiredField],
        defaultValue: (row[schema.defaultValueField] as string) ?? null,
        priceImpacting: schema.priceImpactingField ? !!row[schema.priceImpactingField] : false,
        sequence: (row[schema.sequenceField] as number) ?? 0,
        options,
        source: "product",
      });
    }
    return attributes;
  } catch {
    return [];
  }
}

export async function resolveProductAttributesBatch(client: SalesforceClient, productIds: string[]): Promise<Map<string, ProductAttribute[]>> {
  const result = new Map<string, ProductAttribute[]>();
  await Promise.all(
    productIds.map(async id => {
      result.set(id, await resolveProductAttributes(client, id));
    }),
  );
  return result;
}

/**
 * Fill attributes the user left empty with their configured default (product or classification DefaultValue), in place. Without this a
 * line created from the catalog carried no attribute value at all — Salesforce does not apply the default for API-created lines — so
 * order / asset attributes and DRO attribute enrichment (e.g. POS Type → POS Code) had nothing to work with. Returns the names filled.
 */
export function applyAttributeDefaults(values: Record<string, string>, attrs: ProductAttribute[]): string[] {
  const filled: string[] = [];
  for (const a of attrs) {
    const cur = values[a.attributeId];
    if (cur != null && cur !== "") continue;
    if (a.defaultValue != null && a.defaultValue !== "") {
      // Checkbox defaults are stored as TRUE/FALSE on some orgs; the line value is always lowercase "true"/"false".
      values[a.attributeId] = a.dataType === "Checkbox" && /^(true|false)$/i.test(a.defaultValue) ? a.defaultValue.toLowerCase() : a.defaultValue;
      filled.push(a.name);
    } else if (a.dataType === "Checkbox") {
      // A checkbox the user never ticked is unchecked, which is a real value ("false"), not "no value". Without it the line has
      // no value for this attribute, so Salesforce's attribute pricing (which matches on every price-impacting attribute) finds
      // no adjustment for the line (p16 2026-12-01: White + untouched Wireless priced at list instead of +200).
      values[a.attributeId] = "false";
      filled.push(a.name);
    }
  }
  return filled;
}
