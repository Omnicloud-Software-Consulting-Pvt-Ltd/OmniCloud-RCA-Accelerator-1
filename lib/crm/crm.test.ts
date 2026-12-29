/**
 * Core CRM (Accounts, Contacts, Leads, Opportunities, Cases) — field mapping, prompt parsing and payload validation against a MOCKED
 * org. Run: `npx tsx --test lib/crm/crm.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DescribeField, DescribeResult } from "@/lib/salesforce/client";
import { CRM_OBJECT_IDS, CRM_OBJECTS, crmFields, lookupIdKey } from "./objects";
import { detectObject, normalizeValues, parsePromptRules } from "./prompt";
import { parseAmount, parseDate } from "./values";
import type { CrmApi } from "./server/api";
import { buildPayload, createCrmRecord } from "./server/payload";
import { interpretCrmPrompt } from "./server/prompt";
import { crmMeta } from "./server/api";

const T = "2026-11-23";
const pick = (...values: string[]) => values.map((value, i) => ({ value, label: value, active: true, defaultValue: i === 0 && value === "Open - Not Contacted" }));
const f = (name: string, type = "string", extra: Partial<DescribeField> = {}): DescribeField => ({ name, label: name, type, createable: true, nillable: true, ...extra });

function describeFor(sobject: string): DescribeResult {
  const spec = Object.values(CRM_OBJECTS).find(o => o.sobject === sobject)!;
  const fields: DescribeField[] = crmFields(spec.id).map(x => {
    if (x.lookup) return f(x.sf, "reference", { referenceTo: [x.lookup] });
    if (x.type === "select") return f(x.sf, "picklist", { picklistValues: pick(...(x.options ?? [])) });
    if (x.sf === "NumberOfEmployees") return f(x.sf, "int");
    if (x.sf === "Probability") return f(x.sf, "percent");
    if (x.type === "currency") return f(x.sf, "currency");
    if (x.type === "date") return f(x.sf, "date");
    return f(x.sf, "string", { length: 255 });
  });
  // An org without Campaigns (Opportunity.CampaignId absent) and a read-only Account.Rating.
  return {
    name: sobject, label: sobject, labelPlural: sobject, recordTypeInfos: [], urls: {},
    fields: fields.filter(x => !(sobject === "Opportunity" && x.name === "CampaignId")).map(x => (sobject === "Account" && x.name === "Rating" ? { ...x, createable: false } : x)),
  };
}

const ACCOUNTS = [{ Id: "001000000000001AAA", Name: "Acme Corp" }, { Id: "001000000000002AAA", Name: "Globex" }, { Id: "001000000000003AAA", Name: "Globex Europe" }];
const USERS = [{ Id: "005000000000001AAA", Name: "Priya Shah", Email: "priya@x.com" }];

function mockApi(created: { sobject: string; fields: Record<string, unknown> }[] = []): CrmApi {
  return {
    describe: async s => describeFor(s),
    count: async () => 3,
    create: async (sobject, fields) => { created.push({ sobject, fields }); return { id: "NEW000000000001AAA" }; },
    update: async () => {},
    remove: async () => {},
    convertLeadSoap: async () => { throw new Error("not used"); },
    query: async <T,>(soql: string) => {
      const exact = soql.match(/Name = '([^']+)'/)?.[1];
      const likeQ = soql.match(/Name LIKE '%([^%]+)%'/)?.[1]?.toLowerCase();
      const rows = /FROM Account/.test(soql) ? ACCOUNTS : /FROM User/.test(soql) ? USERS : [];
      const hit = exact ? rows.filter(r => r.Name === exact) : likeQ ? rows.filter(r => r.Name.toLowerCase().includes(likeQ)) : rows;
      return hit as T[];
    },
  };
}

test("every CRM field maps to a Salesforce field, ids are unique per object", () => {
  for (const id of CRM_OBJECT_IDS) {
    const fields = crmFields(id);
    assert.equal(new Set(fields.map(x => x.id)).size, fields.length, id);
    assert.ok(fields.every(x => /^[A-Z]\w+$/.test(x.sf)), id);
  }
});

test("value parsers", () => {
  assert.equal(parseAmount("$50k"), 50000);
  assert.equal(parseAmount("1.2 million"), 1200000);
  assert.equal(parseAmount("₹3,00,000"), 300000);
  assert.equal(parseAmount("abc"), null);
  assert.equal(parseDate("Dec 31, 2026", T), "2026-12-31");
  assert.equal(parseDate("end of quarter", T), "2026-12-31");
  assert.equal(parseDate("in 30 days", T), "2026-12-23");
  assert.equal(parseDate("2026-02-30", T), null);
});

test("object detection: earliest keyword wins, else the current page", () => {
  assert.equal(detectObject("Create a contact John Doe at account Acme", "accounts"), "contacts");
  assert.equal(detectObject("New deal for Acme", "accounts"), "opportunities");
  assert.equal(detectObject("Jane Smith from Globex, hot", "leads"), "leads");
});

test("rules parser: lead", () => {
  const r = parsePromptRules("Create a hot lead Jane Smith from Globex, email jane@globex.com, phone (415) 555-0100, industry Technology, lead source Web", "accounts", {}, T);
  assert.equal(r.object, "leads");
  assert.deepEqual(
    { first: r.values.firstName, last: r.values.lastName, company: r.values.company, email: r.values.email, phone: r.values.phone, rating: r.values.rating, industry: r.values.industry, src: r.values.leadSource },
    { first: "Jane", last: "Smith", company: "Globex", email: "jane@globex.com", phone: "(415) 555-0100", rating: "Hot", industry: "Technology", src: "Web" },
  );
});

test("rules parser: opportunity", () => {
  const r = parsePromptRules('Create opportunity "Acme Renewal 2027" for Acme Corp worth $120k closing end of quarter, stage Negotiation/Review, 60%', "accounts", {}, T);
  assert.equal(r.object, "opportunities");
  assert.equal(r.values.opportunityName, "Acme Renewal 2027");
  assert.equal(r.values.accountName, "Acme Corp");
  assert.equal(r.values.amount, "$120k");
  assert.equal(normalizeValues("opportunities", r.values, {}, T).values.closeDate, "2026-12-31");
  assert.equal(r.values.stage, "Negotiation/Review");
  assert.equal(r.values.probability, "60");
});

test("rules parser: account and case", () => {
  const a = parsePromptRules("Create an account Acme Health in Healthcare, phone 212-555-0199, website acmehealth.com, 500 employees, billing city New York", "accounts", {}, T);
  assert.equal(a.values.accountName, "Acme Health");
  assert.equal(a.values.industry, "Healthcare");
  assert.equal(a.values.website, "acmehealth.com");
  assert.equal(a.values.employees, "500");
  assert.equal(a.values.billingCity, "New York");
  const c = parsePromptRules("Open a high priority case for Acme Corp about printer not working, via email", "accounts", {}, T);
  assert.equal(c.object, "cases");
  assert.equal(c.values.priority, "High");
  assert.equal(c.values.accountName, "Acme Corp");
  assert.equal(c.values.subject, "printer not working");
  assert.equal(c.values.origin, "Email");
  assert.equal(c.values.status, undefined, "'Open a … case' must not set Status");
});

test("normalize drops values outside the org's picklist", () => {
  const n = normalizeValues("opportunities", { stage: "negotiation review", type: "Strategic", amount: "50k", bogus: "x" }, {}, T);
  assert.equal(n.values.stage, "Negotiation/Review");
  assert.equal(n.values.type, undefined);
  assert.equal(n.values.amount, "50000");
  assert.ok(n.notes.some(x => x.includes("Strategic")));
});

test("payload: maps, coerces, resolves exact lookups, skips unavailable fields", async () => {
  const p = await buildPayload(mockApi(), "accounts", { accountName: "Acme Health", annualRevenue: "$2.5m", employees: "500", parentAccount: "Acme Corp", accountOwner: "Priya Shah", rating: "Hot", industry: "healthcare" }, T);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.fields, { Name: "Acme Health", Industry: "Healthcare", AnnualRevenue: 2500000, NumberOfEmployees: 500, ParentId: "001000000000001AAA", OwnerId: "005000000000001AAA" });
  assert.deepEqual(p.skipped.map(s => s.id), ["rating"]);
});

test("payload: ambiguous / unknown lookups and bad values block the save; picked Ids are used as-is", async () => {
  const created: { sobject: string; fields: Record<string, unknown> }[] = [];
  const bad = await createCrmRecord(mockApi(created), "opportunities", { opportunityName: "X", accountName: "Glob", closeDate: "someday", stage: "Won-ish" }, T);
  assert.equal(bad.success, false);
  assert.equal(created.length, 0, "nothing is sent while errors exist");
  const msgs = !bad.success ? bad.errors.map(e => e.id) : [];
  assert.deepEqual(msgs.sort(), ["accountName", "closeDate", "stage"]);
  const ok = await createCrmRecord(mockApi(created), "opportunities", { opportunityName: "X", accountName: "Globex", [lookupIdKey("accountName")]: "001000000000002AAA", closeDate: "2026-12-31", stage: "Prospecting", campaignSource: "Spring" }, T);
  assert.equal(ok.success, true);
  assert.deepEqual(created[0].fields, { Name: "X", AccountId: "001000000000002AAA", CloseDate: "2026-12-31", StageName: "Prospecting" });
  assert.deepEqual(ok.skipped.map(s => s.id), ["campaignSource"], "Campaign isn't in this org — reported, not sent");
});

test("meta reports unavailable fields and org picklist defaults", async () => {
  const m = await crmMeta(mockApi(), "leads");
  assert.equal(m.defaults.status, "Open - Not Contacted");
  const o = await crmMeta(mockApi(), "opportunities");
  assert.deepEqual(o.unavailable.map(u => u.id), ["campaignSource"]);
});

test("prompt (rules, no AI): prefilled form with resolved lookups, nothing written", async () => {
  const created: { sobject: string; fields: Record<string, unknown> }[] = [];
  const r = await interpretCrmPrompt(mockApi(created), "Create a contact John Doe at Acme Corp, title CFO, email john@acme.com, reports to Nobody Here", "accounts", T, null);
  assert.equal(r.source, "rules");
  assert.equal(r.object, "contacts");
  assert.equal(r.values.firstName, "John");
  assert.equal(r.values.accountName, "Acme Corp");
  assert.equal(r.values[lookupIdKey("accountName")], "001000000000001AAA");
  assert.equal(r.values.title, "CFO");
  assert.equal(r.lookups.find(l => l.id === "reportsTo")?.status, "not-found");
  assert.equal(created.length, 0);
});

test("prompt (AI): unknown fields and AI-supplied Ids are not trusted", async () => {
  const fake = { messages: { create: async () => ({ content: [{ type: "text", text: JSON.stringify({ object: "accounts", values: { accountName: "Acme Health", parentAccount: "Glob", industry: "Spaceflight", hack: "x" }, notes: [] }) }] }) } };
  const r = await interpretCrmPrompt(mockApi(), "make an account", "leads", T, fake as never);
  assert.equal(r.source, "ai");
  assert.equal(r.object, "accounts");
  assert.equal(r.values.hack, undefined);
  assert.equal(r.values.industry, undefined);
  assert.equal(r.lookups.find(l => l.id === "parentAccount")?.status, "ambiguous");
  assert.equal(r.values[lookupIdKey("parentAccount")], undefined);
});

/* ── Create with AI (multi-record plan) + bulk import ── */
import { autoLink, orderPlan, rulesPlan, splitPrompt } from "./plan";
import { interpretCrmPlan } from "./server/plan";
import { validateImportRows } from "./server/importRows";
import { crmImportFields } from "./importFields";
import { suggestColumnMapping, toMappingRecord } from "@/lib/import/columnMapping";
import { CRM_EXAMPLES, crmPromptGuide } from "@/lib/ai/promptGuides/crm";

