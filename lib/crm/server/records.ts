import { soqlEscape } from "@/lib/salesforce/client";
import { CRM_OBJECTS, crmFields, lookupIdKey, type CrmLookupObject } from "@/lib/crm/objects";
import { CrmInputError, SFID, type CrmApi } from "./api";
import { buildPayload, describeConversion, type CreatedConversion } from "./payload";
import { convertLead, isConvertedStatus, leadStatuses, LeadConvertError } from "./leadConvert";

/**
 * Existing Core CRM records: the History cards (list + search, newest first), the Edit form (read one record into the create
 * form's field ids, save it back through the same validation as Create), the Relationship Map, and the bulk actions
 * (Convert Lead, Escalate / Bulk Assign cases). Everything is read from and written to the connected org — nothing is cached.
 */

export const HISTORY_OBJECTS = ["leads", "accounts", "contacts", "opportunities", "cases"] as const;
export type HistoryObjectId = (typeof HISTORY_OBJECTS)[number];
export const isHistoryObject = (v: string): v is HistoryObjectId => (HISTORY_OBJECTS as readonly string[]).includes(v);

export interface HistoryColumn { key: string; label: string; kind?: "text" | "date" | "currency" | "status" }
export interface HistoryRow { id: string; name: string; cells: Record<string, string | number | null>; converted?: boolean; closed?: boolean }
export interface HistoryPage { columns: HistoryColumn[]; rows: HistoryRow[]; total: number; offset: number; pageSize: number }

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null);
const rel = (r: Row, k: string, f = "Name") => str((r[k] as Row | null | undefined)?.[f]);
const like = (q: string) => `%${soqlEscape(q).replace(/%/g, "\\%").replace(/_/g, "\\_")}%`;

