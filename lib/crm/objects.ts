/**
 * Core CRM objects (Data → Core CRM: Accounts, Contacts, Leads, Opportunities, Cases) + the Revenue Cloud product catalog
 * (Data → Revenue Cloud Core: Catalogs = ProductCatalog, Categories = ProductCategory) — the ONE field spec shared by the create
 * form, the prompt interpreter and the server payload builder. Every UI field states the Salesforce field it writes (`sf`); lookups
 * state the object they search (`lookup`) and are written as an Id resolved from Salesforce (never typed or AI-supplied).
 *
 * `options` are only the fallback shown before the org's own picklist values load (GET /api/crm/[object]/meta replaces them).
 * Client-safe: no server imports.
 */

export type CrmObjectId = "accounts" | "contacts" | "leads" | "opportunities" | "cases" | "catalogs" | "categories";
export type CrmFieldType = "text" | "email" | "phone" | "url" | "number" | "currency" | "date" | "select" | "textarea";
export type CrmLookupObject = "Account" | "Contact" | "User" | "Campaign" | "Pricebook2" | "Case" | "ProductCatalog" | "ProductCategory";

export interface CrmFieldDef {
  id: string;
  label: string;
  type: CrmFieldType;
  /** Salesforce API field this UI field writes. */
  sf: string;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  span?: 1 | 2;
  /** Reference field: the UI value is a record name, the Id is resolved from Salesforce. */
  lookup?: CrmLookupObject;
  /** Extra words the prompt interpreter accepts for this field. */
  aliases?: string[];
}
export interface CrmSectionDef { id: string; label: string; icon: string; fields: CrmFieldDef[] }
export interface CrmObjectSpec { id: CrmObjectId; sobject: string; singular: string; sections: CrmSectionDef[]; keywords: string[] }

/** formData key holding the resolved Salesforce Id of a lookup field. */
export const lookupIdKey = (fieldId: string) => `${fieldId}__id`;

const COUNTRIES = ["United States", "Canada", "United Kingdom", "Australia", "Germany", "France", "Japan", "India", "Brazil", "Other"];
const SOURCES = ["Web", "Phone Inquiry", "Partner Referral", "Purchased List", "Other"];
const INDUSTRIES = ["Agriculture", "Apparel", "Banking", "Biotechnology", "Chemicals", "Communications", "Construction", "Consulting", "Education", "Electronics", "Energy", "Engineering", "Entertainment", "Environmental", "Finance", "Food & Beverage", "Government", "Healthcare", "Hospitality", "Insurance", "Machinery", "Manufacturing", "Media", "Not For Profit", "Recreation", "Retail", "Shipping", "Technology", "Telecommunications", "Transportation", "Utilities", "Other"];

const ACCOUNT: CrmSectionDef[] = [
  { id: "basic", label: "Basic Information", icon: "building", fields: [
    { id: "accountName", label: "Account Name", type: "text", sf: "Name", required: true, placeholder: "Enter account name", span: 2, aliases: ["name", "called", "named"] },
    { id: "phone", label: "Phone", type: "phone", sf: "Phone", placeholder: "(555) 000-0000" },
    { id: "website", label: "Website", type: "url", sf: "Website", placeholder: "https://example.com" },
    { id: "accountNumber", label: "Account Number", type: "text", sf: "AccountNumber", placeholder: "ACC-0001" },
    { id: "type", label: "Type", type: "select", sf: "Type", options: ["Analyst", "Competitor", "Customer", "Integrator", "Investor", "Partner", "Press", "Prospect", "Reseller", "Other"] },
    { id: "industry", label: "Industry", type: "select", sf: "Industry", options: INDUSTRIES },
  ] },
  { id: "business", label: "Business Details", icon: "briefcase", fields: [
    { id: "annualRevenue", label: "Annual Revenue", type: "currency", sf: "AnnualRevenue", placeholder: "0.00", aliases: ["revenue"] },
    { id: "employees", label: "Employees", type: "number", sf: "NumberOfEmployees", placeholder: "0", aliases: ["number of employees", "headcount"] },
    { id: "tickerSymbol", label: "Ticker Symbol", type: "text", sf: "TickerSymbol", placeholder: "ACME", aliases: ["ticker"] },
    { id: "ownership", label: "Ownership", type: "select", sf: "Ownership", options: ["Public", "Private", "Subsidiary", "Other"] },
  ] },
  { id: "billing", label: "Billing Address", icon: "map-pin", fields: [
    { id: "billingStreet", label: "Billing Street", type: "text", sf: "BillingStreet", placeholder: "123 Main St", span: 2, aliases: ["street", "address"] },
    { id: "billingCity", label: "City", type: "text", sf: "BillingCity", placeholder: "San Francisco", aliases: ["billing city"] },
    { id: "billingState", label: "State", type: "text", sf: "BillingState", placeholder: "CA", aliases: ["billing state", "province"] },
    { id: "billingZip", label: "Zip", type: "text", sf: "BillingPostalCode", placeholder: "94105", aliases: ["postal code", "zip code", "pin code"] },
    { id: "billingCountry", label: "Country", type: "select", sf: "BillingCountry", options: COUNTRIES, aliases: ["billing country"] },
  ] },
  { id: "relationships", label: "Relationships", icon: "git-branch", fields: [
    { id: "parentAccount", label: "Parent Account", type: "text", sf: "ParentId", lookup: "Account", placeholder: "Search accounts...", aliases: ["parent"] },
    { id: "accountOwner", label: "Account Owner", type: "text", sf: "OwnerId", lookup: "User", placeholder: "Search users...", aliases: ["owner", "owned by"] },
    { id: "accountSource", label: "Account Source", type: "select", sf: "AccountSource", options: SOURCES, aliases: ["source"] },
    { id: "rating", label: "Rating", type: "select", sf: "Rating", options: ["Hot", "Warm", "Cold"] },
  ] },
  { id: "notes", label: "Notes", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "Enter account description...", span: 2 },
  ] },
];