const MULTI = 'Create an account Acme Health in Healthcare, phone 212-555-0199, with a contact John Doe, title CFO, email john@acmehealth.com, and an opportunity "Acme Health Platform" worth $120k closing end of quarter, stage Prospecting, and a high priority case about onboarding access';

test("split: one record per 'a/an <type>', references aren't new records", () => {
  assert.deepEqual(splitPrompt(MULTI, "leads").map(s => s.object), ["accounts", "contacts", "opportunities", "cases"]);
  assert.deepEqual(splitPrompt("Create a contact John Doe at account Acme", "accounts").map(s => s.object), ["contacts"]);
  assert.deepEqual(splitPrompt("Create account Acme Corp", "leads").map(s => s.object), ["accounts"]);
});

test("rules plan links new records to each other and orders them", () => {
  const p = rulesPlan(MULTI, "accounts", {}, T);
  const linked = orderPlan(autoLink(p.records.map(r => ({ ...r, links: {} as Record<string, string> }))));
  const byObj = Object.fromEntries(linked.map(r => [r.object, r]));
  assert.equal(byObj.accounts.values.accountName, "Acme Health");
  assert.equal(byObj.contacts.values.lastName, "Doe");
  assert.equal(byObj.contacts.links.accountName, byObj.accounts.ref);
  assert.equal(byObj.opportunities.links.accountName, byObj.accounts.ref);
  assert.equal(byObj.cases.links.accountName, byObj.accounts.ref);
  assert.equal(byObj.cases.links.contactName, byObj.contacts.ref);
  assert.equal(byObj.cases.values.subject, "onboarding access");
  assert.equal(linked[0].object, "accounts");
});