interface ListDef { fields: string; columns: HistoryColumn[]; search: (q: string) => string; row: (r: Row) => HistoryRow }
const LISTS: Record<HistoryObjectId, ListDef> = {
  leads: {
    fields: "Id, Name, Company, Status, Email, Phone, Rating, Owner.Name, IsConverted, CreatedDate, LastModifiedDate",
    columns: [{ key: "name", label: "Name" }, { key: "company", label: "Company" }, { key: "status", label: "Status", kind: "status" }, { key: "email", label: "Email" }, { key: "owner", label: "Owner" }, { key: "created", label: "Created", kind: "date" }, { key: "modified", label: "Last Modified", kind: "date" }],
    search: q => `(Name LIKE '${like(q)}' OR Company LIKE '${like(q)}' OR Email LIKE '${like(q)}')`,
    row: r => ({ id: String(r.Id), name: str(r.Name) ?? String(r.Id), converted: r.IsConverted === true, cells: { name: str(r.Name), company: str(r.Company), status: str(r.Status), email: str(r.Email), owner: rel(r, "Owner"), created: str(r.CreatedDate), modified: str(r.LastModifiedDate) } }),
  },
  accounts: {
    fields: "Id, Name, Type, Industry, Phone, BillingCity, BillingCountry, Owner.Name, CreatedDate, LastModifiedDate",
    columns: [{ key: "name", label: "Account Name" }, { key: "type", label: "Type" }, { key: "industry", label: "Industry" }, { key: "location", label: "Location" }, { key: "phone", label: "Phone" }, { key: "owner", label: "Owner" }, { key: "created", label: "Created", kind: "date" }, { key: "modified", label: "Last Modified", kind: "date" }],
    search: q => `(Name LIKE '${like(q)}' OR AccountNumber LIKE '${like(q)}')`,
    row: r => ({ id: String(r.Id), name: str(r.Name) ?? String(r.Id), cells: { name: str(r.Name), type: str(r.Type), industry: str(r.Industry), location: [str(r.BillingCity), str(r.BillingCountry)].filter(Boolean).join(", ") || null, phone: str(r.Phone), owner: rel(r, "Owner"), created: str(r.CreatedDate), modified: str(r.LastModifiedDate) } }),
  },
  contacts: {
    fields: "Id, Name, Title, Email, Phone, Account.Name, Owner.Name, CreatedDate, LastModifiedDate",
    columns: [{ key: "name", label: "Name" }, { key: "account", label: "Account" }, { key: "title", label: "Title" }, { key: "email", label: "Email" }, { key: "phone", label: "Phone" }, { key: "created", label: "Created", kind: "date" }, { key: "modified", label: "Last Modified", kind: "date" }],
    search: q => `(Name LIKE '${like(q)}' OR Email LIKE '${like(q)}' OR Account.Name LIKE '${like(q)}')`,
    row: r => ({ id: String(r.Id), name: str(r.Name) ?? String(r.Id), cells: { name: str(r.Name), account: rel(r, "Account"), title: str(r.Title), email: str(r.Email), phone: str(r.Phone), created: str(r.CreatedDate), modified: str(r.LastModifiedDate) } }),
  },
  opportunities: {
    fields: "Id, Name, StageName, Amount, CloseDate, Account.Name, Owner.Name, IsClosed, CreatedDate, LastModifiedDate",
    columns: [{ key: "name", label: "Opportunity" }, { key: "account", label: "Account" }, { key: "stage", label: "Stage", kind: "status" }, { key: "amount", label: "Amount", kind: "currency" }, { key: "close", label: "Close Date", kind: "date" }, { key: "owner", label: "Owner" }, { key: "created", label: "Created", kind: "date" }],
    search: q => `(Name LIKE '${like(q)}' OR Account.Name LIKE '${like(q)}')`,
    row: r => ({ id: String(r.Id), name: str(r.Name) ?? String(r.Id), closed: r.IsClosed === true, cells: { name: str(r.Name), account: rel(r, "Account"), stage: str(r.StageName), amount: typeof r.Amount === "number" ? r.Amount : null, close: str(r.CloseDate), owner: rel(r, "Owner"), created: str(r.CreatedDate) } }),
  },
  cases: {
    fields: "Id, CaseNumber, Subject, Status, Priority, Origin, Account.Name, Contact.Name, Owner.Name, IsClosed, CreatedDate, LastModifiedDate",
    columns: [{ key: "number", label: "Case" }, { key: "subject", label: "Subject" }, { key: "status", label: "Status", kind: "status" }, { key: "priority", label: "Priority", kind: "status" }, { key: "account", label: "Account" }, { key: "owner", label: "Owner" }, { key: "created", label: "Created", kind: "date" }],
    search: q => `(CaseNumber LIKE '${like(q)}' OR Subject LIKE '${like(q)}' OR Account.Name LIKE '${like(q)}')`,
    row: r => ({ id: String(r.Id), name: [str(r.CaseNumber), str(r.Subject)].filter(Boolean).join(" · ") || String(r.Id), closed: r.IsClosed === true, cells: { number: str(r.CaseNumber), subject: str(r.Subject), status: str(r.Status), priority: str(r.Priority), account: rel(r, "Account"), owner: rel(r, "Owner"), created: str(r.CreatedDate) } }),
  },
};

const SOBJECT: Record<HistoryObjectId, string> = { leads: "Lead", accounts: "Account", contacts: "Contact", opportunities: "Opportunity", cases: "Case" };
export const PAGE_SIZE = 25;

/** filter: "unconverted" (Leads still to convert) · "open" (Cases not closed). */
export async function listCrmRecords(api: CrmApi, object: HistoryObjectId, opts: { q?: string; offset?: number; filter?: "unconverted" | "open" | null } = {}): Promise<HistoryPage> {
  const def = LISTS[object];
  const where: string[] = [];
  const q = (opts.q ?? "").trim().slice(0, 80);
  if (q) where.push(def.search(q));
  if (opts.filter === "unconverted" && object === "leads") where.push("IsConverted = false");
  if (opts.filter === "open" && object === "cases") where.push("IsClosed = false");
  const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const offset = Math.max(0, Math.min(2000, Math.floor(opts.offset ?? 0)));
  const [rows, total] = await Promise.all([
    api.query<Row>(`SELECT ${def.fields} FROM ${SOBJECT[object]}${w} ORDER BY CreatedDate DESC LIMIT ${PAGE_SIZE} OFFSET ${offset}`),
    api.count(`SELECT COUNT() FROM ${SOBJECT[object]}${w}`),
  ]);
  return { columns: def.columns, rows: rows.map(def.row), total, offset, pageSize: PAGE_SIZE };
}

