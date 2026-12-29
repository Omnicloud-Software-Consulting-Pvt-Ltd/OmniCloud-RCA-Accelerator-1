import type { PromptGuideConfig, PromptGuideExample } from "@/lib/ai/promptGuideConfig";
import { DEMO, DEMO_LABEL, STORY, STORY_LABEL } from "@/lib/ai/promptGuides/storyline";
import { CRM_OBJECTS, crmFields, type CrmObjectId } from "@/lib/crm/objects";

/**
 * Prompt guides for the Core CRM AI prompts (Accounts, Contacts, Leads, Opportunities, Cases) and the multi-record "Create with AI"
 * workspace. Required / optional fields are read from the same spec the parser and payload builder use (lib/crm/objects.ts), and
 * every behavior claimed here is what lib/crm/server/{plan,payload}.ts actually does.
 */

const fieldHint = (object: CrmObjectId) => crmFields(object).map(f => ({
  label: f.label,
  hint: f.lookup
    ? `Existing ${f.lookup === "Pricebook2" ? "Price Book" : f.lookup} by name${f.lookup === "Case" ? " (case number)" : ""} — or a record created in the same prompt.`
    : f.type === "select" ? `One of your org's ${f.label} values${f.options?.length ? ` (e.g. ${f.options.slice(0, 3).join(", ")})` : ""}.`
    : f.type === "date" ? "A date — \"Dec 31 2026\", \"end of quarter\", \"in 30 days\"."
    : f.type === "currency" ? "An amount — \"$120k\", \"1.2 million\", \"₹3,00,000\"." : undefined,
}));

type CrmExample = PromptGuideExample & { related?: boolean };
const S = STORY;
const story = (step: string) => `${STORY_LABEL} · ${step}`;
const demo = (what: string) => `${DEMO_LABEL} · ${what}`;

/**
 * 3–5 examples per object. "Northwind story" examples continue each other (the Account created first is the one the Contact,
 * Opportunity and Case examples name); "Demo org data" examples use records that already exist in a Salesforce demo org.
 * `related: true` = the prompt also describes related NEW records (created together on Create Record). Every example is
 * parsed by the built-in rules in lib/crm/crm.test.ts.
 */
