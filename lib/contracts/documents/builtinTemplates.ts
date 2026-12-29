/**
 * The 10 built-in document templates (§Left Sidebar "Built-in Templates"). Deliberately concise: a 5–6 line brief about the
 * agreement, then the required details as tables — Parties (Party A / Party B), Agreement Details (number, dates, term,
 * quote, totals) and the linked quote's line items ({{QuoteLineItems}}: amounts with and without discount, bundles nested) —
 * and a signature table. Users add their own clauses by duplicating a template and editing it.
 *
 * Bodies use ONLY the Template Studio's recognized top-level tags (h1/h2/h3/p/ul/ol/li/table/tr/th/td, inline strong/em/br;
 * see pdfTagConverter.ts). Table header cells may carry data-w="N" (relative column width in PDF/DOCX) and class="num"
 * (right-aligned). {{QuoteLineItems}} always sits on its own (it expands to a <table>).
 */
export interface BuiltinTemplateDef {
  key: string;
  name: string;
  bodyHtml: string;
}

const p = (s: string) => `<p>${s}</p>`;
const h2 = (s: string) => `<h2>${s}</h2>`;

/** Party A = the company, Party B = the customer, with the role each plays in this agreement. */
function parties(companyRole: string, customerRole: string): string {
  return h2("Parties") +
    "<table>" +
    `<tr><th data-w="1">Party</th><th data-w="2.2">Legal Name</th><th data-w="3">Address</th><th data-w="1.6">Referred to as</th></tr>` +
    `<tr><td><strong>Party A</strong></td><td>{{CompanyName}}</td><td>{{CompanyAddress}}</td><td>${companyRole}</td></tr>` +
    `<tr><td><strong>Party B</strong></td><td>{{CustomerName}}</td><td>{{CustomerAddress}}</td><td>${customerRole}</td></tr>` +
    "</table>";
}

/** The agreement's key details: number, status, dates, term, quote and commercial totals. */
function details(): string {
  const rows: [string, string][] = [
    ["Agreement Number", "{{ContractNumber}}"],
    ["Status", "{{Status}}"],
    ["Start Date", "{{StartDate}}"],
    ["End Date", "{{EndDate}}"],
    ["Term", "{{ContractTerm}} month(s)"],
    ["Quote", "{{QuoteNumber}} — {{QuoteName}}"],
    ["Quote Valid Until", "{{QuoteExpirationDate}}"],
    ["Billing Frequency", "{{BillingFrequency}}"],
    ["Currency", "{{Currency}}"],
    ["Total Contract Value", "<strong>{{GrandTotal}}</strong>"],
  ];
  return h2("Agreement Details") +
    `<table><tr><th data-w="1.4">Detail</th><th data-w="3">Value</th></tr>` +
    rows.map(([a, b]) => `<tr><td><strong>${a}</strong></td><td>${b}</td></tr>`).join("") +
    "</table>";
}

function lineItems(lead: string): string {
  return h2("Quote Line Items") + p(lead) + "{{QuoteLineItems}}";
}

function signatures(): string {
  return h2("Signatures") +
    "<table>" +
    `<tr><th data-w="1.2"></th><th data-w="2.5">Party A — {{CompanyName}}</th><th data-w="2.5">Party B — {{CustomerName}}</th></tr>` +
    "<tr><td><strong>Signature</strong></td><td><br/><br/></td><td><br/><br/></td></tr>" +
    "<tr><td><strong>Name</strong></td><td></td><td>{{AuthorizedSigner}}</td></tr>" +
    "<tr><td><strong>Title</strong></td><td></td><td></td></tr>" +
    "<tr><td><strong>Date</strong></td><td>{{CompanySignedDate}}</td><td>{{CustomerSignedDate}}</td></tr>" +
    "</table>";
}

function template(title: string, brief: string, companyRole: string, customerRole: string, itemsLead: string): string {
  return `<h1>${title}</h1>` +
    p("<em>Agreement No. {{ContractNumber}} · Effective {{StartDate}} to {{EndDate}}</em>") +
    h2("About this Agreement") + p(brief) +
    parties(companyRole, customerRole) +
    details() +
    lineItems(itemsLead) +
    signatures();
}

const ITEMS = "The products, services and bundles covered by this Agreement, as set out in Quote {{QuoteNumber}}:";