/* ── One record → the create form's field ids (lookups carry the record name + Id), and back ── */

const LOOKUP_NAME: Record<CrmLookupObject, string> = { Account: "Name", Contact: "Name", User: "Name", Campaign: "Name", Pricebook2: "Name", Case: "CaseNumber", ProductCatalog: "Name", ProductCategory: "Name" };

export interface CrmRecordForEdit {
  id: string; sobject: string; name: string;
  values: Record<string, string>;
  /** Form fields the user can't change here (not in this org, or not editable for this user), with the reason. */
  readOnly: Record<string, string>;
  /** Leads: already converted (Salesforce no longer allows edits) + what the conversion created. */
  converted?: { accountId: string | null; contactId: string | null; opportunityId: string | null } | null;
  createdDate: string | null; lastModifiedDate: string | null;
}

export async function getCrmRecord(api: CrmApi, object: HistoryObjectId, id: string): Promise<CrmRecordForEdit> {
  if (!SFID.test(id)) throw new CrmInputError("That isn't a Salesforce record Id.");
  const sobject = SOBJECT[object];
  const describe = await api.describe(sobject);
  const byName = new Map(describe.fields.map(f => [f.name, f]));
  const select = new Set<string>(["Id", "CreatedDate", "LastModifiedDate"]);
  const readOnly: Record<string, string> = {};
  for (const f of crmFields(object)) {
    const df = byName.get(f.sf);
    if (!df) { readOnly[f.id] = `${sobject}.${f.sf} doesn't exist in this org.`; continue; }
    select.add(f.sf);
    if (f.lookup && df.relationshipName) select.add(`${df.relationshipName}.${LOOKUP_NAME[f.lookup as CrmLookupObject] ?? "Name"}`);
    if (!df.updateable) readOnly[f.id] = `${sobject}.${f.sf} isn't editable for your user.`;
  }
  if (object === "leads") ["IsConverted", "ConvertedAccountId", "ConvertedContactId", "ConvertedOpportunityId", "Name"].forEach(f => select.add(f));
  if (object === "accounts" || object === "opportunities") select.add("Name");
  if (object === "contacts") select.add("Name");
  if (object === "cases") ["CaseNumber", "Subject"].forEach(f => select.add(f));
  const [r] = await api.query<Row>(`SELECT ${[...select].join(", ")} FROM ${sobject} WHERE Id = '${id}' LIMIT 1`);
  if (!r) throw new CrmInputError(`No ${CRM_OBJECTS[object].singular.toLowerCase()} with Id ${id} in this org (or you can't see it).`);

  const values: Record<string, string> = {};
  for (const f of crmFields(object)) {
    const df = byName.get(f.sf);
    if (!df) continue;
    const v = r[f.sf];
    if (v === null || v === undefined || v === "") continue;
    if (f.lookup) {
      const name = df.relationshipName ? rel(r, df.relationshipName, LOOKUP_NAME[f.lookup as CrmLookupObject] ?? "Name") : null;
      values[f.id] = name ?? String(v);
      values[lookupIdKey(f.id)] = String(v);
    } else values[f.id] = f.type === "date" ? String(v).slice(0, 10) : String(v);
  }
  const converted = object === "leads" && r.IsConverted === true
    ? { accountId: str(r.ConvertedAccountId), contactId: str(r.ConvertedContactId), opportunityId: str(r.ConvertedOpportunityId) } : null;
  if (converted) for (const f of crmFields(object)) readOnly[f.id] ??= "Converted leads can't be edited in Salesforce.";
  const name = object === "cases" ? [str(r.CaseNumber), str(r.Subject)].filter(Boolean).join(" · ") : str(r.Name) ?? id;
  return { id, sobject, name: name || id, values, readOnly, converted, createdDate: str(r.CreatedDate), lastModifiedDate: str(r.LastModifiedDate) };
}

export type UpdateResult =
  | { success: true; id: string; changed: string[]; skipped: { id: string; label: string; reason: string }[]; conversion?: CreatedConversion }
  | { success: false; errors: { id: string; label: string; message: string }[]; skipped: { id: string; label: string; reason: string }[] };

