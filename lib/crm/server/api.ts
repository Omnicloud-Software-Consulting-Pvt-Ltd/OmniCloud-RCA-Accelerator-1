import type { DescribeResult, SalesforceClient } from "@/lib/salesforce/client";
import { soqlEscape } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";
import { CRM_OBJECTS, crmFields, type CrmLookupObject, type CrmLookupResult, type CrmObjectId, type CrmObjectMeta } from "@/lib/crm/objects";

/** The Salesforce calls the CRM module makes — a narrow seam so the logic is testable against a mocked org. */
export interface CrmApi {
  describe(sobject: string): Promise<DescribeResult>;
  query<T = Record<string, unknown>>(soql: string): Promise<T[]>;
  /** SELECT COUNT() … → totalSize. */
  count(soql: string): Promise<number>;
  create(sobject: string, fields: Record<string, unknown>): Promise<{ id: string }>;
  update(sobject: string, id: string, fields: Record<string, unknown>): Promise<void>;
  remove(sobject: string, id: string): Promise<void>;
  /** Salesforce's native Lead conversion (Partner API convertLead): request body XML in, raw SOAP response text out. */
  convertLeadSoap(bodyXml: string): Promise<string>;
}

export function crmApiFor(client: SalesforceClient): CrmApi {
  return {
    describe: sobject => describeObjectCached(client, sobject),
    query: async <T,>(soql: string) => (await client.query<T>(soql)).records,
    count: async soql => (await client.query(soql)).totalSize,
    create: async (sobject, fields) => ({ id: (await client.createRecord(sobject, fields)).id }),
    update: (sobject, id, fields) => client.updateRecord(sobject, id, fields),
    remove: (sobject, id) => client.deleteRecord(sobject, id),
    convertLeadSoap: bodyXml => client.partnerSoapCall(bodyXml),
  };
}

export class CrmInputError extends Error {}

export const SFID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/* ── Metadata: the org's own picklists + which mapped fields this user can actually write ── */

export async function crmMeta(api: CrmApi, object: CrmObjectId): Promise<CrmObjectMeta> {
  const spec = CRM_OBJECTS[object];
  const d = await api.describe(spec.sobject);
  const byName = new Map(d.fields.map(f => [f.name, f]));
  const options: Record<string, string[]> = {};
  const defaults: Record<string, string> = {};
  const unavailable: CrmObjectMeta["unavailable"] = [];
  for (const f of crmFields(object)) {
    const df = byName.get(f.sf);
    if (!df) { unavailable.push({ id: f.id, label: f.label, sf: f.sf, reason: `${spec.sobject}.${f.sf} doesn't exist in this org.` }); continue; }
    if (!df.createable) { unavailable.push({ id: f.id, label: f.label, sf: f.sf, reason: `${spec.sobject}.${f.sf} isn't writable for your user (field-level security).` }); continue; }
    if (f.type === "select" && df.picklistValues?.length) {
      const active = df.picklistValues.filter(p => p.active);
      options[f.id] = active.map(p => p.value);
      const def = active.find(p => p.defaultValue);
      if (def) defaults[f.id] = def.value;
    }
  }
  const mapped = new Set(crmFields(object).map(f => f.sf));
  const orgRequiredNotOnForm = d.fields
    .filter(f => f.createable && f.nillable === false && !f.defaultedOnCreate && f.type !== "boolean" && !mapped.has(f.name))
    // Name compound parts (e.g. Contact.LastName is mapped; Name itself is not createable) never land here; OwnerId defaults to the running user.
    .filter(f => f.name !== "OwnerId")
    .map(f => ({ name: f.name, label: f.label }));
  return { object, sobject: spec.sobject, options, defaults, unavailable, orgRequiredNotOnForm };
}

/* ── Lookups: search and exact-name resolution, always read from the org ── */

const like = (q: string) => `%${soqlEscape(q).replace(/%/g, "\\%").replace(/_/g, "\\_")}%`;

interface LookupDef { soql: (where: string, extra: string) => string; nameWhere: (q: string) => string; exactWhere: (q: string) => string; row: (r: Record<string, unknown>) => CrmLookupResult }

const s = (v: unknown) => (typeof v === "string" ? v : null);
const rel = (r: Record<string, unknown>, k: string, f: string) => s((r[k] as Record<string, unknown> | null)?.[f]);

