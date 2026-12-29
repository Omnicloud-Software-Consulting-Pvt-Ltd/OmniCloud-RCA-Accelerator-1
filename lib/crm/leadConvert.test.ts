/**
 * Lead conversion on create — a lead saved with a converted Lead Status is inserted open, then converted natively (Account +
 * Contact + Opportunity); a failed conversion removes the lead again. MOCKED org. Run: `npx tsx --test lib/crm/leadConvert.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DescribeField, DescribeResult } from "@/lib/salesforce/client";
import { CRM_OBJECTS, crmFields } from "./objects";
import type { CrmApi } from "./server/api";
import { createCrmRecord } from "./server/payload";

const STATUSES = ["Open - Not Contacted", "Working - Contacted", "Closed - Converted", "Closed - Not Converted"];

function leadDescribe(): DescribeResult {
  const fields: DescribeField[] = crmFields("leads").map(x => ({
    name: x.sf, label: x.label, createable: true, nillable: true, length: 255,
    type: x.lookup ? "reference" : x.type === "select" ? "picklist" : x.type === "number" ? "int" : x.type === "currency" ? "currency" : "string",
    ...(x.type === "select" ? { picklistValues: (x.sf === "Status" ? STATUSES : x.options ?? []).map(v => ({ value: v, label: v, active: true, defaultValue: false })) } : {}),
  }));
  return { name: "Lead", label: "Lead", labelPlural: "Leads", recordTypeInfos: [], urls: {}, fields };
}

const OK = `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><convertLeadResponse xmlns="urn:partner.soap.sforce.com"><result><accountId>001000000000009AAA</accountId><contactId>003000000000009AAA</contactId><leadId>00Q000000000001AAA</leadId><opportunityId>006000000000009AAA</opportunityId><success>true</success></result></convertLeadResponse></soapenv:Body></soapenv:Envelope>`;
const FAIL = `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><convertLeadResponse xmlns="urn:partner.soap.sforce.com"><result><accountId xsi:nil="true"/><errors><message>Use one of these records? &amp; duplicates</message><statusCode>DUPLICATES_DETECTED</statusCode></errors><success>false</success></result></convertLeadResponse></soapenv:Body></soapenv:Envelope>`;

function mock(soapReply: string) {
  const log = { created: [] as Record<string, unknown>[], removed: [] as string[], soap: [] as string[] };
  const api: CrmApi = {
    describe: async () => leadDescribe(),
    count: async () => 0,
    create: async (_s, fields) => { log.created.push(fields); return { id: "00Q000000000001AAA" }; },
    update: async () => {},
    remove: async (_s, id) => { log.removed.push(id); },
    convertLeadSoap: async body => { log.soap.push(body); return soapReply; },
    query: async <T,>(soql: string) => {
      if (/FROM LeadStatus/.test(soql)) return STATUSES.map((v, i) => ({ ApiName: v, MasterLabel: v, IsConverted: v === "Closed - Converted", IsDefault: i === 0 })) as T[];
      if (/ConvertedAccount/.test(soql)) return [{ ConvertedAccount: { Name: "Globex" }, ConvertedContact: { Name: "Jane Smith" }, ConvertedOpportunity: { Name: "Globex-" } }] as T[];
      return [];
    },
  };
  return { api, log };
}

const LEAD = { firstName: "Jane", lastName: "Smith", company: "Globex", email: "jane@globex.com" };

test("open status: plain create, no conversion", async () => {
  const { api, log } = mock(OK);
  const r = await createCrmRecord(api, "leads", { ...LEAD, status: "Working - Contacted" }, "2026-12-23");
  assert.ok(r.success);
  assert.equal(log.created[0].Status, "Working - Contacted");
  assert.equal(log.soap.length, 0);
  assert.ok(!("conversion" in r));
});

test("converted status: insert open, convert natively, return Account/Contact/Opportunity", async () => {
  const { api, log } = mock(OK);
  const r = await createCrmRecord(api, "leads", { ...LEAD, status: "Closed - Converted" }, "2026-12-23");
  assert.ok(r.success && "conversion" in r && r.conversion);
  assert.equal(log.created[0].Status, "Open - Not Contacted");
  assert.match(log.soap[0], /<urn:convertedStatus>Closed - Converted<\/urn:convertedStatus>/);
  assert.match(log.soap[0], /<urn:leadId>00Q000000000001AAA<\/urn:leadId>/);
  assert.deepEqual(r.conversion.records.map(x => [x.sobject, x.id, x.name]), [
    ["Account", "001000000000009AAA", "Globex"],
    ["Contact", "003000000000009AAA", "Jane Smith"],
    ["Opportunity", "006000000000009AAA", "Globex-"],
  ]);
  assert.equal(log.removed.length, 0);
  assert.equal(CRM_OBJECTS.leads.sobject, "Lead");
});

test("conversion failure: lead removed, Salesforce reason returned", async () => {
  const { api, log } = mock(FAIL);
  const r = await createCrmRecord(api, "leads", { ...LEAD, status: "closed - converted" }, "2026-12-23");
  assert.ok(!r.success);
  assert.deepEqual(log.removed, ["00Q000000000001AAA"]);
  assert.match(r.errors[0].message, /Use one of these records\? & duplicates/);
});