/**
 * Save the Edit form. Same mapping/validation as Create (picklists, numbers, dates, lookups), checked against `updateable`.
 * Leads: choosing a CONVERTED status saves the other changes, then converts the lead natively (Account + Contact + Opportunity),
 * exactly like Create does — the status is never written as a plain value.
 */
export async function updateCrmRecord(api: CrmApi, object: HistoryObjectId, id: string, values: Record<string, unknown>, today: string): Promise<UpdateResult> {
  if (!SFID.test(id)) throw new CrmInputError("That isn't a Salesforce record Id.");
  const sobject = SOBJECT[object];
  if (object === "leads") {
    const [lead] = await api.query<{ IsConverted: boolean }>(`SELECT IsConverted FROM Lead WHERE Id = '${id}' LIMIT 1`);
    if (!lead) throw new CrmInputError(`No lead with Id ${id} in this org.`);
    if (lead.IsConverted) return { success: false, errors: [{ id: "status", label: "Lead", message: "This lead is already converted — Salesforce doesn't allow editing converted leads. Edit its Account, Contact or Opportunity instead." }], skipped: [] };
  }
  const built = await buildPayload(api, object, values, today, undefined, { mode: "update" });
  if (built.errors.length) return { success: false, errors: built.errors, skipped: built.skipped };

  let convertTo: string | null = null;
  if (object === "leads" && typeof built.fields.Status === "string" && isConvertedStatus(await leadStatuses(api), built.fields.Status)) {
    convertTo = built.fields.Status;
    delete built.fields.Status;
  }
  // The record's Name/Id fields aren't in the payload; an empty payload (nothing editable) is still a valid no-op.
  if (Object.keys(built.fields).length) await api.update(sobject, id, built.fields);
  const changed = Object.keys(built.fields);
  if (!convertTo) return { success: true, id, changed, skipped: built.skipped };
  try {
    const conversion = await describeConversion(api, await convertLead(api, id, convertTo));
    return { success: true, id, changed: [...changed, "Status"], skipped: built.skipped, conversion };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { success: false, errors: [{ id: "status", label: "Lead Status", message: `Your other changes were saved, but Salesforce couldn't convert the lead: ${why}` }], skipped: built.skipped };
  }
}

/* ── Relationship Map ── */

export interface RelationshipItem { id: string; sobject: string; name: string; sub: string | null; mappable?: boolean }
export interface RelationshipGroup { key: string; label: string; sobject: string; icon: string; items: RelationshipItem[]; total: number; error?: string }
export interface RelationshipMap { center: RelationshipItem; groups: RelationshipGroup[] }

async function group(api: CrmApi, g: Omit<RelationshipGroup, "items" | "total" | "error">, soql: string, countSoql: string, map: (r: Row) => RelationshipItem): Promise<RelationshipGroup> {
  try {
    const [rows, total] = await Promise.all([api.query<Row>(soql), api.count(countSoql)]);
    return { ...g, items: rows.map(map), total };
  } catch (e) {
    return { ...g, items: [], total: 0, error: e instanceof Error ? e.message.slice(0, 200) : "Couldn't be read" };
  }
}
const money = (v: unknown) => (typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : null);