const LOOKUPS: Record<CrmLookupObject, LookupDef> = {
  Account: {
    soql: (w, x) => `SELECT Id, Name, BillingCity, BillingCountry FROM Account WHERE ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `Name LIKE '${like(q)}'`, exactWhere: q => `Name = '${soqlEscape(q)}'`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: [s(r.BillingCity), s(r.BillingCountry)].filter(Boolean).join(", ") || null }),
  },
  Contact: {
    soql: (w, x) => `SELECT Id, Name, Email, Account.Name FROM Contact WHERE ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `(Name LIKE '${like(q)}' OR Email LIKE '${like(q)}')`, exactWhere: q => `(Name = '${soqlEscape(q)}' OR Email = '${soqlEscape(q)}')`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: [s(r.Email), rel(r, "Account", "Name")].filter(Boolean).join(" · ") || null }),
  },
  User: {
    soql: (w, x) => `SELECT Id, Name, Email FROM User WHERE IsActive = true AND UserType = 'Standard' AND ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `(Name LIKE '${like(q)}' OR Email LIKE '${like(q)}')`, exactWhere: q => `(Name = '${soqlEscape(q)}' OR Email = '${soqlEscape(q)}' OR Username = '${soqlEscape(q)}')`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: s(r.Email) }),
  },
  Campaign: {
    soql: (w, x) => `SELECT Id, Name, Status FROM Campaign WHERE ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `Name LIKE '${like(q)}'`, exactWhere: q => `Name = '${soqlEscape(q)}'`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: s(r.Status) }),
  },
  Pricebook2: {
    soql: (w, x) => `SELECT Id, Name, IsStandard FROM Pricebook2 WHERE IsActive = true AND ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `Name LIKE '${like(q)}'`, exactWhere: q => `Name = '${soqlEscape(q)}'`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: r.IsStandard ? "Standard" : null }),
  },
  Case: {
    soql: (w, x) => `SELECT Id, CaseNumber, Subject FROM Case WHERE ${w}${x} ORDER BY CaseNumber DESC LIMIT 10`,
    nameWhere: q => `(CaseNumber LIKE '${like(q)}' OR Subject LIKE '${like(q)}')`, exactWhere: q => `CaseNumber = '${soqlEscape(q)}'`,
    row: r => ({ id: String(r.Id), name: s(r.CaseNumber) ?? String(r.Id), sub: s(r.Subject) }),
  },
  ProductCatalog: {
    soql: (w, x) => `SELECT Id, Name, Code, CatalogType FROM ProductCatalog WHERE ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `(Name LIKE '${like(q)}' OR Code LIKE '${like(q)}')`, exactWhere: q => `(Name = '${soqlEscape(q)}' OR Code = '${soqlEscape(q)}')`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: [s(r.Code), s(r.CatalogType)].filter(Boolean).join(" · ") || null }),
  },
  ProductCategory: {
    soql: (w, x) => `SELECT Id, Name, Code, Catalog.Name FROM ProductCategory WHERE ${w}${x} ORDER BY Name LIMIT 10`,
    nameWhere: q => `(Name LIKE '${like(q)}' OR Code LIKE '${like(q)}')`, exactWhere: q => `(Name = '${soqlEscape(q)}' OR Code = '${soqlEscape(q)}')`,
    row: r => ({ id: String(r.Id), name: s(r.Name) ?? String(r.Id), sub: [rel(r, "Catalog", "Name"), s(r.Code)].filter(Boolean).join(" · ") || null }),
  },
};

/**
 * Optional scoping by a parent record Id: Contacts under an Account (Case → Contact), Categories inside a Catalog
 * (Category → Parent Category). The parameter keeps its historical name `accountId`.
 */
function scope(object: CrmLookupObject, accountId?: string | null): string {
  if (!accountId || !SFID.test(accountId)) return "";
  if (object === "Contact") return ` AND AccountId = '${accountId}'`;
  if (object === "ProductCategory") return ` AND CatalogId = '${accountId}'`;
  return "";
}

/** The parent-record Id a lookup is scoped to, from values already resolved for the record (Salesforce field → Id). */
export function lookupScopeId(object: CrmObjectId, lookup: CrmLookupObject, resolved: { AccountId?: unknown; CatalogId?: unknown }): string | null {
  if (object === "cases" && lookup === "Contact") return typeof resolved.AccountId === "string" ? resolved.AccountId : null;
  if (object === "categories" && lookup === "ProductCategory") return typeof resolved.CatalogId === "string" ? resolved.CatalogId : null;
  return null;
}

export async function searchLookup(api: CrmApi, object: CrmLookupObject, q: string, accountId?: string | null): Promise<CrmLookupResult[]> {
  const def = LOOKUPS[object];
  const term = q.trim().slice(0, 80);
  const where = term ? def.nameWhere(term) : "Id != null";
  const rows = await api.query<Record<string, unknown>>(def.soql(where, scope(object, accountId)));
  return rows.map(def.row);
}

export type Resolution =
  | { status: "resolved"; record: CrmLookupResult }
  | { status: "ambiguous" | "not-found"; candidates: CrmLookupResult[] };

/**
 * Name → exactly one record, or the candidates. Never picks among several matches. `fuzzy` (prompt prefill only — the user reviews
 * the form) also accepts a single partial match; a save only accepts an exact name or an Id the user picked.
 */
export async function resolveLookup(api: CrmApi, object: CrmLookupObject, name: string, accountId?: string | null, opts: { fuzzy?: boolean } = {}): Promise<Resolution> {
  const def = LOOKUPS[object];
  const exact = (await api.query<Record<string, unknown>>(def.soql(def.exactWhere(name.trim()), scope(object, accountId)))).map(def.row);
  if (exact.length === 1) return { status: "resolved", record: exact[0] };
  if (exact.length > 1) return { status: "ambiguous", candidates: exact };
  const fuzzy = await searchLookup(api, object, name, accountId);
  if (opts.fuzzy && fuzzy.length === 1) return { status: "resolved", record: fuzzy[0] };
  return { status: fuzzy.length ? "ambiguous" : "not-found", candidates: fuzzy };
}

export const isLookupObject = (v: unknown): v is CrmLookupObject => typeof v === "string" && v in LOOKUPS;