test("plan (rules): validated, nothing written; links pass validation before the target exists", async () => {
  const created: { sobject: string; fields: Record<string, unknown> }[] = [];
  const plan = await interpretCrmPlan(mockApi(created), MULTI, "accounts", T, null);
  assert.equal(plan.source, "rules");
  assert.equal(plan.records.length, 4);
  const opp = plan.records.find(r => r.object === "opportunities")!;
  assert.deepEqual(opp.errors, []);
  assert.equal(opp.values.closeDate, "2026-12-31");
  assert.equal(created.length, 0);
});

test("plan (AI): links of the wrong type / to unknown refs are dropped; existing accounts resolved from the org", async () => {
  const ai = { records: [
    { ref: "a", object: "contacts", values: { firstName: "Ann", lastName: "Lee", accountName: "Acme Corp" }, links: {} },
    { ref: "b", object: "opportunities", values: { opportunityName: "X", closeDate: "2026-12-01", stage: "Prospecting" }, links: { accountName: "a", priceBook: "zz" } },
  ], notes: [] };
  const fake = { messages: { create: async () => ({ content: [{ type: "text", text: JSON.stringify(ai) }] }) } };
  const plan = await interpretCrmPlan(mockApi(), "x", "accounts", T, fake as never);
  const contact = plan.records.find(r => r.object === "contacts")!;
  assert.equal(contact.values[lookupIdKey("accountName")], "001000000000001AAA");
  const opp = plan.records.find(r => r.object === "opportunities")!;
  assert.deepEqual(opp.links, {}, "a Contact can't be an Opportunity's Account");
  assert.ok(opp.errors.some(e => e.id === "accountName"), "Account is still required");
});