/** An Account's or a Contact's related records, each group read live (a group the org/user can't read shows its error). */
export async function crmRelationships(api: CrmApi, object: "accounts" | "contacts", id: string): Promise<RelationshipMap> {
  if (!SFID.test(id)) throw new CrmInputError("That isn't a Salesforce record Id.");
  const L = 10;
  if (object === "accounts") {
    const [a] = await api.query<Row>(`SELECT Id, Name, Type, Industry, ParentId, Parent.Name FROM Account WHERE Id = '${id}' LIMIT 1`);
    if (!a) throw new CrmInputError(`No account with Id ${id} in this org.`);
    const center: RelationshipItem = { id, sobject: "Account", name: str(a.Name) ?? id, sub: [str(a.Type), str(a.Industry)].filter(Boolean).join(" · ") || null };
    const groups = await Promise.all([
      Promise.resolve<RelationshipGroup>({ key: "parent", label: "Parent Account", sobject: "Account", icon: "git-branch", total: a.ParentId ? 1 : 0, items: a.ParentId ? [{ id: String(a.ParentId), sobject: "Account", name: rel(a, "Parent") ?? String(a.ParentId), sub: null, mappable: true }] : [] }),
      group(api, { key: "children", label: "Child Accounts", sobject: "Account", icon: "git-branch" },
        `SELECT Id, Name, Type FROM Account WHERE ParentId = '${id}' ORDER BY Name LIMIT ${L}`, `SELECT COUNT() FROM Account WHERE ParentId = '${id}'`,
        r => ({ id: String(r.Id), sobject: "Account", name: str(r.Name) ?? "", sub: str(r.Type), mappable: true })),
      group(api, { key: "contacts", label: "Contacts", sobject: "Contact", icon: "user" },
        `SELECT Id, Name, Title, Email FROM Contact WHERE AccountId = '${id}' ORDER BY Name LIMIT ${L}`, `SELECT COUNT() FROM Contact WHERE AccountId = '${id}'`,
        r => ({ id: String(r.Id), sobject: "Contact", name: str(r.Name) ?? "", sub: str(r.Title) ?? str(r.Email), mappable: true })),
      group(api, { key: "opportunities", label: "Opportunities", sobject: "Opportunity", icon: "trending-up" },
        `SELECT Id, Name, StageName, Amount FROM Opportunity WHERE AccountId = '${id}' ORDER BY CreatedDate DESC LIMIT ${L}`, `SELECT COUNT() FROM Opportunity WHERE AccountId = '${id}'`,
        r => ({ id: String(r.Id), sobject: "Opportunity", name: str(r.Name) ?? "", sub: [str(r.StageName), money(r.Amount)].filter(Boolean).join(" · ") || null })),
      group(api, { key: "quotes", label: "Quotes", sobject: "Quote", icon: "file-text" },
        `SELECT Id, Name, QuoteNumber, Status FROM Quote WHERE AccountId = '${id}' ORDER BY CreatedDate DESC LIMIT ${L}`, `SELECT COUNT() FROM Quote WHERE AccountId = '${id}'`,
        r => ({ id: String(r.Id), sobject: "Quote", name: str(r.Name) ?? str(r.QuoteNumber) ?? "", sub: [str(r.QuoteNumber), str(r.Status)].filter(Boolean).join(" · ") || null })),
      group(api, { key: "orders", label: "Orders", sobject: "Order", icon: "shopping-cart" },
        `SELECT Id, OrderNumber, Status, TotalAmount FROM Order WHERE AccountId = '${id}' ORDER BY CreatedDate DESC LIMIT ${L}`, `SELECT COUNT() FROM Order WHERE AccountId = '${id}'`,
        r => ({ id: String(r.Id), sobject: "Order", name: str(r.OrderNumber) ?? "", sub: [str(r.Status), money(r.TotalAmount)].filter(Boolean).join(" · ") || null })),
      group(api, { key: "cases", label: "Cases", sobject: "Case", icon: "life-buoy" },
        `SELECT Id, CaseNumber, Subject, Status FROM Case WHERE AccountId = '${id}' ORDER BY CreatedDate DESC LIMIT ${L}`, `SELECT COUNT() FROM Case WHERE AccountId = '${id}'`,
        r => ({ id: String(r.Id), sobject: "Case", name: str(r.CaseNumber) ?? "", sub: [str(r.Subject), str(r.Status)].filter(Boolean).join(" · ") || null })),
    ]);
    return { center, groups };
  }
  const [c] = await api.query<Row>(`SELECT Id, Name, Title, Email, AccountId, Account.Name, ReportsToId, ReportsTo.Name, ReportsTo.Title FROM Contact WHERE Id = '${id}' LIMIT 1`);
  if (!c) throw new CrmInputError(`No contact with Id ${id} in this org.`);
  const center: RelationshipItem = { id, sobject: "Contact", name: str(c.Name) ?? id, sub: [str(c.Title), str(c.Email)].filter(Boolean).join(" · ") || null };
  const accountId = str(c.AccountId);
  const groups = await Promise.all([
    Promise.resolve<RelationshipGroup>({ key: "account", label: "Account", sobject: "Account", icon: "building", total: accountId ? 1 : 0, items: accountId ? [{ id: accountId, sobject: "Account", name: rel(c, "Account") ?? accountId, sub: null, mappable: true }] : [] }),
    Promise.resolve<RelationshipGroup>({ key: "reportsTo", label: "Reports To", sobject: "Contact", icon: "user", total: c.ReportsToId ? 1 : 0, items: c.ReportsToId ? [{ id: String(c.ReportsToId), sobject: "Contact", name: rel(c, "ReportsTo") ?? String(c.ReportsToId), sub: rel(c, "ReportsTo", "Title"), mappable: true }] : [] }),
    group(api, { key: "reports", label: "Direct Reports", sobject: "Contact", icon: "users" },
      `SELECT Id, Name, Title FROM Contact WHERE ReportsToId = '${id}' ORDER BY Name LIMIT ${L}`, `SELECT COUNT() FROM Contact WHERE ReportsToId = '${id}'`,
      r => ({ id: String(r.Id), sobject: "Contact", name: str(r.Name) ?? "", sub: str(r.Title), mappable: true })),
    group(api, { key: "opportunities", label: "Opportunities (Contact Roles)", sobject: "Opportunity", icon: "trending-up" },
      `SELECT OpportunityId, Opportunity.Name, Opportunity.StageName, Role, IsPrimary FROM OpportunityContactRole WHERE ContactId = '${id}' ORDER BY CreatedDate DESC LIMIT ${L}`, `SELECT COUNT() FROM OpportunityContactRole WHERE ContactId = '${id}'`,
      r => ({ id: String(r.OpportunityId), sobject: "Opportunity", name: rel(r, "Opportunity") ?? "", sub: [str(r.Role), rel(r, "Opportunity", "StageName"), r.IsPrimary ? "Primary" : null].filter(Boolean).join(" · ") || null })),
    group(api, { key: "cases", label: "Cases", sobject: "Case", icon: "life-buoy" },
      `SELECT Id, CaseNumber, Subject, Status FROM Case WHERE ContactId = '${id}' ORDER BY CreatedDate DESC LIMIT ${L}`, `SELECT COUNT() FROM Case WHERE ContactId = '${id}'`,
      r => ({ id: String(r.Id), sobject: "Case", name: str(r.CaseNumber) ?? "", sub: [str(r.Subject), str(r.Status)].filter(Boolean).join(" · ") || null })),
    accountId
      ? group(api, { key: "colleagues", label: "Colleagues at the Account", sobject: "Contact", icon: "users" },
        `SELECT Id, Name, Title FROM Contact WHERE AccountId = '${accountId}' AND Id != '${id}' ORDER BY Name LIMIT ${L}`, `SELECT COUNT() FROM Contact WHERE AccountId = '${accountId}' AND Id != '${id}'`,
        r => ({ id: String(r.Id), sobject: "Contact", name: str(r.Name) ?? "", sub: str(r.Title), mappable: true }))
      : Promise.resolve<RelationshipGroup>({ key: "colleagues", label: "Colleagues at the Account", sobject: "Contact", icon: "users", items: [], total: 0 }),
  ]);
  return { center, groups };
}

