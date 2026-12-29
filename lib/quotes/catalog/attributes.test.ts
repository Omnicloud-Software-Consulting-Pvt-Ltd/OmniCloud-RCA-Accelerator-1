import { test } from "node:test";
import assert from "node:assert/strict";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { applyAttributeDefaults, resolveProductAttributes } from "./attributes";

// p14 shape (2026-11-24): Retail POS has NO ProductAttributeDefinition rows; "POS Type" (picklist, default "Multichannel POS") comes from
// its classification "Retail POS" (Product2.BasedOnId) via ProductClassificationAttr.
function client(opts: { own?: Record<string, unknown>[]; inherited?: Record<string, unknown>[]; basedOn?: string | null }) {
  const f = (names: string[]) => names.map(name => ({ name, label: name, type: "string", createable: true }));
  const queries: string[] = [];
  return {
    queries,
    c: {
      apiVersion: "v66.0", cacheScope: `attr-${Math.random()}`,
      describeObject: async (name: string) => ({ name, label: name, fields: name === "ProductAttributeDefinition" ? f(["Sequence", "IsRequired", "DefaultValue", "IsPriceImpacting"]) : name === "AttributeDefinition" ? f(["PicklistId"]) : name === "ProductClassificationAttr" ? f(["Sequence", "IsRequired", "DefaultValue", "IsPriceImpacting", "Status"]) : name === "AttributePicklistValue" ? f(["PicklistId", "Status", "DisplayValue", "Value", "Code", "Sequence"]) : [] }),
      query: async (soql: string) => {
        queries.push(soql);
        if (soql.includes("FROM ProductAttributeDefinition")) return { records: opts.own ?? [] };
        if (soql.includes("FROM Product2")) return { records: [{ BasedOnId: opts.basedOn === undefined ? "11BRetail" : opts.basedOn }] };
        if (soql.includes("FROM ProductClassificationAttr")) return { records: opts.inherited ?? [] };
        if (soql.includes("FROM AttributePicklistValue")) { assert.match(soql, /WHERE PicklistId = '0v5PL' AND Status = 'Active' ORDER BY Sequence/); return { records: [{ Id: "0v6MC", Name: "Multichannel POS", Value: "Multichannel POS", DisplayValue: "Multichannel POS", Code: "Multichannel POS" }, { Id: "0v6SS", Name: "Single Store", Value: "Single Store", DisplayValue: "Single Store", Code: "KIOSK_SINGLE_STORE" }] }; }
        return { records: [] };
      },
    } as unknown as SalesforceClient,
  };
}
const posType = { Id: "11CPOS", AttributeDefinitionId: "0tjPOSType", AttributeDefinition: { Label: "POS Type", DataType: "Picklist", PicklistId: "0v5PL", AttributeCategory: { Label: "POS" } }, Sequence: 1, IsRequired: false, DefaultValue: "Multichannel POS", IsPriceImpacting: false, Status: "Active" };

test("attributes inherited from the product classification are returned (with picklist options and default)", async () => {
  const { c, queries } = client({ inherited: [posType] });
  const attrs = await resolveProductAttributes(c, "01tRetailPOS");
  assert.deepEqual(attrs.map(a => [a.attributeId, a.name, a.dataType, a.defaultValue, a.source]), [["0tjPOSType", "POS Type", "Picklist", "Multichannel POS", "classification"]]);
  assert.deepEqual(attrs[0].options?.map(o => o.value), ["Multichannel POS", "Single Store"]);
  assert.ok(queries.some(q => q.includes("ProductClassificationId = '11BRetail'")), "reads the classification the product is based on");
});

