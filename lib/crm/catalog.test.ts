/**
 * Catalogs (ProductCatalog) and Categories (ProductCategory) on the Core CRM engine — mapping, prompt parsing, catalog-scoped
 * Parent Category lookups, date-time effective dates and catalog → category plans, against a MOCKED org (p17's describe shape).
 * Run: `npx tsx --test lib/crm/catalog.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DescribeField, DescribeResult } from "@/lib/salesforce/client";
import { CRM_OBJECTS, crmFieldMap, lookupIdKey } from "./objects";
import { detectObject, parsePromptRules } from "./prompt";
import { autoLink, orderPlan, rulesPlan } from "./plan";
import type { CrmApi } from "./server/api";
import { searchLookup } from "./server/api";
import { buildPayload, createCrmRecord } from "./server/payload";

const T = "2026-12-08";
const f = (name: string, type = "string", extra: Partial<DescribeField> = {}): DescribeField => ({ name, label: name, type, createable: true, nillable: true, ...extra });

// Field types as described in p17 (2026-12-08).
const DESCRIBE: Record<string, DescribeField[]> = {
  ProductCatalog: [
    f("OwnerId", "reference", { referenceTo: ["Group", "User"], nillable: false, defaultedOnCreate: true }),
    f("Name", "string", { nillable: false, length: 255 }), f("Code", "string", { length: 255 }), f("Description", "textarea", { length: 32000 }),
    f("EffectiveStartDate", "datetime"), f("EffectiveEndDate", "datetime"),
    f("CatalogType", "picklist", { restrictedPicklist: true, picklistValues: [{ value: "Sales", label: "Sales", active: true, defaultValue: true }, { value: "ServiceProcess", label: "Service Process", active: true, defaultValue: false }] }),
  ],
  ProductCategory: [
    f("Name", "string", { nillable: false, length: 200 }), f("CatalogId", "reference", { referenceTo: ["ProductCatalog"], nillable: false }),
    f("ParentCategoryId", "reference", { referenceTo: ["ProductCategory"] }), f("Description", "textarea", { length: 255 }),
    f("SortOrder", "int"), f("Code", "string", { length: 255 }), f("IsNavigational", "boolean", { nillable: false, defaultedOnCreate: true }),
  ],
};
const describe = (s: string): DescribeResult => ({ name: s, label: s, labelPlural: s, recordTypeInfos: [], urls: {}, fields: DESCRIBE[s] ?? [] });

const CATALOGS = [{ Id: "0ZS000000000001AAA", Name: "Enterprise Catalog 2027", Code: "ENT-2027", CatalogType: "Sales" }];
const CATEGORIES = [
  { Id: "0ZG000000000001AAA", Name: "Laptops", CatalogId: "0ZS000000000001AAA", Catalog: { Name: "Enterprise Catalog 2027" } },
  { Id: "0ZG000000000002AAA", Name: "Laptops", CatalogId: "0ZS000000000009AAA", Catalog: { Name: "Partner Catalog" } },
];

function mockApi(created: { sobject: string; fields: Record<string, unknown> }[] = [], soqls: string[] = []): CrmApi {
  return {
    describe: async s => describe(s),
    count: async () => 1,
    create: async (sobject, fields) => { created.push({ sobject, fields }); return { id: "NEW000000000001AAA" }; },
    update: async () => {},
    remove: async () => {},
    convertLeadSoap: async () => { throw new Error("not used"); },
    query: async <R,>(soql: string) => {
      soqls.push(soql);
      const exact = soql.match(/Name = '([^']+)'/)?.[1];
      const likeQ = soql.match(/Name LIKE '%([^%]+)%'/)?.[1]?.toLowerCase();
      const catalogScope = soql.match(/CatalogId = '([^']+)'/)?.[1];
      let rows: { Id: string; Name: string; CatalogId?: string }[] = /FROM ProductCatalog/.test(soql) ? CATALOGS : /FROM ProductCategory/.test(soql) ? CATEGORIES : [];
      if (catalogScope) rows = rows.filter(r => r.CatalogId === catalogScope);
      return (exact ? rows.filter(r => r.Name === exact) : likeQ ? rows.filter(r => r.Name.toLowerCase().includes(likeQ)) : rows) as R[];
    },
  };
}

test("catalog and category map to ProductCatalog / ProductCategory fields", () => {
  assert.equal(CRM_OBJECTS.catalogs.sobject, "ProductCatalog");
  assert.equal(CRM_OBJECTS.categories.sobject, "ProductCategory");
  assert.deepEqual(crmFieldMap("catalogs"), { catalogName: "Name", code: "Code", catalogType: "CatalogType", catalogOwner: "OwnerId", effectiveStartDate: "EffectiveStartDate", effectiveEndDate: "EffectiveEndDate", description: "Description" });
  assert.deepEqual(crmFieldMap("categories"), { categoryName: "Name", catalog: "CatalogId", parentCategory: "ParentCategoryId", code: "Code", sortOrder: "SortOrder", description: "Description" });
});

test("catalog payload: picklist from the org, effective dates sent as date-times, create posts ProductCatalog", async () => {
  const created: { sobject: string; fields: Record<string, unknown> }[] = [];
  const r = await createCrmRecord(mockApi(created), "catalogs", { catalogName: "Retail 2027", code: "RET-27", catalogType: "sales", effectiveStartDate: "2027-01-01", effectiveEndDate: "Dec 31 2027" }, T);
  assert.equal(r.success, true);
  assert.deepEqual(created, [{ sobject: "ProductCatalog", fields: { Name: "Retail 2027", Code: "RET-27", CatalogType: "Sales", EffectiveStartDate: "2027-01-01T00:00:00.000Z", EffectiveEndDate: "2027-12-31T00:00:00.000Z" } }]);
  const bad = await buildPayload(mockApi(), "catalogs", { catalogName: "X", catalogType: "Wholesale" }, T);
  assert.match(bad.errors[0].message, /isn't a value in this org/);
});

test("category payload: Catalog resolved by name, Parent Category searched only inside that catalog", async () => {
  const soqls: string[] = [];
  const ok = await buildPayload(mockApi([], soqls), "categories", { categoryName: "Gaming Laptops", catalog: "Enterprise Catalog 2027", parentCategory: "Laptops", sortOrder: "2" }, T);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.fields, { Name: "Gaming Laptops", CatalogId: "0ZS000000000001AAA", ParentCategoryId: "0ZG000000000001AAA", SortOrder: 2 });
  assert.ok(soqls.some(q => /FROM ProductCategory .*CatalogId = '0ZS000000000001AAA'/.test(q)), "parent lookup scoped to the catalog");

  const missing = await buildPayload(mockApi(), "categories", { categoryName: "Monitors" }, T);
  assert.deepEqual(missing.errors.map(e => e.id), ["catalog"]);
  const notInCatalog = await buildPayload(mockApi(), "categories", { categoryName: "X", catalog: "Enterprise Catalog 2027", parentCategory: "Monitors" }, T);
  assert.match(notInCatalog.errors[0].message, /no category in this catalog named "Monitors"/);
  const fraction = await buildPayload(mockApi(), "categories", { categoryName: "X", catalog: "Enterprise Catalog 2027", sortOrder: "1.5" }, T);
  assert.match(fraction.errors[0].message, /whole number/);
});

test("type-ahead: catalogs show code and type; categories show their catalog and can be scoped", async () => {
  assert.deepEqual(await searchLookup(mockApi(), "ProductCatalog", "enter"), [{ id: "0ZS000000000001AAA", name: "Enterprise Catalog 2027", sub: "ENT-2027 · Sales" }]);
  assert.equal((await searchLookup(mockApi(), "ProductCategory", "lap")).length, 2);
  assert.deepEqual((await searchLookup(mockApi(), "ProductCategory", "lap", "0ZS000000000001AAA")).map(r => r.sub), ["Enterprise Catalog 2027"]);
});

test("prompt (rules): catalog name, code, type and an effective date range", () => {
  assert.equal(detectObject("Create a catalog Retail 2027", "accounts"), "catalogs");
  assert.equal(detectObject("Add a category Laptops in catalog Retail 2027", "accounts"), "categories");
  const c = parsePromptRules("Create a catalog Retail Catalog 2027, code RET-27, catalog type Sales, effective from 2027-01-01 to 2027-12-31", "catalogs", { catalogType: ["Sales", "ServiceProcess"] }, T);
  assert.equal(c.object, "catalogs");
  assert.equal(c.values.catalogName, "Retail Catalog 2027");
  assert.equal(c.values.code, "RET-27");
  assert.equal(c.values.catalogType, "Sales");
  assert.equal(c.values.effectiveStartDate, "2027-01-01");
  assert.equal(c.values.effectiveEndDate, "2027-12-31");
  const g = parsePromptRules("Create a category Gaming Laptops in catalog Enterprise Catalog 2027, parent category Laptops, sort order 2", "categories", {}, T);
  assert.equal(g.values.categoryName, "Gaming Laptops");
  assert.equal(g.values.catalog, "Enterprise Catalog 2027");
  assert.equal(g.values.parentCategory, "Laptops");
  assert.equal(g.values.sortOrder, "2");
});

test("plan: a catalog with two categories — categories link to the new catalog and are created after it", () => {
  const r = rulesPlan("Create a catalog Retail 2027, catalog type Sales, with a category Laptops, code LAPTOPS, and a category Accessories", "catalogs", { catalogs: { catalogType: ["Sales", "ServiceProcess"] } }, T);
  assert.deepEqual(r.records.map(x => x.object), ["catalogs", "categories", "categories"]);
  const planned = orderPlan(autoLink(r.records.map(x => ({ ...x, links: {} }))));
  assert.equal(planned[0].object, "catalogs");
  for (const cat of planned.slice(1)) assert.deepEqual(cat.links, { catalog: planned[0].ref });
  assert.deepEqual(planned.slice(1).map(x => x.values.categoryName), ["Laptops", "Accessories"]);
  assert.equal(lookupIdKey("catalog"), "catalog__id");
});