/* ── Bulk actions ── */

export interface BulkResult { id: string; ok: boolean; error?: string; conversion?: CreatedConversion }
const MAX_BULK = 100;
function checkIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || !ids.length) throw new CrmInputError("Pick at least one record.");
  if (ids.length > MAX_BULK) throw new CrmInputError(`At most ${MAX_BULK} records at a time.`);
  const out = [...new Set(ids.map(String))];
  if (out.some(i => !SFID.test(i))) throw new CrmInputError("One of the picked records isn't a Salesforce Id.");
  return out;
}
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The org's converted Lead statuses (the Convert Lead picker). */
export async function convertedStatuses(api: CrmApi): Promise<string[]> {
  return (await leadStatuses(api)).filter(s => s.converted).map(s => s.value);
}

/** Convert each picked lead natively (one at a time, so one failure doesn't stop the rest). */
export async function convertLeads(api: CrmApi, ids: unknown, status: unknown): Promise<BulkResult[]> {
  const list = checkIds(ids);
  const statuses = await leadStatuses(api);
  if (typeof status !== "string" || !isConvertedStatus(statuses, status)) throw new CrmInputError(`Pick a converted Lead Status (${statuses.filter(s => s.converted).map(s => s.value).join(", ") || "none in this org"}).`);
  const exact = statuses.find(s => s.converted && s.value.toLowerCase() === status.trim().toLowerCase())!.value;
  const already = new Set((await api.query<{ Id: string }>(`SELECT Id FROM Lead WHERE IsConverted = true AND Id IN (${list.map(i => `'${i}'`).join(",")})`)).map(r => r.Id.slice(0, 15)));
  const out: BulkResult[] = [];
  for (const id of list) {
    if (already.has(id.slice(0, 15))) { out.push({ id, ok: false, error: "Already converted." }); continue; }
    try { out.push({ id, ok: true, conversion: await describeConversion(api, await convertLead(api, id, exact)) }); }
    catch (e) { out.push({ id, ok: false, error: e instanceof LeadConvertError ? e.message : errText(e) }); }
  }
  return out;
}

