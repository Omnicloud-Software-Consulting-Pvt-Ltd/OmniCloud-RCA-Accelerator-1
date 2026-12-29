/**
 * Config for the shared <PromptGuide> panel (components/ai/PromptGuide.tsx),
 * shown next to every AI-driven "Create" prompt in the app. One entry per
 * AI entry point — NOT one per Salesforce object, since Product single-create
 * (RCProductWorkspace) and Product multi-create (MultiProductWorkspace) are
 * genuinely different workflows with different required-field sets and
 * different multi-record behavior, so they get their own entries rather than
 * being forced into one.
 *
 * Every required/optional claim below was traced end-to-end (AI parse route
 * -> normalization/defaulting layer -> create route -> Salesforce payload)
 * against the actual code, not guessed. Where the current implementation
 * doesn't support something the field/example might imply (e.g. Quote/Order
 * prompts do not create line items; Bundle prompts create one root bundle,
 * not several independent ones), that limitation is called out explicitly
 * in `notes`/`multipleNote` rather than glossed over — this config must
 * never claim a capability the code doesn't have.
 */
import { DEMO, DEMO_LABEL, STORY, STORY_ADDRESS, STORY_LABEL } from "@/lib/ai/promptGuides/storyline";

const S = STORY;
const story = (step: string) => `${STORY_LABEL} · ${step}`;
const demo = (what: string) => `${DEMO_LABEL} · ${what}`;

export interface PromptGuideField {
  label: string;
  hint?: string;
}

export interface PromptGuideExample {
  label?: string;
  prompt: string;
  /** Optional explanation bullets under the example (what gets created, what Salesforce verifies, what's next). */
  details?: string[];
}

export interface PromptGuideConfig {
  /** Panel title, e.g. "AI Prompt Guide — Product". */
  title: string;
  /** One or two sentences: what does Generate actually create? */
  whatItCreates: string;
  /** Fields the workflow genuinely cannot proceed without. */
  requiredFields: PromptGuideField[];
  /** Fields that can be omitted — defaulted, skipped, or left blank. */
  optionalFields: PromptGuideField[];
  /** "What can I describe?" bullets — capabilities, not field names. */
  capabilities: string[];
  /** "How is this interpreted?" bullets — defaulting/lookup/no-fabrication behavior. */
  interpretationNotes: string[];
  example: PromptGuideExample;
  /** A second example specifically demonstrating multi-record description, where supported. */
  multipleExample?: PromptGuideExample;
  /** Explains multi-record behavior (or its current absence) for this workflow. */
  multipleNote?: string;
  /** Warnings/limitations worth flagging (fields that look supported but aren't persisted, etc.). */
  notes?: string[];
  /** Reinforces the existing Generate -> extract -> review -> create workflow; never bypass review. */
  reviewNote: string;
  /** Further examples after `example` / `multipleExample`. */
  moreExamples?: PromptGuideExample[];
  /** Optional "Prerequisites" tab. */
  prerequisites?: string[];
  /** Optional "Errors & next steps" tab. */
  commonErrors?: string[];
  nextSteps?: string[];
}

export type PromptGuideModule =
  | "product"
  | "productMulti"
  | "attribute"
  | "bundle"
  | "quote"
  | "order"
  | "contract"
  | "billing"
  | "usage";

