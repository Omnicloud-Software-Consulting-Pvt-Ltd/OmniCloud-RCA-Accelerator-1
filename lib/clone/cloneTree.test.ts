/**
 * Quote / Order clone against an in-memory fake Salesforce — MOCKED, nothing talks to Salesforce.
 * Run: `npx tsx --test lib/clone/cloneTree.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cloneTree, QUOTE_CLONE, ORDER_CLONE, initialStatus, cloneName, type CloneClient, type FieldInfo } from "./cloneTree";

const f = (name: string, extra: Partial<FieldInfo> = {}): FieldInfo => ({ name, createable: true, type: "string", ...extra });
const ref = (name: string, to: string) => f(name, { type: "reference", referenceTo: [to] });
const DESCRIBES: Record<string, FieldInfo[]> = {
  Quote: [f("Id", { createable: false }), f("Name"), f("QuoteNumber", { createable: false }), ref("OpportunityId", "Opportunity"), ref("Pricebook2Id", "Pricebook2"), ref("ContractId", "Contract"), f("ExpirationDate"),
    f("Status", { type: "picklist", picklistValues: [{ value: "Draft", active: true, defaultValue: true }, { value: "Approved", active: true, defaultValue: false }] })],
  QuoteLineItem: [f("Id", { createable: false }), ref("QuoteId", "Quote"), ref("Product2Id", "Product2"), ref("PricebookEntryId", "PricebookEntry"), f("Quantity"), f("UnitPrice"), f("Discount"),
    ref("OpportunityLineItemId", "OpportunityLineItem"), ref("QuoteActionId", "QuoteAction"), f("SortOrder"), f("NetUnitPrice", { createable: false })],
  QuoteLineItemAttribute: [f("Id", { createable: false }), ref("QuoteLineItemId", "QuoteLineItem"), ref("AttributeDefinitionId", "AttributeDefinition"), f("AttributeValue")],
  QuoteLineRelationship: [f("Id", { createable: false }), ref("MainQuoteLineId", "QuoteLineItem"), ref("AssociatedQuoteLineId", "QuoteLineItem"), ref("RootQuoteLineId", "QuoteLineItem"), f("AssociatedQuoteLinePricing")],
};

function fakeOrg(o: { actionType?: string; failAttributes?: boolean } = {}) {
  const db: Record<string, Record<string, unknown>[]> = {
    Quote: [{ Id: "0Q0A00000000001AAA", Name: "Big Deal", QuoteNumber: "00000042", OpportunityId: "006A1", Pricebook2Id: "01sA1", ContractId: "800A1", ExpirationDate: "2026-12-31", Status: "Approved" }],
    QuoteLineItem: [
      { Id: "0QLA00000000001AAA", QuoteId: "0Q0A00000000001AAA", Product2Id: "01tBUNDLE", PricebookEntryId: "01uB", Quantity: 1, UnitPrice: 100, Discount: 5, OpportunityLineItemId: "00kA1", SortOrder: 1 },
      { Id: "0QLA00000000002AAA", QuoteId: "0Q0A00000000001AAA", Product2Id: "01tCHILD", PricebookEntryId: "01uC", Quantity: 2, UnitPrice: 0, SortOrder: 2 },
    ],
    QuoteAction: o.actionType ? [{ Id: "0YqA1", QuoteId: "0Q0A00000000001AAA", Type: o.actionType }] : [],
    QuoteLineItemAttribute: [{ Id: "a1", ExternalId: "ext-1", QuoteLineItemId: "0QLA00000000001AAA", AttributeDefinitionId: "0tjA1", AttributeValue: "RAM 16GB" }],
    QuoteLineRelationship: [{ Id: "r1", MainQuoteLineId: "0QLA00000000001AAA", AssociatedQuoteLineId: "0QLA00000000002AAA", RootQuoteLineId: "0QLA00000000001AAA", AssociatedQuoteLinePricing: "IncludedInBundlePrice" }],
  };
  let n = 0;
  const created: { object: string; record: Record<string, unknown> }[] = [];
  const deleted: string[] = [];
  const insert = (object: string, record: Record<string, unknown>) => {
    const id = `NEW${object.slice(0, 3)}${String(++n).padStart(12, "0")}`;
    (db[object] ??= []).push({ ...record, Id: id, ...(object === "Quote" ? { QuoteNumber: "00000043" } : {}) });
    created.push({ object, record });
    return { id };
  };
  const c: CloneClient = {
    describe: async obj => (DESCRIBES[obj] ? { fields: DESCRIBES[obj] } : null),
    query: async soql => {
      const obj = soql.match(/FROM (\w+)/)![1];
      const idEq = soql.match(/WHERE Id = '([^']+)'/)?.[1];
      const parentEq = soql.match(/WHERE (\w+) = '([^']+)'/);
      const ins = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(m => ({ field: m[1], ids: m[2].split(",").map(s => s.replace(/'/g, "")) }));
      return (db[obj] ?? []).filter(r => idEq ? r.Id === idEq : ins.length ? ins.some(i => i.ids.includes(String(r[i.field]))) : parentEq ? r[parentEq[1]] === parentEq[2] : true);
    },
    create: async (obj, r) => insert(obj, r),
    createMany: async (obj, rs) => rs.map(r => (o.failAttributes && obj === "QuoteLineItemAttribute" ? { error: "INVALID_FIELD: bad value" } : insert(obj, r))),
    delete: async (obj, id) => { deleted.push(id); },
  };
  return { c, created, deleted };
}

test("a quote is cloned with all lines, attributes and bundle links re-pointed at the new lines; source-only links dropped", async () => {
  const { c, created } = fakeOrg();
  const out = await cloneTree(c, QUOTE_CLONE, "0Q0A00000000001AAA");
  assert.ok(out.ok, JSON.stringify(out));
  assert.deepEqual([out.ok && out.lines, out.ok && out.attributes, out.ok && out.relationships, out.ok && out.number], [2, 1, 1, "00000043"]);
  const header = created.find(x => x.object === "Quote")!.record;
  assert.equal(header.Name, "Copy of Big Deal");
  assert.equal(header.Status, "Draft", "starts as Draft, not the source's Approved");
  assert.equal(header.ContractId, undefined, "not tied to the source's contract");
  assert.equal(header.Pricebook2Id, "01sA1");
  const lines = created.filter(x => x.object === "QuoteLineItem").map(x => x.record);
  assert.equal(lines.length, 2);
  assert.ok(lines.every(l => String(l.QuoteId).startsWith("NEWQuo")));
  assert.equal(lines[0].OpportunityLineItemId, undefined);
  assert.equal(lines[0].NetUnitPrice, undefined, "calculated fields aren't copied");
  assert.deepEqual([lines[0].Product2Id, lines[0].Quantity, lines[0].UnitPrice, lines[0].Discount], ["01tBUNDLE", 1, 100, 5]);
  const attr = created.find(x => x.object === "QuoteLineItemAttribute")!.record;
  const newLineIds = created.filter(x => x.object === "QuoteLineItem").map((_, i) => `NEWQuo${String(i + 2).padStart(12, "0")}`);
  assert.equal(attr.QuoteLineItemId, newLineIds[0]);
  assert.equal(attr.AttributeValue, "RAM 16GB");
  assert.equal(attr.ExternalId, undefined, "the source row unique ExternalId is not copied");
  const rel = created.find(x => x.object === "QuoteLineRelationship")!.record;
  assert.deepEqual([rel.MainQuoteLineId, rel.AssociatedQuoteLineId, rel.RootQuoteLineId], [newLineIds[0], newLineIds[1], newLineIds[0]]);
});

test("amendment / renewal quotes (lines tied to asset actions) are refused and nothing is created", async () => {
  const { c, created } = fakeOrg({ actionType: "Amend" });
  const out = await cloneTree(c, QUOTE_CLONE, "0Q0A00000000001AAA");
  assert.equal(out.ok, false);
  assert.match(!out.ok ? out.error : "", /changes existing assets \(Amend\)/);
  assert.equal(created.length, 0);
});

test("a failure part-way removes the partial copy", async () => {
  const { c, deleted } = fakeOrg({ failAttributes: true });
  const out = await cloneTree(c, QUOTE_CLONE, "0Q0A00000000001AAA");
  assert.equal(out.ok, false);
  assert.match(!out.ok ? out.error : "", /attribute value couldn't be copied: INVALID_FIELD.*partial copy was removed/);
  assert.equal(deleted.length, 1);
});

test("helpers: Draft status, copy name, order spec excludes the source quote link", () => {
  assert.equal(initialStatus({ name: "Status", createable: true, type: "picklist", picklistValues: [{ value: "Activated", active: true, defaultValue: false }, { value: "Draft", active: true, defaultValue: false }] }), "Draft");
  assert.equal(cloneName("Big Deal", "1", 80), "Copy of Big Deal");
  assert.equal(cloneName("", "00000101", 80), "Copy of 00000101");
  assert.ok(ORDER_CLONE.parentExclude.includes("QuoteId"));
  assert.ok(ORDER_CLONE.lineExclude.includes("QuoteLineItemId"));
});

test("a new-sale document (action type Add) is cloned", async () => {
  const { c } = fakeOrg({ actionType: "Add" });
  const out = await cloneTree(c, QUOTE_CLONE, "0Q0A00000000001AAA");
  assert.equal(out.ok, true);
});
