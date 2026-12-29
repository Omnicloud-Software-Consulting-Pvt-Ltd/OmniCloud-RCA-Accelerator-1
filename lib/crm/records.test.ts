/**
 * Existing-record features (History list, Edit, Convert Lead, Escalate, Bulk Assign, Relationship Map) against a MOCKED org.
 * Run: `npx tsx --test lib/crm/records.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DescribeField, DescribeResult } from "@/lib/salesforce/client";
import { CRM_OBJECTS, crmFields } from "./objects";
import type { CrmApi } from "./server/api";
import { assignCases, convertLeads, crmRelationships, escalateCases, getCrmRecord, listCrmRecords, updateCrmRecord } from "./server/records";

const LEAD_STATUSES = ["Open - Not Contacted", "Working - Contacted", "Closed - Converted", "Closed - Not Converted"];
const ID = (p: string, n: number) => (p + String(n).padStart(15 - p.length, "0") + "AAA");

function describeFor(sobject: string, caseStatuses = ["New", "Working", "Escalated", "Closed"]): DescribeResult {
  const spec = Object.values(CRM_OBJECTS).find(o => o.sobject === sobject)!;
  const fields: DescribeField[] = crmFields(spec.id).map(x => {
    const picks = x.sf === "Status" && sobject === "Lead" ? LEAD_STATUSES : x.sf === "Status" && sobject === "Case" ? caseStatuses : x.options ?? [];
    return {
      name: x.sf, label: x.label, createable: true, updateable: x.sf !== "Rating", nillable: true, length: 255,
      type: x.lookup ? "reference" : x.type === "select" ? "picklist" : x.type === "number" ? "int" : x.type === "currency" ? "currency" : x.type === "date" ? "date" : "string",
      ...(x.lookup ? { relationshipName: x.sf === "OwnerId" ? "Owner" : x.sf.replace(/Id$/, "") } : {}),
      ...(x.type === "select" ? { picklistValues: picks.map(v => ({ value: v, label: v, active: true })) } : {}),
    };
  });
  return { name: sobject, label: sobject, labelPlural: sobject, recordTypeInfos: [], urls: {}, fields };
}

function mock(opts: { leadConverted?: boolean; caseStatuses?: string[] } = {}) {
  const log = { updates: [] as { sobject: string; id: string; fields: Record<string, unknown> }[], soqls: [] as string[], soap: [] as string[] };
  const api: CrmApi = {
    describe: async s => describeFor(s, opts.caseStatuses),
    count: async soql => { log.soqls.push(soql); return 3; },
    create: async () => ({ id: ID("00Q", 9) }),
    update: async (sobject, id, fields) => { log.updates.push({ sobject, id, fields }); },
    remove: async () => {},
    convertLeadSoap: async body => { log.soap.push(body); return `<result><accountId>${ID("001", 9)}</accountId><contactId>${ID("003", 9)}</contactId><opportunityId>${ID("006", 9)}</opportunityId><success>true</success></result>`; },
    query: async <T,>(soql: string) => {
      log.soqls.push(soql);
      if (/FROM LeadStatus/.test(soql)) return LEAD_STATUSES.map((v, i) => ({ ApiName: v, MasterLabel: v, IsConverted: v === "Closed - Converted", IsDefault: i === 0 })) as T[];
      if (/SELECT IsConverted FROM Lead/.test(soql)) return [{ IsConverted: !!opts.leadConverted }] as T[];
      if (/FROM Lead WHERE IsConverted = true AND Id IN/.test(soql)) return [] as T[];
      if (/ConvertedAccount\.Name/.test(soql)) return [{ ConvertedAccount: { Name: "Globex" }, ConvertedContact: { Name: "Jane Smith" }, ConvertedOpportunity: { Name: "Globex-" } }] as T[];
      if (/FROM Account WHERE Id = /.test(soql) && /Type, Industry, ParentId/.test(soql)) return [{ Id: ID("001", 1), Name: "Acme", Type: "Customer", Industry: "Retail", ParentId: null }] as T[];
      if (/FROM Contact WHERE AccountId =/.test(soql)) return [{ Id: ID("003", 1), Name: "Ann Lee", Title: "CFO" }] as T[];
      if (/FROM Account WHERE Id = /.test(soql)) return [{ Id: ID("001", 1), Name: "Acme", Phone: "555", Industry: "Retail", Owner: { Name: "Priya" }, OwnerId: ID("005", 1), CreatedDate: "2026-12-01T00:00:00Z" }] as T[];
      if (/FROM Lead WHERE Id = /.test(soql)) return [{ Id: ID("00Q", 1), Name: "Jane Smith", LastName: "Smith", Company: "Globex", Status: "Working - Contacted", IsConverted: !!opts.leadConverted }] as T[];
      if (/FROM Lead/.test(soql)) return [{ Id: ID("00Q", 1), Name: "Jane Smith", Company: "Globex", Status: "Working - Contacted", IsConverted: false, Owner: { Name: "Priya" }, CreatedDate: "2026-12-20T10:00:00Z" }] as T[];
      return [] as T[];
    },
  };
  return { api, log };
}

test("history list: newest first, search + filter go into the SOQL", async () => {
  const { api, log } = mock();
  const page = await listCrmRecords(api, "leads", { q: "glob", filter: "unconverted", offset: 25 });
  assert.equal(page.rows[0].cells.company, "Globex");
  assert.equal(page.total, 3);
  const soql = log.soqls.find(s => s.startsWith("SELECT Id, Name, Company"))!;
  assert.match(soql, /IsConverted = false/);
  assert.match(soql, /Company LIKE '%glob%'/);
  assert.match(soql, /ORDER BY CreatedDate DESC LIMIT 25 OFFSET 25/);
});

test("edit: record → form values (lookups carry name + Id), non-editable fields are read-only", async () => {
  const { api } = mock();
  const r = await getCrmRecord(api, "accounts", ID("001", 1));
  assert.equal(r.values.accountName, "Acme");
  assert.equal(r.values.accountOwner, "Priya");
  assert.equal(r.values.accountOwner__id, ID("005", 1));
  assert.match(r.readOnly.rating ?? "", /isn't editable/);
});

test("edit save: sent-empty fields are cleared, unsent fields untouched, required still required", async () => {
  const { api, log } = mock();
  const ok = await updateCrmRecord(api, "accounts", ID("001", 1), { accountName: "Acme Corp", phone: "", industry: "Retail" }, "2026-12-29");
  assert.ok(ok.success);
  assert.deepEqual(log.updates[0].fields, { Name: "Acme Corp", Phone: null, Industry: "Retail" });
  const bad = await updateCrmRecord(api, "accounts", ID("001", 1), { accountName: "" }, "2026-12-29");
  assert.ok(!bad.success);
});

test("edit lead to a converted status: other changes saved, then native conversion", async () => {
  const { api, log } = mock();
  const r = await updateCrmRecord(api, "leads", ID("00Q", 1), { lastName: "Smith", company: "Globex Inc", status: "Closed - Converted" }, "2026-12-29");
  assert.ok(r.success && r.conversion);
  assert.equal(log.updates[0].fields.Status, undefined);
  assert.equal(log.updates[0].fields.Company, "Globex Inc");
  assert.match(log.soap[0], /Closed - Converted/);
  assert.deepEqual(r.conversion.records.map(x => x.sobject), ["Account", "Contact", "Opportunity"]);
});

test("converted leads can't be edited", async () => {
  const { api, log } = mock({ leadConverted: true });
  const r = await updateCrmRecord(api, "leads", ID("00Q", 1), { lastName: "X", company: "Y", status: "Working - Contacted" }, "2026-12-29");
  assert.ok(!r.success);
  assert.equal(log.updates.length, 0);
});

test("convert leads: needs a converted status; converts each", async () => {
  const { api, log } = mock();
  await assert.rejects(convertLeads(api, [ID("00Q", 1)], "Working - Contacted"), /converted Lead Status/);
  const res = await convertLeads(api, [ID("00Q", 1), ID("00Q", 2)], "closed - converted");
  assert.equal(res.filter(r => r.ok).length, 2);
  assert.equal(log.soap.length, 2);
});

test("escalate: Status → Escalated (+ High); refuses when the org has no Escalated value", async () => {
  const { api, log } = mock();
  const res = await escalateCases(api, [ID("500", 1)], true);
  assert.ok(res[0].ok);
  assert.deepEqual(log.updates[0].fields, { Status: "Escalated", Priority: "High" });
  const { api: api2 } = mock({ caseStatuses: ["New", "Closed"] });
  await assert.rejects(escalateCases(api2, [ID("500", 1)], true), /no active "Escalated"/);
});

test("bulk assign: owner must be a user or a queue", async () => {
  const { api, log } = mock();
  await assert.rejects(assignCases(api, [ID("500", 1)], ID("001", 1)), /user or a Case queue/);
  const res = await assignCases(api, [ID("500", 1), ID("500", 2)], ID("00G", 1));
  assert.equal(res.length, 2);
  assert.equal(log.updates[1].fields.OwnerId, ID("00G", 1));
});

test("relationship map: account in the centre, its contacts as a group", async () => {
  const { api } = mock();
  const m = await crmRelationships(api, "accounts", ID("001", 1));
  assert.equal(m.center.name, "Acme");
  const contacts = m.groups.find(g => g.key === "contacts")!;
  assert.equal(contacts.items[0].name, "Ann Lee");
  assert.ok(contacts.items[0].mappable);
});