test("import: headers map to fields, rows validated with cached lookups", async () => {
  const fields = crmImportFields("opportunities");
  const mapping = toMappingRecord(suggestColumnMapping(["Opportunity Name", "Account", "Close Date", "Stage", "Amount", "Owner"], fields), fields);
  assert.equal(mapping.accountName, "Account");
  assert.equal(mapping.opportunityOwner, "Owner");
  let queries = 0;
  const api = mockApi();
  const counting = { ...api, query: async <Q,>(s: string) => { queries++; return api.query<Q>(s); } };
  const rows = [
    { "Opportunity Name": "A", Account: "Acme Corp", "Close Date": "12/31/26", Stage: "prospecting", Amount: "1,000", Owner: "" },
    { "Opportunity Name": "B", Account: "Acme Corp", "Close Date": "2027-01-15", Stage: "Closed Won", Amount: "$2k", Owner: "Priya Shah" },
    { "Opportunity Name": "C", Account: "Nope Inc", "Close Date": "soon", Stage: "Prospecting", Amount: "x", Owner: "" },
  ];
  const r = await validateImportRows(counting, "opportunities", rows, mapping, T);
  assert.deepEqual(r.rows.map(x => x.status), ["ready", "ready", "error"]);
  assert.equal(r.rows[0].values?.closeDate, "12/31/26");
  assert.equal(r.rows[0].values?.[lookupIdKey("accountName")], "001000000000001AAA");
  assert.equal(r.rows[2].errors.length, 3);
  assert.ok(queries <= 6, `lookups are cached across rows (${queries} queries)`);
});