export const CRM_EXAMPLES: Record<CrmObjectId, CrmExample[]> = {
  accounts: [
    { label: story("1. the customer account"), prompt: `Create an account ${S.account} in Technology, type Customer, phone 416-555-0142, website northwindtraders.com, 250 employees, annual revenue $8M, billing street ${S.street}, billing city ${S.city}, billing state ${S.state}, billing postal code ${S.postalCode}, billing country ${S.country}`, details: ["Every later Northwind example (contacts, opportunity, case, quote, order, billing, tax) uses this account.", "The Ontario, Canada address is what the Canada HST tax examples match on."] },
    { label: story("account + contact + opportunity in one prompt"), related: true, prompt: `Create an account ${S.account} in Technology, type Customer, billing city ${S.city}, billing state ${S.state}, billing country ${S.country}, with a contact ${S.contact}, title CFO, email ${S.contactEmail}, and an opportunity "${S.opportunity}" worth $60k closing end of quarter, stage Qualification`, details: ["Use this INSTEAD of the separate account, contact and opportunity examples, not as well.", "The account is created first, then the contact and the opportunity linked to it."] },
    { label: demo("child of an existing account"), prompt: `Create an account Edge Communications West, parent account ${DEMO.account}, type Customer, industry Communications, phone 512-555-0170, billing city Austin, billing country United States`, details: [`${DEMO.account} already exists in a Salesforce demo org; it becomes the Parent Account.`] },
    { label: demo("another existing parent"), prompt: `Create an account Burlington Textiles Canada, parent account ${DEMO.account2}, type Customer, industry Apparel, billing city Montreal, billing state Quebec, billing country Canada` },
  ],
  contacts: [
    { label: story("2. the decision maker"), prompt: `Create a contact ${S.contact} at account ${S.account}, title CFO, email ${S.contactEmail}, phone 416-555-0143, mailing city ${S.city}, mailing country ${S.country}`, details: [`Needs the account ${S.account} (Accounts, Northwind story 1). ${S.contact} is later the order's Bill To Contact.`] },
    { label: story("3. the IT contact"), prompt: `Create a contact ${S.contact2} at account ${S.account}, title IT Manager, department IT, email ${S.contact2Email}, reports to ${S.contact}`, details: [`"reports to ${S.contact}" is looked up among existing contacts, so create her first.`] },
    { label: story("contact + new account in one prompt"), related: true, prompt: `Create a contact ${S.contact}, title CFO, email ${S.contactEmail}, and an account ${S.account} in Technology, billing city ${S.city}, billing country ${S.country}`, details: [`Only if ${S.account} doesn't exist yet: it is created first and becomes the contact's Account.`] },
    { label: demo("contact on an existing account"), prompt: `Create a contact Daniel Brooks at account ${DEMO.account}, title Procurement Manager, email daniel.brooks@edgecomm.com, reports to ${DEMO.contact}`, details: [`${DEMO.account} and ${DEMO.contact} already exist in a Salesforce demo org.`] },
    { label: demo("second existing account"), prompt: `Create a contact Sofia Alvarez at account ${DEMO.account2}, title Buyer, email sofia.alvarez@burlington.com, reports to ${DEMO.contact2}` },
  ],
  leads: [
    { label: story("a prospect who may become a customer"), prompt: `New hot lead ${S.lead} from ${S.leadCompany}, title Head of IT, email priya.nair@contosoretail.com, phone 647-555-0110, industry Retail, lead source Web, city ${S.city}, country ${S.country}`, details: ["\"hot\" sets Rating = Hot; Lead Status defaults to your org's default when not given."] },
    { label: story("two leads from the same company"), related: true, prompt: `Create a hot lead ${S.lead} from ${S.leadCompany}, email priya.nair@contosoretail.com, lead source Web, and a lead Tom Becker from ${S.leadCompany}, title Store Operations Manager, phone 647-555-0111`, details: [`The form shows ${S.lead}; Tom Becker is created alongside it.`] },
    { label: demo("lead from a demo-org company"), prompt: `Create a warm lead Ethan Wright from ${DEMO.account2}, title Plant Manager, email ethan.wright@burlington.com, industry Apparel, lead source Phone Inquiry`, details: ["Leads store the company as text. They are linked to an Account only when converted."] },
    { label: "Partner referral", prompt: "Create a cold lead Grace Kim from Fabrikam Logistics, title COO, email grace.kim@fabrikam.com, 1200 employees, lead source Partner Referral, country United States" },
  ],
  opportunities: [
    { label: story("4. the deal"), prompt: `Create opportunity "${S.opportunity}" for ${S.account} worth $60k closing end of quarter, stage Qualification, 30%, price book ${DEMO.priceBook}`, details: ["The Quote example later links to this opportunity by name.", "Close Date \"end of quarter\" is resolved from today's date."] },
    { label: story("a second deal for the same account"), prompt: `Create opportunity "Northwind Premium Support 2027" for ${S.account} worth $5,760 closing 2027-06-30, stage Prospecting, type Existing Customer - Upgrade` },
    { label: story("opportunity + new account in one prompt"), related: true, prompt: `Create an opportunity "${S.opportunity}" closing end of quarter, stage Qualification, amount 60000, and an account ${S.account} in Technology`, details: [`Only if ${S.account} doesn't exist yet: it is created first and becomes the opportunity's Account.`] },
    { label: demo("existing account"), prompt: `Create opportunity "Edge Communications Laptop Refresh" for ${DEMO.account} worth $45k closing in 60 days, stage Needs Analysis, price book ${DEMO.priceBook}` },
    { label: demo("second existing account"), prompt: `Create opportunity "Burlington Desktop Rollout" for ${DEMO.account2} worth $30k closing 2027-03-31, stage Prospecting, type New Customer` },
  ],
  cases: [
    { label: story("5. a support case"), prompt: `Open a high priority case for ${S.account} about the ${S.dock} not detecting the second monitor, contact ${S.contact2}, via email, case reason Performance`, details: [`The contact is searched within ${S.account}; ${S.contact2} is Contacts, Northwind story 3.`] },
    { label: story("installation request"), prompt: `Open a medium priority case for ${S.account} about installing 25 ${S.laptop} units, contact ${S.contact}, via phone, case reason Installation` },
    { label: story("case + new contact in one prompt"), related: true, prompt: `Open a high priority case about onboarding access, and a contact ${S.contact2}, email ${S.contact2Email}, at account ${S.account}`, details: ["The contact is created first and set as the case's Contact."] },
    { label: demo("existing account and contact"), prompt: `Open a high priority case for ${DEMO.account} about Laptop not powering on, contact ${DEMO.contact}, via web, case reason Breakdown` },
    { label: demo("second existing account"), prompt: `Open a low priority case for ${DEMO.account2} about Keyboard keys sticking, contact ${DEMO.contact2}, via phone` },
  ],
  catalogs: [
    { label: story("6. the catalog for the story products"), prompt: `Create a catalog "${S.catalog}", code NW-2027, catalog type Sales, effective from 2027-01-01 to 2027-12-31, description Workplace hardware and support for Northwind customers`, details: ["Catalog Type must be one of your org's values (usually Sales or ServiceProcess).", "The Product examples put the Northwind products into this catalog."] },
    { label: story("catalog + its categories in one prompt"), related: true, prompt: `Create a catalog "${S.catalog}", catalog type Sales, with a category ${S.categoryWorkstations}, code NW-WORK, and a category ${S.categoryPeripherals}, code NW-PERI`, details: ["The catalog is created first; both categories are created inside it."] },
    { label: demo("next year's hardware catalog"), prompt: `Create a catalog "Hardware Catalog 2027", code HW-2027, catalog type Sales, effective from 2027-01-01, description Next year's version of ${DEMO.catalog}` },
    { label: "Service catalog", prompt: "Create a catalog \"Northwind Services Catalog\", code NW-SVC, catalog type Sales, description Support and onboarding services" },
  ],
  categories: [
    { label: story("7. workstation category"), prompt: `Create a category ${S.categoryWorkstations} in catalog ${S.catalog}, code NW-WORK, sort order 1`, details: [`Needs the catalog ${S.catalog} (Catalogs, Northwind story 6).`] },
    { label: story("8. peripherals category"), prompt: `Create a category ${S.categoryPeripherals} in catalog ${S.catalog}, code NW-PERI, sort order 2` },
    { label: story("category + new catalog in one prompt"), related: true, prompt: `Create a category Accessories, code NW-ACC, sort order 3, and a catalog "Northwind Accessories Catalog", catalog type Sales`, details: ["The catalog is created first and becomes the category's Catalog."] },
    { label: demo("sub-category in an existing catalog"), prompt: `Create a category Gaming Laptops in catalog ${DEMO.catalog}, parent category ${DEMO.category}, code GAMING, sort order 4`, details: [`${DEMO.catalog} and its ${DEMO.category} category already exist in a Salesforce demo org; the parent is searched only inside that catalog.`] },
    { label: demo("another sub-category"), prompt: `Create a category Docking Stations in catalog ${DEMO.catalog}, parent category Accessories, code DOCKS, sort order 5` },
  ],
};