test("a product-level definition wins over the inherited one; inactive inherited attributes and products without a classification are skipped", async () => {
  const own = [{ Id: "0tpOwn", Sequence: 2, IsRequired: true, DefaultValue: "Single Store", IsPriceImpacting: true, AttributeDefinitionId: "0tjPOSType", AttributeDefinition: { Label: "POS Type", DataType: "Picklist", PicklistId: "0v5PL" } }];
  const x = client({ own, inherited: [posType, { ...posType, Id: "11COld", AttributeDefinitionId: "0tjOld", Status: "Inactive" }] });
  const both = await resolveProductAttributes(x.c, "01tRetailPOS");
  // p14: AttributeDefinition has no AttributeCategory relationship — selecting it failed the whole query and returned no attributes.
  assert.ok(!x.queries.some(q => q.includes("AttributeDefinition.AttributeCategory")), "category is only selected when the org has the field");
  assert.deepEqual(both.map(a => [a.attributeId, a.defaultValue, a.required, a.source]), [["0tjPOSType", "Single Store", true, "product"]]);
  assert.deepEqual(await resolveProductAttributes(client({ inherited: [posType], basedOn: null }).c, "01tPlain"), []);
});

test("empty attributes take their default; values the user chose are kept", () => {
  const values: Record<string, string> = { "0tjChosen": "Mine" };
  const filled = applyAttributeDefaults(values, [
    { id: "a", attributeId: "0tjPOSType", name: "POS Type", category: null, dataType: "Picklist", required: false, defaultValue: "Multichannel POS", priceImpacting: false, sequence: 1, options: null },
    { id: "b", attributeId: "0tjChosen", name: "Chosen", category: null, dataType: "Text", required: false, defaultValue: "Default", priceImpacting: false, sequence: 2, options: null },
    { id: "c", attributeId: "0tjNoDefault", name: "No Default", category: null, dataType: "Text", required: false, defaultValue: null, priceImpacting: false, sequence: 3, options: null },
  ]);
  assert.deepEqual(values, { "0tjChosen": "Mine", "0tjPOSType": "Multichannel POS" });
  assert.deepEqual(filled, ["POS Type"]);
});

test("an untouched checkbox is saved as unchecked (\"false\"); a ticked one and checkbox defaults are kept", () => {
  const cb = (attributeId: string, defaultValue: string | null) => ({ id: attributeId, attributeId, name: attributeId, category: null, dataType: "Checkbox" as const, required: false, defaultValue, priceImpacting: true, sequence: 1, options: null });
  const values: Record<string, string> = { "0tjTicked": "true" };
  const filled = applyAttributeDefaults(values, [cb("0tjUntouched", null), cb("0tjTicked", null), cb("0tjDefaultOn", "TRUE")]);
  assert.deepEqual(values, { "0tjTicked": "true", "0tjUntouched": "false", "0tjDefaultOn": "true" });
  assert.deepEqual(filled, ["0tjUntouched", "0tjDefaultOn"]);
});

test("picklist value Id for a line attribute: matched on value, label or code (Salesforce needs it when Code ≠ Value)", async () => {
  const { picklistValueId } = await import("./attributes");
  const attrs = [{ id: "a", attributeId: "0tjK", name: "Kiosk Type", category: null, dataType: "Picklist" as const, required: false, defaultValue: "Indoor", priceImpacting: false, sequence: 1,
    options: [{ value: "Indoor", label: "Indoor", id: "0v6IN", code: "DRO_K_SMART_KIOSK_DRO_K_KIOSK_TYPE_INDOOR" }, { value: "Outdoor", label: "Outdoor", id: "0v6OUT", code: "DRO_K_SMART_KIOSK_DRO_K_KIOSK_TYPE_OUTDOOR" }] }];
  assert.deepEqual([picklistValueId(attrs, "0tjK", "Indoor"), picklistValueId(attrs, "0tjK", "outdoor"), picklistValueId(attrs, "0tjK", "DRO_K_SMART_KIOSK_DRO_K_KIOSK_TYPE_OUTDOOR"), picklistValueId(attrs, "0tjK", "Other"), picklistValueId(attrs, "0tjX", "Indoor")], ["0v6IN", "0v6OUT", "0v6OUT", null, null]);
});