test("prompt guides cover every object's required fields", () => {
  for (const id of CRM_OBJECT_IDS) {
    const g = crmPromptGuide(id);
    assert.deepEqual(g.requiredFields.map(f => f.label), crmFields(id).filter(f => f.required).map(f => f.label));
  }
  assert.ok(crmPromptGuide("accounts").multipleExample!.prompt.includes("contact"));
});

test("every prompt-guide example parses into the form's record (+ linked related records)", () => {
  for (const id of CRM_OBJECT_IDS) {
    const g = crmPromptGuide(id);
    const single = rulesPlan(g.example.prompt, id, {}, T).records;
    assert.equal(single.length, 1, `${id} single example → 1 record`);
    assert.equal(single[0].object, id);
    const multi = orderPlan(autoLink(rulesPlan(g.multipleExample!.prompt, id, {}, T).records.map(r => ({ ...r, links: {} as Record<string, string> }))));
    assert.ok(multi.length >= 2, `${id} related example → several records`);
    const main = multi.find(r => r.object === id);
    assert.ok(main, `${id} related example includes a ${id} record`);
    for (const f of crmFields(id).filter(x => x.required)) assert.ok(main!.values[f.id] || main!.links[f.id] || (id === "leads" && f.id === "status"), `${id}: ${f.id} filled`);
  }
});

test("every storyline example (3–5 per object) parses: single ones into one record, related ones into several", () => {
  for (const id of CRM_OBJECT_IDS) {
    const all = CRM_EXAMPLES[id];
    assert.ok(all.length >= 3 && all.length <= 5, `${id} has 3–5 examples (${all.length})`);
    for (const ex of all) {
      const recs = rulesPlan(ex.prompt, id, {}, T).records;
      if (ex.related) {
        const multi = orderPlan(autoLink(recs.map(r => ({ ...r, links: {} as Record<string, string> }))));
        assert.ok(multi.length >= 2 && multi.some(r => r.object === id), `${id} related "${ex.prompt}"`);
      } else {
        assert.equal(recs.length, 1, `${id} single "${ex.prompt}" → ${recs.map(r => r.object).join(", ")}`);
        assert.equal(recs[0].object, id);
        for (const f of crmFields(id).filter(x => x.required && !x.lookup)) assert.ok(recs[0].values[f.id] || (id === "leads" && f.id === "status"), `${id}: ${f.id} filled by "${ex.prompt}"`);
      }
    }
  }
  // The story continues: the account the first account example creates is the one the contact / opportunity / case examples name.
  const account = rulesPlan(CRM_EXAMPLES.accounts[0].prompt, "accounts", {}, T).records[0].values.accountName;
  assert.equal(account, "Northwind Traders");
  for (const id of ["contacts", "opportunities", "cases"] as const) {
    const r = rulesPlan(CRM_EXAMPLES[id][0].prompt, id, {}, T).records[0];
    assert.equal(r.values.accountName, account, `${id} story example names the story account`);
  }
});