function guideExamples(object: CrmObjectId): Pick<PromptGuideConfig, "example" | "multipleExample" | "moreExamples"> {
  const all = CRM_EXAMPLES[object];
  const first = all.find(e => !e.related)!;
  const related = all.find(e => e.related)!;
  const strip = ({ related: _related, ...e }: CrmExample): PromptGuideExample => e;
  return { example: strip(first), multipleExample: strip(related), moreExamples: all.filter(e => e !== first && e !== related).map(strip) };
}

export function crmPromptGuide(object: CrmObjectId): PromptGuideConfig {
  const spec = CRM_OBJECTS[object];
  const fields = fieldHint(object);
  const req = crmFields(object).filter(f => f.required).map(f => f.label);
  return {
    title: `AI Prompt Guide — ${spec.singular}`,
    whatItCreates: `Type a prompt in the AI Prompt field and click Generate: the Create ${spec.singular} form below is filled from it (Salesforce ${spec.sobject}) — or fill the fields manually. If the prompt also describes related NEW records (e.g. an account's contacts), they are listed under the prompt and created and linked together when you click Create Record.`,
    requiredFields: fields.filter(f => req.includes(f.label)),
    optionalFields: fields.filter(f => !req.includes(f.label)),
    capabilities: [
      "Name the fields in plain English: \"phone 212-555-0199\", \"industry Healthcare\", \"stage Prospecting\".",
      "Mention related records by name — accounts, contacts, owners (users), price books, campaigns, parent cases, catalogs, parent categories.",
      "Describe related new records in the same prompt (\"… with a contact John Doe and an opportunity …\") — up to 25 records.",
      "Emails, phone numbers, websites, amounts (\"$50k\"), percentages and dates are recognized anywhere in the sentence.",
    ],
    interpretationNotes: [
      "Generate only fills the form — anything you typed that the prompt doesn't mention is kept, and every field stays editable.",
      "Picklist values are checked against YOUR org's values; anything else is dropped and reported.",
      "Existing records are searched in Salesforce by name: one match is filled in, several matches let you pick, none is reported — Ids are never invented.",
      "Related new records are created in dependency order; untick any you don't want. One that fails doesn't undo the others.",
      "With an AI key configured in Setup the AI reads the prompt; otherwise the built-in parser does (it understands \"label value\" phrases best).",
    ],
    // The first single-record example, then the first "with related records" one, then the rest in story order.
    ...guideExamples(object),
    reviewNote: "Nothing is saved from the prompt: review the filled form, then Preview Record → Create Record.",
    commonErrors: [
      "\"… isn't a value in this org\" — use one of the picklist values shown in the form.",
      "\"… matches N records — pick one\" — choose the right record in the lookup list.",
      "\"Your org also requires …\" — the org has an extra required field this form doesn't collect; ask your admin or fill it in Salesforce.",
      "A related record that \"can't be created\" — its problem is shown under the prompt; fix the prompt and Generate again.",
    ],
  };
}