const CONTACT: CrmSectionDef[] = [
  { id: "identity", label: "Identity", icon: "user", fields: [
    { id: "firstName", label: "First Name", type: "text", sf: "FirstName", required: true, placeholder: "John" },
    { id: "lastName", label: "Last Name", type: "text", sf: "LastName", required: true, placeholder: "Doe", aliases: ["surname"] },
    { id: "title", label: "Title", type: "text", sf: "Title", placeholder: "VP of Sales", aliases: ["job title"] },
    { id: "email", label: "Email", type: "email", sf: "Email", placeholder: "john@example.com" },
    { id: "phone", label: "Phone", type: "phone", sf: "Phone", placeholder: "(555) 000-0000" },
    { id: "mobile", label: "Mobile", type: "phone", sf: "MobilePhone", placeholder: "(555) 000-0001", aliases: ["mobile phone", "cell"] },
  ] },
  { id: "organization", label: "Organization", icon: "building", fields: [
    { id: "accountName", label: "Account Name", type: "text", sf: "AccountId", lookup: "Account", placeholder: "Search accounts...", aliases: ["account", "company", "at"] },
    { id: "department", label: "Department", type: "text", sf: "Department", placeholder: "Sales" },
    { id: "reportsTo", label: "Reports To", type: "text", sf: "ReportsToId", lookup: "Contact", placeholder: "Search contacts...", aliases: ["manager"] },
  ] },
  { id: "address", label: "Address", icon: "map-pin", fields: [
    { id: "mailingStreet", label: "Mailing Street", type: "text", sf: "MailingStreet", placeholder: "123 Main St", span: 2, aliases: ["street", "address"] },
    { id: "mailingCity", label: "City", type: "text", sf: "MailingCity", placeholder: "San Francisco" },
    { id: "mailingState", label: "State", type: "text", sf: "MailingState", placeholder: "CA", aliases: ["province"] },
    { id: "mailingZip", label: "Zip", type: "text", sf: "MailingPostalCode", placeholder: "94105", aliases: ["postal code", "zip code", "pin code"] },
    { id: "mailingCountry", label: "Country", type: "select", sf: "MailingCountry", options: COUNTRIES },
  ] },
  { id: "notes", label: "Notes", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "Enter contact description...", span: 2 },
  ] },
];