export const promptGuideConfig: Record<PromptGuideModule, PromptGuideConfig> = {
  product: {
    title: "AI Prompt Guide — Product",
    whatItCreates: "Creates one Revenue Cloud Product — plus its Catalog, Category, Selling Model, and a Price Book Entry, wherever those are resolvable — from a natural-language description.",
    requiredFields: [
      { label: "Product Name", hint: "Deploy is blocked until this is filled in." },
      { label: "Product Family", hint: "This app requires it before Deploy, even though Salesforce itself may not — describe it explicitly, e.g. \"family Computers\"." },
    ],
    optionalFields: [
      { label: "Product Code", hint: "Auto-generated from the Product Name if you don't specify one." },
      { label: "Catalog", hint: "Found or created automatically if it doesn't already exist." },
      { label: "Category", hint: "Found or created automatically — needs a Catalog to also be given." },
      { label: "Product Type", hint: "Only a value of \"Bundle\" is actually written to Salesforce today; other values show in the review but aren't sent." },
      { label: "Active Status", hint: "Defaults to Active if not mentioned — say \"inactive\" to override." },
      { label: "Description", hint: "Left blank if not mentioned; Salesforce falls back to showing the Product Name." },
      { label: "Selling Model", hint: "Matched against real Selling Models in your org — skipped (not an error) if it can't be resolved." },
      { label: "Base Price & Currency", hint: "Adds a Price Book Entry. Needs a Price Book too, which defaults to \"Standard Price Book\" once you give a price." },
      { label: "Configurable attributes", hint: "Specs you name (e.g. \"RAM 16GB or 32GB\") are captured as attributes for the product." },
    ],
    capabilities: [
      "Name, family, catalog, category, type, price, currency, and active status.",
      "Configurable attributes/specs mentioned by name, e.g. \"RAM 16GB or 32GB, RGB keyboard\".",
    ],
    interpretationNotes: [
      "Only fields you actually mention are filled in — nothing is guessed or inferred.",
      "Anything left out stays blank, or keeps Salesforce's own default (like Active = Yes), rather than being invented.",
    ],
    example: { label: story("9. the main product"), prompt: `Create ${S.laptop} with product family Hardware, catalog ${S.catalog}, category ${S.categoryWorkstations}, product code ${S.laptopCode}, selling model One Time, and base price 1200.`, details: [`Uses the catalog and category from the Catalogs / Categories examples (created here if they don't exist yet).`, "Next: give it attributes in Attribute Studio (Attribute examples), then put it in the bundle and on the quote."] },
    moreExamples: [
      { label: story("10. an accessory"), prompt: `Create ${S.dock} with product family Hardware, catalog ${S.catalog}, category ${S.categoryPeripherals}, product code ${S.dockCode}, selling model One Time, and base price 150.` },
      { label: story("11. a yearly service"), prompt: `Create ${S.support} with product family Service, catalog ${S.catalog}, category Support Services, product code ${S.supportCode}, selling model Term Based - Yearly, and base price 480.`, details: ["A term-based product becomes a renewable asset — the Renewal and Cancellation examples use it."] },
      { label: demo("new laptop in the demo catalog"), prompt: `Create Laptop 15 Business with product family Hardware, catalog ${DEMO.catalog}, category ${DEMO.category}, product code LP015, selling model One Time, and base price 1100.`, details: [`${DEMO.catalog} and its ${DEMO.category} category already exist in a Salesforce demo org.`] },
      { label: demo("new desktop in the demo catalog"), prompt: `Create Desktop Pro Tower with product family Hardware, catalog ${DEMO.catalog}, category Desktops, product code DS002, selling model One Time, and base price 900.` },
    ],
    notes: [
      "Product Owner, Classification, and Unit of Measure appear in the review screen for reference but are not currently saved to the Product record.",
      "Tax treatment isn't backed by a real Salesforce field here — it's tracked for your own reference only and never sent.",
    ],
    reviewNote: "After Generate, review every field in the Field Mapping table — each one is tagged Provided, Default, or Not specified — before you click Deploy. Nothing is created in Salesforce until then.",
  },

  productMulti: {
    title: "AI Prompt Guide — Multiple Products",
    whatItCreates: "Creates several independent Products from one prompt — each one gets its own Family, Catalog, Category, Selling Model, and Price.",
    requiredFields: [
      { label: "Product Name (per product)", hint: "Every product you describe needs its own name." },
      { label: "Product Family (per product)", hint: "Every product needs its own family — it is never copied from a sibling product." },
    ],
    optionalFields: [
      { label: "Product Code", hint: "Auto-generated from the Product Name if omitted." },
      { label: "Catalog / Category", hint: "Created automatically if they don't already exist; shown as a warning (not blocked) if new." },
      { label: "Selling Model", hint: "Unlike single-product creation, a Selling Model that doesn't match a real one in your org excludes that product from creation, with a clear reason shown." },
      { label: "Base Price & Currency", hint: "Optional per product." },
      { label: "Active Status / Description", hint: "Optional per product." },
    ],
    capabilities: [
      "Describe 2, 3, 5, 10, or more products in a single prompt — separate each one clearly (a numbered list works well).",
    ],
    interpretationNotes: [
      "Each product is mapped completely independently — a field you state for one product is never copied onto another, even a similar one, unless you say \"all of these...\".",
    ],
    example: {
      label: story("9–11. all three story products at once"),
      prompt: `Create three products:\n\n1. ${S.laptop}, family Hardware, catalog ${S.catalog}, category ${S.categoryWorkstations}, product code ${S.laptopCode}, selling model One Time, price 1200.\n2. ${S.dock}, family Hardware, catalog ${S.catalog}, category ${S.categoryPeripherals}, product code ${S.dockCode}, selling model One Time, price 150.\n3. ${S.support}, family Service, catalog ${S.catalog}, category Support Services, product code ${S.supportCode}, selling model Term Based - Yearly, price 480.`,
      details: ["Use this INSTEAD of the three single-product examples, not as well (duplicate Product Codes are excluded)."],
    },
    moreExamples: [
      { label: demo("two products for the demo catalog"), prompt: `Create two products:\n\n1. Desktop Pro Tower, family Hardware, catalog ${DEMO.catalog}, category Desktops, product code DS002, selling model One Time, price 900.\n2. Wireless Keyboard Plus, family Hardware, catalog ${DEMO.catalog}, category Accessories, product code KB002, selling model One Time, price 60.` },
      { label: story("accessories for the story"), prompt: `Create two products:\n\n1. Northwind USB-C Cable, family Hardware, catalog ${S.catalog}, category ${S.categoryPeripherals}, product code NW-CBL-01, selling model One Time, price 25.\n2. Northwind Laptop Sleeve, family Hardware, catalog ${S.catalog}, category ${S.categoryPeripherals}, product code NW-SLV-01, selling model One Time, price 40.` },
      { label: demo("monthly subscriptions"), prompt: `Create two products:\n\n1. Device Management Monthly, family Software, catalog ${DEMO.catalog}, category Accessories, product code DM-001, selling model Evergreen - Monthly, price 12.\n2. Endpoint Backup Monthly, family Software, catalog ${DEMO.catalog}, category Accessories, product code EB-001, selling model Evergreen - Monthly, price 8.` },
    ],
    multipleNote: "This workflow is built entirely around describing multiple products at once — every product in your prompt is mapped and shown as its own card in the review step.",
    notes: [
      "Before anything is created, every draft is re-validated against your Salesforce org (the same check the bulk CSV importer uses) — a product with an unresolved Selling Model or a duplicate Product Code is excluded with a clear reason, not created wrong.",
    ],
    reviewNote: "After Generate, each product appears as its own review card with a Field Mapping table. Nothing is created until you click Deploy.",
  },

  attribute: {
    title: "AI Prompt Guide — Attribute",
    whatItCreates: "Creates one or more Attribute Definitions — and their Picklist values, where applicable — for a single Product.",
    requiredFields: [
      { label: "Product Name", hint: "The existing (or new) Product these attributes belong to." },
      { label: "At least one attribute", hint: "Each attribute needs at least a name — describe as many as you like for this one product." },
    ],
    optionalFields: [
      { label: "Data Type", hint: "Inferred from how you describe it — e.g. listing multiple options implies Picklist. Defaults to Text if it can't be inferred." },
      { label: "Values", hint: "Only required if the attribute ends up as a Picklist (2 or more options). Optional for every other data type." },
      { label: "Description", hint: "Auto-filled with a generic description if not mentioned." },
      { label: "Active Status", hint: "Defaults to Active unless you say otherwise." },
      { label: "Required-for-selection", hint: "Whether a customer must choose a value — defaults to required for Picklist attributes, not required for everything else." },
      { label: "Product details (Code, Family, Type, Selling Model, Catalog, Category)", hint: "Only relevant if the Product doesn't exist yet; all optional and defaulted/inferred if omitted." },
    ],
    capabilities: [
      "Multiple attributes for the same product in one prompt (e.g. RAM, Storage, and Color together).",
      "The intended data type and behavior, described naturally — \"as a picklist\", \"a yes/no option\", \"a number\", etc.",
    ],
    interpretationNotes: [
      "Picklist is only chosen when you list 2 or more distinct options — a single value or a number becomes Text/Number instead.",
      "Reserved-sounding attribute names (price, SKU, warehouse, etc.) are automatically skipped and shown separately, since those belong to other Salesforce fields, not custom attributes.",
    ],
    example: { label: story("12. configure the main product"), prompt: `For ${S.laptop}, create a Memory attribute as a picklist with values RAM 16GB and RAM 32GB, and a Storage attribute as a picklist with values SSD Hard Drive 512GB and SSD Hard Drive 1TB.`, details: [`${S.laptop} is the product from the Product examples.`, "Memory and Storage already exist in a demo org with exactly these values, so they are reused, not duplicated.", "The attribute-based pricing and the quote line examples choose these values."] },
    multipleExample: { label: story("more options on the same product"), prompt: `For ${S.laptop}, create a Keyboard Layout attribute as a picklist with values US English and French Canadian, and a Backlit Keyboard attribute as yes/no.` },
    moreExamples: [
      { label: story("an accessory option"), prompt: `For ${S.dock}, create a Power Adapter attribute as a picklist with values 90W and 130W.` },
      { label: demo("existing Desktop"), prompt: "For Desktop, create a Memory attribute as a picklist with values RAM 16GB, RAM 32GB and RAM 64GB, and a Processor attribute as a picklist with values i5-CPU 4.4GHz and i7-CPU 4.7GHz.", details: ["Desktop exists in a demo org without attributes; Memory and Processor are the demo org's own attributes and values."] },
      { label: demo("existing Mouse"), prompt: "For Mouse, create a Color attribute as a picklist with values Black and White.", details: ["Mouse already has a Wireless (checkbox) attribute in a demo org — Color is added next to it."] },
    ],
    multipleNote: "One Generate action always applies to a single Product — describe every attribute that product needs in the same prompt. To add attributes to a different product, run Generate again.",
    reviewNote: "After Generate, review every attribute — and the Product it will attach to — in the Attributes and Product Preview tabs before running the deployment.",
  },

  bundle: {
    title: "AI Prompt Guide — Bundle",
    whatItCreates: "Creates one bundle Product and links its component products — and, optionally, nested child bundles — as bundle relationships.",
    requiredFields: [
      { label: "Bundle Name", hint: "The only field this app strictly requires — Deploy fails without it." },
    ],
    optionalFields: [
      { label: "Component products", hint: "Not enforced by the app, but a bundle with zero components will still deploy, empty — list at least one so it's actually useful." },
      { label: "Bundle Code", hint: "Used for duplicate-checking, but the deployed record's Product Code is always auto-generated from the Bundle Name." },
      { label: "Description", hint: "Defaults to the Bundle Name if not mentioned." },
      { label: "Category / Family", hint: "Defaults to \"Products\" if not mentioned." },
      { label: "Catalog", hint: "Defaults to \"Enterprise Catalog\", auto-created if it doesn't exist." },
      { label: "Selling Model", hint: "Matched to a real Selling Model in your org; falls back to a \"One Time\"-style model if not mentioned." },
      { label: "Component pricing", hint: "Defaults to $0 for any component whose price isn't mentioned." },
      { label: "Component \"required\"", hint: "Defaults to required unless you say a component is optional." },
      { label: "Nested / child bundles", hint: "Describe a bundle-within-a-bundle and it's created as a nested child, not a separate top-level bundle." },
      { label: "Dependency rules", hint: "e.g. \"Firewall depends on Threat Intelligence Hub\" — captured as a dependency between components." },
    ],
    capabilities: [
      "A bundle name plus a list of component products, with optional per-component price and selling model.",
      "Nested child bundles described inside the parent bundle.",
      "Dependency relationships between products.",
    ],
    interpretationNotes: [
      "Component quantity isn't tracked by this app yet — each listed product becomes one bundle component regardless of how many units you mention.",
      "Bundle components are always created Active — there's currently no way to mark one inactive from a prompt.",
    ],
    example: { label: story("13. the bundle the customer buys"), prompt: `Create a ${S.bundle} bundle containing ${S.laptop}, ${S.dock}, Mouse and Keyboard, catalog ${S.catalog}, selling model One Time.`, details: [`Mixes the story products (Product examples) with Mouse and Keyboard, which already exist in a demo org.`, "The bundle pricing and quote examples use this bundle."] },
    moreExamples: [
      { label: story("same bundle with a nested pack"), prompt: `Create a ${S.bundle} bundle containing ${S.laptop} and ${S.dock}, with a child bundle Northwind Peripherals Pack containing Mouse and Keyboard.`, details: ["Use this INSTEAD of the flat bundle above, not as well."] },
      { label: demo("desktop bundle from demo products"), prompt: `Create a Desktop Office Bundle containing Desktop, Monitor, Keyboard and Mouse, catalog ${DEMO.catalog}, selling model One Time.`, details: ["Every component already exists in a Salesforce demo org."] },
      { label: demo("optional component"), prompt: `Create a Laptop Travel Bundle containing Laptop, Antivirus and Mouse, with Mouse optional, catalog ${DEMO.catalog}.` },
    ],
    multipleNote: "One \"Parse Bundle\" action creates one root bundle. You can describe nested child bundles inside it (a bundle that itself contains bundles), but to create two unrelated top-level bundles, run this flow twice — once per bundle.",
    reviewNote: "After Parse Bundle, review the full hierarchy — root bundle, child bundles, components, and prices — in the Bundle Hierarchy Workspace before clicking Deploy.",
  },

  quote: {
    title: "AI Prompt Guide — Quote",
    whatItCreates: "Fills in the Quote header (Name, Account, Price Book, Opportunity, dates, status) from your description. Quote Line Items are added afterward using the product catalog search — not from this prompt.",
    requiredFields: [
      { label: "Quote Name", hint: "The only field the Create Quote step itself enforces." },
    ],
    optionalFields: [
      { label: "Account", hint: "Optional at creation, but the catalog search on the next step works best with one set." },
      { label: "Price Book", hint: "Optional at creation, but required before you can add Line Items — the app will prompt for it if you skip it here." },
      { label: "Opportunity", hint: "Optional — linked only if it resolves to a real Salesforce record." },
      { label: "Start Date / Expiration Date", hint: "Left blank if not mentioned." },
      { label: "Status", hint: "Left to Salesforce's own default if not mentioned." },
      { label: "Description", hint: "Optional free text." },
    ],
    capabilities: [
      "Quote name, account/customer, price book, opportunity, start/expiration dates, status, and description.",
    ],
    interpretationNotes: [
      "Account/Price Book/Opportunity names are looked up against real Salesforce records — an exact single match is selected automatically, multiple matches are left for you to pick, and no match is left blank rather than guessed.",
      "This prompt does not add products, quantities, or pricing — after the quote header is created, add Line Items using the catalog search on the next screen.",
    ],
    example: { label: story("14. quote the deal"), prompt: `Create a quote ${S.quote} for ${S.account}, opportunity ${S.opportunity}, using the ${DEMO.priceBook}, starting today, expiring in 30 days, status Draft.`, details: [`Account and opportunity come from the Core CRM examples.`, `Then, in Line Items → describe products: "Add 25 ${S.laptop} with RAM 32GB and SSD Hard Drive 1TB, 25 ${S.dock} and 25 Mouse at 5% discount".`] },
    moreExamples: [
      { label: story("quote the bundle"), prompt: `Create a quote Northwind Starter Kit Quote for ${S.account} using the ${DEMO.priceBook}, status Draft.`, details: [`Line Items: "Add 10 ${S.bundle}" — its components are added with it.`] },
      { label: story("quote the yearly service"), prompt: `Create a quote Northwind Support Quote for ${S.account}, opportunity Northwind Premium Support 2027, using the ${DEMO.priceBook}, starting 2027-01-01.`, details: [`Line Items: "Add 25 ${S.support}".`] },
      { label: demo("existing account and products"), prompt: `Create a quote Edge Communications Laptop Quote for ${DEMO.account} using the ${DEMO.priceBook}, status Draft.`, details: ["Line Items: \"Add 5 Laptop with RAM 16GB and SSD Hard Drive 512GB, and 5 Mouse\" — Laptop's real demo-org attribute values."] },
      { label: demo("existing bundle"), prompt: `Create a quote Burlington Desktop Quote for ${DEMO.account2} using the ${DEMO.priceBook}, expiring end of month.`, details: [`Line Items: "Add 10 Desktop, 10 Keyboard and 2 ${DEMO.bundle}".`] },
    ],
    multipleNote: "Each Generate action fills in one quote's header. There's no AI support yet for describing multiple quotes in a single prompt — run Generate again for each additional quote.",
    notes: [
      "Products, quantities, and prices you mention here are not extracted by this header prompt — describe them in the Line Items step that follows (\"Add 25 Northwind Pro Laptop 14 with RAM 32GB at 5% discount\"): names must match the price book's products, attribute values the product's real values.",
    ],
    reviewNote: "After Generate, check the Quote Details fields below — anything the AI couldn't confidently match is left blank for you to fill in. Nothing is created in Salesforce until you continue.",
  },

  order: {
    title: "AI Prompt Guide — Order",
    whatItCreates: "Fills in the Order header (Account, Price Book, dates, type, status) from your description. Order Products are added afterward using the product catalog search — not from this prompt.",
    requiredFields: [
      { label: "Account", hint: "The customer this order is for — required before the order can be created." },
      { label: "Price Book", hint: "Required — used to search the product catalog for order items afterward." },
    ],
    optionalFields: [
      { label: "Effective/Order Date", hint: "Left blank if not mentioned." },
      { label: "Status", hint: "Left to Salesforce's own default picklist value if not mentioned." },
      { label: "Order Type", hint: "Left blank if not mentioned. If your org's Type picklist implies a Contract is required, you'll see a hint on the Contract field." },
      { label: "Contract", hint: "Optional — only checked against your Order Type as a soft hint, never a hard requirement." },
      { label: "PO Number & PO Date", hint: "Optional purchase-order reference fields." },
      { label: "Source Quote", hint: "Optional — links this order back to the quote it originated from." },
      { label: "Bill To Contact", hint: "A contact of the account, by name — \"bill to Olivia Chen\". Needed before billing schedules can be created." },
      { label: "Billing / Shipping address", hint: "Typed in full — \"billing address 100 King Street West, Toronto, Ontario, M5X 1A9, Canada, ship to the billing address\". Country and state are saved as ISO codes (CA / ON), which is what tax rates match." },
      { label: "Description", hint: "Optional free text." },
    ],
    capabilities: [
      "Account/customer name, price book, order date, type, status, PO details, and a source Contract or Quote — all matched against real Salesforce records.",
    ],
    interpretationNotes: [
      "Account and Price Book names are looked up against real Salesforce records — an exact single match is selected automatically, multiple matches are left for you to pick, and no match is left blank rather than guessed.",
      "This prompt does not add products or quantities — after the order header is created, add Order Products using the catalog search on the next screen.",
    ],
    example: { label: story("15. the order"), prompt: `Create an order for ${S.account} using the ${DEMO.priceBook}, effective today, bill to ${S.contact}, billing address ${STORY_ADDRESS}, ship to the billing address.`, details: [`Then Order Items → "Add 25 ${S.laptop} and 25 ${S.dock}".`, "The Ontario, Canada address is what the Canada HST tax rate matches on the invoice."] },
    moreExamples: [
      { label: story("order with a purchase order"), prompt: `Create an order for ${S.account} using the ${DEMO.priceBook}, effective 2027-01-15, PO number NW-PO-1042, PO date 2027-01-10, bill to ${S.contact2}, billing address ${STORY_ADDRESS}, ship to the billing address.`, details: [`Order Items: "Add 25 ${S.support}" — a term-based line the Renewal example renews later.`] },
      { label: demo("existing account and contact"), prompt: `Create an order for ${DEMO.account} using the ${DEMO.priceBook}, effective today, bill to ${DEMO.contact}, billing address 312 Constitution Place, Austin, TX, 78767, United States, ship to the billing address.`, details: ["Order Items: \"Add 5 Laptop and 5 Mouse\"."] },
      { label: demo("second existing account"), prompt: `Create an order for ${DEMO.account2} using the ${DEMO.priceBook}, effective today, bill to ${DEMO.contact2}, billing address 525 S. Lexington Ave, Burlington, NC, 27215, United States, ship to the billing address.`, details: [`Order Items: "Add 2 ${DEMO.bundle}".`] },
    ],
    multipleNote: "Each Generate action fills in one order's header. There's no AI support yet for describing multiple orders in a single prompt — run Generate again for each additional order.",
    notes: [
      "Products/quantities you mention here are not extracted by this header prompt — describe them in the Order Items step that follows (\"Add 25 Northwind Pro Laptop 14 and 25 Northwind Docking Station\").",
      "Billing (bill-to contact, addresses, activation, schedules, invoice) continues in the order's Revenue Cloud Billing page — see its Order Billing Plan guide.",
    ],
    reviewNote: "After Generate, check the Order Details fields below — anything the AI couldn't confidently match is left blank for you to fill in. Nothing is created in Salesforce until you continue.",
  },

  contract: {
    title: "AI Prompt Guide — Contract",
    whatItCreates: "Fills in the Contract details (Account, Price Book, dates, term, type, status, signatories) from your description. Standard Salesforce Contracts have no free-text Name field — Salesforce assigns the Contract Number automatically.",
    requiredFields: [
      { label: "Account", hint: "The only field this app enforces — Create Contract stays disabled until a real Account is selected." },
    ],
    optionalFields: [
      { label: "Price Book", hint: "Optional." },
      { label: "Status", hint: "Optional — left to Salesforce's default if not mentioned." },
      { label: "Contract Type", hint: "Optional — only applies if your org has added this custom field." },
      { label: "Start Date", hint: "Optional." },
      { label: "Contract Term (months)", hint: "Optional — Salesforce calculates the End Date from this; End Date itself can't be set directly." },
      { label: "Company/Customer Signed By, Title, Date", hint: "Optional — not required at creation." },
      { label: "Description", hint: "Optional free text." },
    ],
    capabilities: [
      "Account/customer, price book, start date, contract term in months, status, contract type, signatory names, and description.",
    ],
    interpretationNotes: [
      "An end date you mention is informational only — Contracts don't have a writable End Date field; state the term in months instead and Salesforce computes it.",
      "Signatory names are search hints for existing Contacts, never invented.",
    ],
    example: { label: story("16. the customer contract"), prompt: `Create a 12-month contract for ${S.account} starting 2027-01-01 using the ${DEMO.priceBook}, status Draft, customer signed by ${S.contact}, description Office refresh: ${S.laptop}, ${S.dock} and ${S.support}.`, details: [`${S.contact} is searched among ${S.account}'s contacts.`] },
    moreExamples: [
      { label: story("multi-year support contract"), prompt: `Create a 24-month contract for ${S.account} starting next month, customer signed by ${S.contact}, title CFO, signed on 2026-12-15, description ${S.support} for 25 users.` },
      { label: story("contract for the IT contact"), prompt: `Create a 12-month contract for ${S.account} starting today, customer signed by ${S.contact2}, status Draft.` },
      { label: demo("existing account"), prompt: `Create a 12-month contract for ${DEMO.account} starting September 1, 2027, customer signed by ${DEMO.contact}.` },
      { label: demo("second existing account"), prompt: `Create a 36-month contract for ${DEMO.account2} starting 2027-01-01 using the ${DEMO.priceBook}, status Draft, customer signed by ${DEMO.contact2}.` },
    ],
    multipleNote: "Each Generate action fills in one contract. There's no AI support yet for describing multiple contracts in a single prompt.",
    notes: [
      "This app doesn't attach Products/Services to Contracts as structured line items — mentioning one (like \"for the Laptop Pro support service\") only becomes part of the free-text Description.",
    ],
    reviewNote: "After Generate, review the populated Contract Details fields, then check Generated JSON / Execution Log / Salesforce Response before confirming Create Contract.",
  },
  billing: {
    title: "AI Prompt Guide — Revenue Cloud Billing",
    whatItCreates: "Builds a reviewable billing configuration for the object you are creating (e.g. a Billing Treatment with its Treatment Items, a Usage Resource, a tiered Rate Card), using only the objects, fields and picklist values that exist in the connected org. Nothing is created until you confirm the preview.",
    requiredFields: [
      { label: "What to create", hint: "Name the billing concept (policy, treatment, usage resource, rate…) — on the Billing dashboard the AI routes the prompt to the right object." },
      { label: "The org's required fields", hint: "Marked with * in Manual mode. Anything the prompt doesn't cover is flagged by validation before you can create." },
    ],
    optionalFields: [
      { label: "Related records by name", hint: "Billing policies, products, units of measure, usage resources… are looked up in Salesforce by name — never by Id." },
      { label: "Child records", hint: "e.g. treatment items (advance/arrears, percentage/flat/remainder), rate card entries, volume tiers." },
      { label: "Products to link", hint: "e.g. \"assign it to Laptop Basic Bundle\" — offered as an opt-in link in the preview." },
    ],
    capabilities: [
      "Billing policies & treatments: advance vs. arrears, percentage / flat amount / remainder splits, processing order, milestone billing.",
      "Usage billing: usage resources with a unit of measure and aggregation policy (sum / peak, daily / monthly), rating frequency, rate cards and volume tiers.",
      "Linking the new configuration to existing products and billing policies by name.",
    ],
    interpretationNotes: [
      "Names you mention are resolved against Salesforce: exactly one match is selected; several matches or none are shown for you to pick.",
      "Billing frequency (monthly / annual) comes from the product selling model and order product, not from the Billing Treatment — the AI records it as an assumption instead of inventing a field.",
      "Values the AI chose for you (e.g. Status = Draft) are listed under Assumptions.",
    ],
    example: { label: story("17. how the story products are billed"), prompt: `Create a billing policy ${S.billingPolicy} with a new treatment ${S.billingTreatment} that bills 100% in advance.`, details: [`Next: Assign Billing Policy → "Assign the ${S.billingPolicy} to the ${S.laptop} product".`] },
    multipleExample: { label: story("treatment with two items"), prompt: `Create a billing treatment Northwind Milestone Treatment for the ${S.billingPolicy} that bills 50% in advance and the remainder in arrears.` },
    moreExamples: [
      { label: story("link products while creating"), prompt: `Create a billing policy Northwind Services Billing Policy with a new treatment Northwind Services Treatment that bills 100% in arrears, and assign it to ${S.support}.` },
      { label: demo("existing policy"), prompt: "Create a billing treatment Desktop Advance Treatment for the Billing Policy - Advance that bills 100% in advance.", details: ["Billing Policy - Advance is the policy a Revenue Cloud demo org ships with."] },
      { label: demo("existing products"), prompt: "Create a billing policy Hardware Arrears Billing Policy with a new treatment Hardware Arrears Treatment that bills 100% in arrears, and assign it to Desktop and Monitor." },
    ],
    multipleNote: "One prompt creates one parent record plus its child records (e.g. treatment items) in a single all-or-nothing request.",
    notes: [
      "Billing Schedules, Billing Schedule Groups and Invoices are generated by Salesforce from activated Orders — they can't be created from a prompt.",
    ],
    reviewNote: "Review the AI Analysis preview (resolved relationships, validation checks, warnings), use Edit Configuration to adjust anything, then Create in Salesforce.",
  },
  usage: {
    title: "AI Prompt Guide — Usage Management",
    whatItCreates: "Builds a reviewable Salesforce Usage Management configuration for the object you are creating — a usage product with its selling models, product usage resources and grants, a usage resource, a grant, a policy or a rate card with its entries — using only the objects, fields and picklist values that exist in the connected org. Nothing is created until you validate the preview and click Create in Salesforce.",
    requiredFields: [
      { label: "What to create", hint: "Each page creates its own object (usage product, usage resource, grant, policy, rate card…); child records are added in the same request." },
      { label: "The org's required fields", hint: "Marked with * in the form (e.g. Code + Category on a usage resource, Unit of Measure Class + Effective Start on a grant)." },
    ],
    optionalFields: [
      { label: "Existing records by name", hint: "Usage resources, units, unit classes, policies, selling models and price books are looked up in Salesforce by name — never by Id." },
      { label: "Quantities, periods and drawdown", hint: "e.g. \"10,000 API calls per month\", \"expiring-first drawdown\", \"monthly validity\"." },
      { label: "Rates and tiers", hint: "e.g. \"₹0.10 per API call\", \"first 100 GB at ₹5, above at ₹3\"." },
    ],
    capabilities: [
      "Anchor usage products (the only usage model type supported) — with selling models, usage resources and grants in one request.",
      "Usage resources, units of measure and unit classes.",
      "Product usage grants: quantity, unit, drawdown order, validity period, refresh and rollover policies.",
      "Policies: aggregation, overage, rating frequency, grant refresh / rollover, product- and resource-level policy assignments, grant binding.",
      "Rate cards, rate card entries, tier and attribute adjustments, price book rate cards.",
      "Usage ingestion: Usage Management Transaction Journals (one per usage event).",
    ],
    interpretationNotes: [
      "Names are resolved against Salesforce: exactly one match is selected; several matches or none are shown for you to pick — the AI never supplies Ids.",
      "Records that don't exist yet (e.g. a usage resource the product should use) stay unresolved — create them first or pick another record.",
      "New usage configuration starts as Draft (listed under Assumptions); Configure Usage Product validates and activates it through Salesforce's own APIs.",
    ],
    example: { label: "Usage resource", prompt: "Create an API Calls usage resource measured in calls, categorized as Usage, with code API_CALLS." },
    multipleExample: { label: "Anchor product", prompt: "Create an AI API Access Anchor product with 10,000 included API calls per month and chargeable overage.", details: ["Creates the product (Usage Model Type Anchor), a Product Usage Resource for API Calls, a 10,000-call monthly grant and a policy pointing at your overage policy — in one all-or-nothing request."] },
    multipleNote: "One prompt creates one parent record plus its child records (e.g. product → usage resource association → grant) in a single all-or-nothing request.",
    moreExamples: [
      { label: "Product usage grant", prompt: "Create a grant for 10,000 API calls with expiring-first drawdown and a monthly validity period." },
      { label: "Rate card", prompt: "Create an API Calls rate card charging ₹0.10 per API call above the included grant." },
    ],
    notes: [
      "Usage summaries, ratable summaries, liable summaries and entitlement buckets are generated by Salesforce consumption processing — they are read-only.",
    ],
    reviewNote: "Review the AI Analysis preview (resolved records, validation checks, assumptions), edit any value in the form, press Validate, then Create in Salesforce.",
  },
};