export const BUILTIN_TEMPLATES: BuiltinTemplateDef[] = [
  {
    key: "msa",
    name: "Master Service Agreement (MSA)",
    bodyHtml: template("Master Service Agreement",
      "This Master Service Agreement sets out the general terms under which Party A provides products and services to Party B. " +
      "It governs every order form, quote and statement of work the Parties agree, so each new purchase does not need its own full contract. " +
      "It covers how services are delivered and accepted, how fees are invoiced and paid, confidentiality, intellectual property, and each Party's liability. " +
      "The Agreement runs for the term shown below and may be renewed or terminated under its terms. " +
      "The products and pricing currently purchased are listed in the Quote Line Items table.",
      "Supplier", "Customer", ITEMS),
  },
  {
    key: "nda",
    name: "Non Disclosure Agreement (NDA)",
    bodyHtml: template("Non-Disclosure Agreement",
      "This Non-Disclosure Agreement protects the confidential information the Parties share while they evaluate and negotiate a business relationship. " +
      "Each Party agrees to use the other's confidential information only for that purpose and not to disclose it to anyone without a need to know. " +
      "Information that is public, already known, or independently developed is not covered. " +
      "On request, or when the Agreement ends, confidential information must be returned or destroyed. " +
      "The obligations apply for the term shown below; the transaction under discussion is listed in the Quote Line Items table for reference only.",
      "Disclosing / Receiving Party", "Disclosing / Receiving Party", "For reference, the proposed transaction under discussion, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "saas-subscription",
    name: "SaaS Subscription Agreement",
    bodyHtml: template("SaaS Subscription Agreement",
      "This SaaS Subscription Agreement gives Party B the right to access and use Party A's cloud services for the subscription term. " +
      "It sets out the subscriptions, user and usage limits, service availability and support Party A provides, and how customer data is protected. " +
      "Subscription fees are invoiced according to the billing frequency below and renew for further terms unless either Party gives notice. " +
      "Party B remains the owner of its data and may export it when the subscription ends. " +
      "The subscriptions and pricing are listed in the Quote Line Items table.",
      "Provider", "Subscriber", "The subscriptions, products and bundles purchased, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "software-license",
    name: "Software License Agreement",
    bodyHtml: template("Software License Agreement",
      "This Software License Agreement grants Party B a non-exclusive licence to install and use Party A's software for its internal business purposes. " +
      "The licensed products, quantities and licence metrics are those listed in the Quote Line Items table. " +
      "Party B may not resell, sublicense, modify or reverse-engineer the software, and Party A retains all ownership of it. " +
      "Where maintenance is purchased, Party A provides updates and technical support during the term. " +
      "The licence runs for the term shown below unless stated as perpetual.",
      "Licensor", "Licensee", "The software, licences and maintenance purchased, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "service",
    name: "Service Agreement",
    bodyHtml: template("Service Agreement",
      "This Service Agreement covers the professional services Party A will perform for Party B. " +
      "It describes the scope of the services and deliverables, how progress is managed, and how each deliverable is reviewed and accepted. " +
      "Changes to scope, schedule or fees are agreed in writing through change control. " +
      "Fees and any agreed expenses are invoiced as set out below, and Party B owns the deliverables once they are paid for. " +
      "The services and pricing are listed in the Quote Line Items table.",
      "Service Provider", "Client", "The services, deliverables and products purchased, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "support",
    name: "Support Agreement",
    bodyHtml: template("Support Agreement",
      "This Support Agreement sets out the technical support Party A provides for the products listed in the Quote Line Items table. " +
      "It covers how Party B reports issues, the support hours and channels, and the response times for each severity level. " +
      "Support includes problem diagnosis, fixes, updates and an escalation path for critical issues. " +
      "Issues caused by misuse, unsupported versions or third-party products are excluded. " +
      "Support runs for the term shown below and renews unless either Party gives notice.",
      "Provider", "Customer", "The products and support plans covered, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "consulting",
    name: "Consulting Agreement",
    bodyHtml: template("Consulting Agreement",
      "This Consulting Agreement engages Party A to provide advisory and consulting services to Party B. " +
      "Party A works as an independent contractor and decides how the services are performed, reporting progress regularly. " +
      "Fees are charged on a fixed-fee or time-and-materials basis as shown in the Quote Line Items table, plus any approved expenses. " +
      "Reports and work product prepared for Party B belong to Party B once paid for, while Party A keeps its own methods and know-how. " +
      "The engagement runs for the term shown below.",
      "Consultant", "Client", "The consulting services and fees, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "maintenance",
    name: "Maintenance Agreement",
    bodyHtml: template("Maintenance Agreement",
      "This Maintenance Agreement covers the ongoing maintenance Party A provides for the equipment and software listed in the Quote Line Items table. " +
      "It includes scheduled preventive maintenance and corrective repairs within agreed response times. " +
      "Parts and labour are included to the extent shown in the quote; other work is charged separately with Party B's approval. " +
      "Faults caused by misuse, unauthorised changes or conditions outside the manufacturer's specifications are excluded. " +
      "Coverage runs for the term shown below and renews unless either Party gives notice.",
      "Service Provider", "Customer", "The equipment, software and maintenance services covered, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "purchase",
    name: "Purchase Agreement",
    bodyHtml: template("Purchase Agreement",
      "This Purchase Agreement records Party B's purchase of the products listed in the Quote Line Items table from Party A, in the quantities and at the prices shown. " +
      "Party A delivers the products to Party B's address on the agreed dates, and risk passes to Party B on delivery. " +
      "Party B inspects the products on arrival and reports any shortage or defect promptly. " +
      "Payment is due as set out on the invoice, and title passes to Party B once the price is paid. " +
      "The products are covered by Party A's standard warranty.",
      "Seller", "Buyer", "The products, quantities and prices purchased, as set out in Quote {{QuoteNumber}}:"),
  },
  {
    key: "blank",
    name: "Custom Blank Template",
    bodyHtml: template("{{CompanyName}} Agreement",
      "Describe this agreement here in a few lines: its purpose, what each Party provides, and how long it lasts. " +
      "Insert merge fields from the toolbar and format with the editor above. " +
      "The Parties, Agreement Details and Quote Line Items tables below are filled in automatically from the contract and its quote.",
      "Company", "Customer", ITEMS),
  },
];