const LEAD: CrmSectionDef[] = [
  { id: "identity", label: "Lead Information", icon: "user-plus", fields: [
    { id: "salutation", label: "Salutation", type: "select", sf: "Salutation", options: ["Mr.", "Ms.", "Mrs.", "Dr.", "Prof."] },
    { id: "firstName", label: "First Name", type: "text", sf: "FirstName", placeholder: "Jane" },
    { id: "lastName", label: "Last Name", type: "text", sf: "LastName", required: true, placeholder: "Smith", aliases: ["surname"] },
    { id: "title", label: "Title", type: "text", sf: "Title", placeholder: "Director of IT", aliases: ["job title"] },
    { id: "company", label: "Company", type: "text", sf: "Company", required: true, placeholder: "Company name", aliases: ["from", "at"] },
    { id: "status", label: "Lead Status", type: "select", sf: "Status", required: true, options: ["Open - Not Contacted", "Working - Contacted", "Closed - Converted", "Closed - Not Converted"], aliases: ["status"] },
  ] },
  { id: "contact", label: "Contact Details", icon: "send", fields: [
    { id: "email", label: "Email", type: "email", sf: "Email", placeholder: "jane@example.com" },
    { id: "phone", label: "Phone", type: "phone", sf: "Phone", placeholder: "(555) 000-0000" },
    { id: "mobile", label: "Mobile", type: "phone", sf: "MobilePhone", placeholder: "(555) 000-0001", aliases: ["mobile phone", "cell"] },
    { id: "website", label: "Website", type: "url", sf: "Website", placeholder: "https://example.com" },
  ] },
  { id: "qualification", label: "Qualification", icon: "sliders", fields: [
    { id: "leadSource", label: "Lead Source", type: "select", sf: "LeadSource", options: SOURCES, aliases: ["source"] },
    { id: "industry", label: "Industry", type: "select", sf: "Industry", options: INDUSTRIES },
    { id: "rating", label: "Rating", type: "select", sf: "Rating", options: ["Hot", "Warm", "Cold"] },
    { id: "annualRevenue", label: "Annual Revenue", type: "currency", sf: "AnnualRevenue", placeholder: "0.00", aliases: ["revenue"] },
    { id: "employees", label: "Employees", type: "number", sf: "NumberOfEmployees", placeholder: "0", aliases: ["number of employees", "headcount"] },
    { id: "leadOwner", label: "Lead Owner", type: "text", sf: "OwnerId", lookup: "User", placeholder: "Search users...", aliases: ["owner", "owned by", "assign to", "assigned to"] },
  ] },
  { id: "address", label: "Address", icon: "map-pin", fields: [
    { id: "street", label: "Street", type: "text", sf: "Street", placeholder: "123 Main St", span: 2, aliases: ["address"] },
    { id: "city", label: "City", type: "text", sf: "City", placeholder: "San Francisco" },
    { id: "state", label: "State", type: "text", sf: "State", placeholder: "CA", aliases: ["province"] },
    { id: "zip", label: "Zip", type: "text", sf: "PostalCode", placeholder: "94105", aliases: ["postal code", "zip code", "pin code"] },
    { id: "country", label: "Country", type: "select", sf: "Country", options: COUNTRIES },
  ] },
  { id: "notes", label: "Notes", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "Enter lead description...", span: 2 },
  ] },
];

const OPPORTUNITY: CrmSectionDef[] = [
  { id: "details", label: "Opportunity Details", icon: "trending-up", fields: [
    { id: "opportunityName", label: "Opportunity Name", type: "text", sf: "Name", required: true, placeholder: "Enter opportunity name", span: 2, aliases: ["name", "called", "named"] },
    { id: "accountName", label: "Account Name", type: "text", sf: "AccountId", lookup: "Account", required: true, placeholder: "Search accounts...", aliases: ["account", "for account", "customer", "for"] },
    { id: "closeDate", label: "Close Date", type: "date", sf: "CloseDate", required: true, aliases: ["closing", "closes", "close"] },
    { id: "stage", label: "Stage", type: "select", sf: "StageName", required: true, options: ["Prospecting", "Qualification", "Needs Analysis", "Value Proposition", "Id. Decision Makers", "Perception Analysis", "Proposal/Price Quote", "Negotiation/Review", "Closed Won", "Closed Lost"], aliases: ["stage name"] },
    { id: "amount", label: "Amount", type: "currency", sf: "Amount", placeholder: "0.00", aliases: ["worth", "valued at", "deal size"] },
    { id: "probability", label: "Probability", type: "number", sf: "Probability", placeholder: "0", aliases: ["probability %", "win probability"] },
  ] },
  { id: "additional", label: "Additional Info", icon: "info", fields: [
    { id: "leadSource", label: "Lead Source", type: "select", sf: "LeadSource", options: SOURCES, aliases: ["source"] },
    { id: "type", label: "Type", type: "select", sf: "Type", options: ["Existing Customer - Upgrade", "Existing Customer - Replacement", "Existing Customer - Downgrade", "New Customer"] },
    { id: "priceBook", label: "Price Book", type: "text", sf: "Pricebook2Id", lookup: "Pricebook2", placeholder: "Search price books...", aliases: ["pricebook"] },
    { id: "campaignSource", label: "Campaign Source", type: "text", sf: "CampaignId", lookup: "Campaign", placeholder: "Search campaigns...", aliases: ["campaign"] },
    { id: "opportunityOwner", label: "Opportunity Owner", type: "text", sf: "OwnerId", lookup: "User", placeholder: "Search users...", aliases: ["owner", "owned by"] },
  ] },
  { id: "forecast", label: "Forecast", icon: "bar-chart", fields: [
    { id: "forecastCategory", label: "Forecast Category", type: "select", sf: "ForecastCategoryName", options: ["Omitted", "Pipeline", "Best Case", "Commit", "Closed"], aliases: ["forecast"] },
    { id: "nextStep", label: "Next Step", type: "textarea", sf: "NextStep", placeholder: "Describe the next step...", span: 2 },
  ] },
  { id: "notes", label: "Notes", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "Enter opportunity description...", span: 2 },
  ] },
];

