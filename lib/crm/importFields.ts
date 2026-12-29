/**
 * Bulk import (CSV / Excel) field definitions for the Core CRM objects — derived from the SAME field spec the create form, prompt
 * and payload builder use (lib/crm/objects.ts), so a column maps to exactly the Salesforce field the form writes. Client-safe.
 */
import type { ImportFieldDef, ImportToolkitConfig } from "@/lib/import/columnMapping";
import { CRM_OBJECTS, crmFields, type CrmFieldDef, type CrmObjectId } from "./objects";

/** Prompt-only aliases (prepositions/verbs) never make sense as a spreadsheet header. */
const PROMPT_ONLY = new Set(["at", "for", "from", "called", "named", "about", "regarding", "owned by", "assign to", "assigned to", "closes", "closing", "close", "worth", "valued at", "issue", "reported by", "channel", "parent", "manager", "cell", "source", "owner", "account", "contact", "customer", "status", "origin", "reason", "name", "company", "catalog", "starting", "ending", "sort", "position"]);

const FORMAT: Record<CrmFieldDef["type"], string> = {
  text: "Text", email: "Email", phone: "Phone", url: "URL", number: "Number", currency: "Number (amount)", date: "Date (YYYY-MM-DD)", select: "Picklist", textarea: "Long text",
};

const EXAMPLE_ROWS: Record<CrmObjectId, Record<string, string>[]> = {
  accounts: [
    { accountName: "Acme Health", phone: "(212) 555-0199", website: "https://acmehealth.com", type: "Customer", industry: "Healthcare", annualRevenue: "2500000", employees: "500", billingCity: "New York", billingState: "NY", billingCountry: "United States" },
    { accountName: "Globex Europe", industry: "Technology", type: "Prospect", parentAccount: "Globex", billingCity: "Berlin", billingCountry: "Germany", rating: "Warm" },
  ],
  contacts: [
    { firstName: "John", lastName: "Doe", title: "CFO", email: "john@acmehealth.com", phone: "(212) 555-0101", accountName: "Acme Health", mailingCity: "New York" },
    { firstName: "Maria", lastName: "Lopez", title: "IT Director", email: "maria@globex.com", accountName: "Globex Europe", reportsTo: "John Doe" },
  ],
  leads: [
    { firstName: "Jane", lastName: "Smith", company: "Initech", email: "jane@initech.com", status: "Open - Not Contacted", leadSource: "Web", rating: "Hot", industry: "Technology" },
    { firstName: "Ravi", lastName: "Kumar", company: "Umbrella Labs", phone: "+91 98450 00000", status: "Working - Contacted", city: "Bengaluru", country: "India" },
  ],
  opportunities: [
    { opportunityName: "Acme Health — Renewal 2027", accountName: "Acme Health", closeDate: "2026-12-31", stage: "Negotiation/Review", amount: "120000", probability: "60" },
    { opportunityName: "Globex Expansion", accountName: "Globex Europe", closeDate: "2027-03-31", stage: "Prospecting", amount: "45000", type: "New Customer" },
  ],
  cases: [
    { subject: "Login failures since update", accountName: "Acme Health", contactName: "John Doe", priority: "High", origin: "Email", status: "New" },
    { subject: "Invoice question", accountName: "Globex Europe", priority: "Medium", origin: "Phone", description: "Customer asks about the November invoice." },
  ],
  catalogs: [
    { catalogName: "Enterprise Catalog 2027", code: "ENT-2027", catalogType: "Sales", effectiveStartDate: "2027-01-01", effectiveEndDate: "2027-12-31", description: "Products sold to enterprise customers." },
    { catalogName: "Partner Catalog", code: "PARTNER", catalogType: "Sales" },
  ],
  categories: [
    { categoryName: "Laptops", catalog: "Enterprise Catalog 2027", code: "LAPTOPS", sortOrder: "1" },
    { categoryName: "Gaming Laptops", catalog: "Enterprise Catalog 2027", parentCategory: "Laptops", sortOrder: "2" },
  ],
};

export function crmImportFields(object: CrmObjectId, orgOptions: Record<string, string[]> = {}): ImportFieldDef[] {
  const sobject = CRM_OBJECTS[object].sobject;
  return crmFields(object).map(f => {
    const extra = (f.aliases ?? []).filter(a => !PROMPT_ONLY.has(a.toLowerCase()));
    const refName = f.lookup ? [f.sf.replace(/Id$/, ""), `${f.sf.replace(/Id$/, "")} Name`] : [];
    const example = EXAMPLE_ROWS[object].find(r => r[f.id])?.[f.id] ?? "";
    return {
      key: f.id,
      label: f.label,
      required: !!f.required,
      aliases: [...new Set([f.label, f.id, f.sf, `${sobject} ${f.label}`, ...refName, ...extra])],
      toolkit: {
        format: f.lookup ? `${f.lookup === "Pricebook2" ? "Price Book" : f.lookup} name` : FORMAT[f.type],
        example,
        description: `Writes ${sobject}.${f.sf}.`,
        ...(f.lookup ? { relationship: { object: f.lookup, note: `Matched to an existing ${f.lookup === "Pricebook2" ? "active Price Book" : f.lookup} by exact ${f.lookup === "Case" ? "case number" : f.lookup === "User" ? "name or email" : "name"} — a name that matches none or several is reported, never guessed.` } } : {}),
        ...(f.type === "select" && orgOptions[f.id]?.length ? { expectedValues: orgOptions[f.id] } : {}),
      },
    };
  });
}

export function crmImportToolkit(object: CrmObjectId): ImportToolkitConfig {
  const rows = EXAMPLE_ROWS[object];
  const cols = crmFields(object).map(f => f.id).filter(id => rows.some(r => r[id]));
  return { moduleLabel: CRM_OBJECTS[object].singular + "s", exampleColumns: cols, exampleRows: rows };
}

/** One spreadsheet row → form values (UI field ids) through the column mapping. */
export function rowToValues(row: Record<string, string>, mapping: Record<string, string | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [fieldId, header] of Object.entries(mapping)) {
    const v = header ? (row[header] ?? "").trim() : "";
    if (v) out[fieldId] = v;
  }
  return out;
}