export interface CaseEscalationInfo { escalatedStatus: string | null; highPriority: string | null }
export async function caseEscalationInfo(api: CrmApi): Promise<CaseEscalationInfo> {
  const d = await api.describe("Case");
  const pick = (field: string, want: string) => d.fields.find(f => f.name === field)?.picklistValues?.find(p => p.active && p.value.toLowerCase() === want)?.value ?? null;
  return { escalatedStatus: pick("Status", "escalated"), highPriority: pick("Priority", "high") };
}

/** Escalate: Status → the org's "Escalated" value (and Priority → High when asked). */
export async function escalateCases(api: CrmApi, ids: unknown, raisePriority: boolean): Promise<BulkResult[]> {
  const list = checkIds(ids);
  const info = await caseEscalationInfo(api);
  if (!info.escalatedStatus) throw new CrmInputError("This org's Case Status picklist has no active \"Escalated\" value — add it in Setup → Case → Status, then try again.");
  const fields: Record<string, unknown> = { Status: info.escalatedStatus };
  if (raisePriority && info.highPriority) fields.Priority = info.highPriority;
  const out: BulkResult[] = [];
  for (const id of list) {
    try { await api.update("Case", id, fields); out.push({ id, ok: true }); } catch (e) { out.push({ id, ok: false, error: errText(e) }); }
  }
  return out;
}

export interface CaseOwnerOption { id: string; name: string; kind: "User" | "Queue"; sub: string | null }
/** Active users + queues that can own Cases (the Bulk Assign picker). */
export async function searchCaseOwners(api: CrmApi, q: string): Promise<CaseOwnerOption[]> {
  const term = q.trim().slice(0, 80);
  const w = term ? ` AND Name LIKE '${like(term)}'` : "";
  const [users, queues] = await Promise.all([
    api.query<Row>(`SELECT Id, Name, Email FROM User WHERE IsActive = true AND UserType = 'Standard'${w} ORDER BY Name LIMIT 10`),
    api.query<Row>(`SELECT QueueId, Queue.Name FROM QueueSobject WHERE SobjectType = 'Case'${term ? ` AND Queue.Name LIKE '${like(term)}'` : ""} ORDER BY Queue.Name LIMIT 10`).catch(() => [] as Row[]),
  ]);
  return [
    ...queues.map(r => ({ id: String(r.QueueId), name: rel(r, "Queue") ?? String(r.QueueId), kind: "Queue" as const, sub: "Case queue" })),
    ...users.map(r => ({ id: String(r.Id), name: str(r.Name) ?? String(r.Id), kind: "User" as const, sub: str(r.Email) })),
  ];
}

/** Bulk Assign: OwnerId → the picked user or Case queue. */
export async function assignCases(api: CrmApi, ids: unknown, ownerId: unknown): Promise<BulkResult[]> {
  const list = checkIds(ids);
  if (typeof ownerId !== "string" || !SFID.test(ownerId) || !/^(005|00G)/.test(ownerId)) throw new CrmInputError("Pick a user or a Case queue to assign to.");
  const out: BulkResult[] = [];
  for (const id of list) {
    try { await api.update("Case", id, { OwnerId: ownerId }); out.push({ id, ok: true }); } catch (e) { out.push({ id, ok: false, error: errText(e) }); }
  }
  return out;
}