const CASE: CrmSectionDef[] = [
  { id: "details", label: "Case Details", icon: "life-buoy", fields: [
    { id: "subject", label: "Subject", type: "text", sf: "Subject", required: true, placeholder: "Short summary of the issue", span: 2, aliases: ["about", "regarding", "issue"] },
    { id: "status", label: "Status", type: "select", sf: "Status", options: ["New", "Working", "Escalated", "Closed"] },
    { id: "priority", label: "Priority", type: "select", sf: "Priority", options: ["High", "Medium", "Low"] },
    { id: "origin", label: "Case Origin", type: "select", sf: "Origin", options: ["Phone", "Email", "Web"], aliases: ["origin", "channel"] },
    { id: "type", label: "Type", type: "select", sf: "Type", options: ["Mechanical", "Electrical", "Electronic", "Structural", "Other"] },
    { id: "reason", label: "Case Reason", type: "select", sf: "Reason", options: ["Installation", "Equipment Complexity", "Performance", "Breakdown", "Equipment Design", "Feedback", "Other"], aliases: ["reason"] },
  ] },
  { id: "customer", label: "Customer", icon: "users", fields: [
    { id: "accountName", label: "Account Name", type: "text", sf: "AccountId", lookup: "Account", placeholder: "Search accounts...", aliases: ["account", "customer", "for account", "for"] },
    { id: "contactName", label: "Contact Name", type: "text", sf: "ContactId", lookup: "Contact", placeholder: "Search contacts...", aliases: ["contact", "reported by"] },
    { id: "parentCase", label: "Parent Case", type: "text", sf: "ParentId", lookup: "Case", placeholder: "Search cases...", aliases: ["parent"] },
    { id: "caseOwner", label: "Case Owner", type: "text", sf: "OwnerId", lookup: "User", placeholder: "Search users...", aliases: ["owner", "assign to", "assigned to"] },
  ] },
  { id: "web", label: "Web Information", icon: "globe", fields: [
    { id: "webName", label: "Web Name", type: "text", sf: "SuppliedName", placeholder: "Submitter name" },
    { id: "webEmail", label: "Web Email", type: "email", sf: "SuppliedEmail", placeholder: "submitter@example.com", aliases: ["email"] },
    { id: "webPhone", label: "Web Phone", type: "phone", sf: "SuppliedPhone", placeholder: "(555) 000-0000", aliases: ["phone"] },
    { id: "webCompany", label: "Web Company", type: "text", sf: "SuppliedCompany", placeholder: "Company name" },
  ] },
  { id: "notes", label: "Description", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "Describe the issue...", span: 2 },
    { id: "comments", label: "Internal Comments", type: "textarea", sf: "Comments", placeholder: "Internal notes for the support team...", span: 2 },
  ] },
];

// Product Catalog Management. Effective dates are datetime fields in Salesforce (sent as midnight UTC of the chosen day).
const CATALOG: CrmSectionDef[] = [
  { id: "details", label: "Catalog Details", icon: "layers", fields: [
    { id: "catalogName", label: "Catalog Name", type: "text", sf: "Name", required: true, placeholder: "Enterprise Catalog 2027", span: 2, aliases: ["name", "called", "named"] },
    { id: "code", label: "Code", type: "text", sf: "Code", placeholder: "ENT-2027", aliases: ["catalog code"] },
    { id: "catalogType", label: "Catalog Type", type: "select", sf: "CatalogType", options: ["Sales", "ServiceProcess"], aliases: ["type"] },
    { id: "catalogOwner", label: "Catalog Owner", type: "text", sf: "OwnerId", lookup: "User", placeholder: "Search users...", aliases: ["owner", "owned by"] },
  ] },
  { id: "effective", label: "Effective Dates", icon: "calendar", fields: [
    { id: "effectiveStartDate", label: "Effective Start Date", type: "date", sf: "EffectiveStartDate", aliases: ["start date", "effective from", "starting", "starts on", "valid from"] },
    { id: "effectiveEndDate", label: "Effective End Date", type: "date", sf: "EffectiveEndDate", aliases: ["end date", "effective until", "ending", "ends on", "expires on", "valid until"] },
  ] },
  { id: "notes", label: "Notes", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "What this catalog is for...", span: 2 },
  ] },
];

const CATEGORY: CrmSectionDef[] = [
  { id: "details", label: "Category Details", icon: "git-branch", fields: [
    { id: "categoryName", label: "Category Name", type: "text", sf: "Name", required: true, placeholder: "Laptops", span: 2, aliases: ["name", "called", "named"] },
    { id: "catalog", label: "Catalog", type: "text", sf: "CatalogId", lookup: "ProductCatalog", required: true, placeholder: "Search catalogs...", aliases: ["catalog", "in catalog", "under catalog"] },
    { id: "parentCategory", label: "Parent Category", type: "text", sf: "ParentCategoryId", lookup: "ProductCategory", placeholder: "Search categories in the catalog...", aliases: ["parent", "parent category", "under category", "subcategory of", "sub-category of"] },
    { id: "code", label: "Code", type: "text", sf: "Code", placeholder: "LAPTOPS", aliases: ["category code"] },
    { id: "sortOrder", label: "Sort Order", type: "number", sf: "SortOrder", placeholder: "1", aliases: ["sort", "position"] },
  ] },
  { id: "notes", label: "Notes", icon: "file-text", fields: [
    { id: "description", label: "Description", type: "textarea", sf: "Description", placeholder: "What belongs in this category (max 255 characters)...", span: 2 },
  ] },
];

export const CRM_OBJECTS: Record<CrmObjectId, CrmObjectSpec> = {
  accounts: { id: "accounts", sobject: "Account", singular: "Account", sections: ACCOUNT, keywords: ["account", "accounts"] },
  contacts: { id: "contacts", sobject: "Contact", singular: "Contact", sections: CONTACT, keywords: ["contact", "contacts"] },
  leads: { id: "leads", sobject: "Lead", singular: "Lead", sections: LEAD, keywords: ["lead", "leads"] },
  opportunities: { id: "opportunities", sobject: "Opportunity", singular: "Opportunity", sections: OPPORTUNITY, keywords: ["opportunity", "opportunities", "opp", "deal"] },
  cases: { id: "cases", sobject: "Case", singular: "Case", sections: CASE, keywords: ["case", "cases", "ticket"] },
  catalogs: { id: "catalogs", sobject: "ProductCatalog", singular: "Catalog", sections: CATALOG, keywords: ["catalog", "catalogs", "product catalog"] },
  categories: { id: "categories", sobject: "ProductCategory", singular: "Category", sections: CATEGORY, keywords: ["category", "categories", "subcategory", "sub-category", "product category"] },
};

export const CRM_OBJECT_IDS = Object.keys(CRM_OBJECTS) as CrmObjectId[];
export const isCrmObjectId = (v: unknown): v is CrmObjectId => typeof v === "string" && (CRM_OBJECT_IDS as string[]).includes(v);
export const crmFields = (id: CrmObjectId): CrmFieldDef[] => CRM_OBJECTS[id].sections.flatMap(s => s.fields);
/** UI field id → Salesforce field (the legacy `fieldMap` shape). */
export const crmFieldMap = (id: CrmObjectId): Record<string, string> => Object.fromEntries(crmFields(id).map(f => [f.id, f.sf]));

/** Live describe-derived metadata the form overlays on the static spec. */
export interface CrmObjectMeta {
  object: CrmObjectId;
  sobject: string;
  /** Picklist values from the org, keyed by UI field id. */
  options: Record<string, string[]>;
  /** Picklist default per UI field id (Salesforce's own default). */
  defaults: Record<string, string>;
  /** UI fields whose Salesforce field is missing or not createable for this user. */
  unavailable: { id: string; label: string; sf: string; reason: string }[];
  /** Fields the org requires on create that this form doesn't collect. */
  orgRequiredNotOnForm: { name: string; label: string }[];
}

export interface CrmLookupResult { id: string; name: string; sub?: string | null }

export interface CrmPromptResult {
  object: CrmObjectId;
  /** UI field id → value (lookups: the record name; their Ids under lookupIdKey). */
  values: Record<string, string>;
  lookups: { id: string; label: string; input: string; status: "resolved" | "ambiguous" | "not-found" | "unavailable"; candidates?: CrmLookupResult[]; message: string }[];
  notes: string[];
  missingRequired: string[];
  source: "ai" | "rules";
}
