/**
 * One storyline shared by the prompt-guide examples (Core CRM → Revenue Cloud → Billing → Tax → Asset Lifecycle), so a user
 * who runs the examples in order gets records that the NEXT example finds by name:
 *
 *   Account Northwind Traders → Contacts Olivia Chen / Marcus Reed → Opportunity Northwind Office Refresh 2027 → Case
 *   → Catalog Northwind Workplace Catalog (Workstations, Peripherals) → Products Northwind Pro Laptop 14 / Docking Station /
 *     Premium Support → their Attributes → Bundle Northwind Office Starter Kit → Pricing rules → Quote → Order → Contract
 *   → Billing policy/treatment → Canada HST tax → Invoice, payment, credit/debit memo → Amend / Renew / Cancel.
 *
 * Each guide also shows ~2 examples on records that already exist in a Salesforce Revenue Cloud demo / developer org (DEMO):
 * accounts Edge Communications / Burlington Textiles, and the products Laptop, Desktop, Mouse, Keyboard, Monitor, Laptop Basic
 * Bundle. Attribute values below are the demo org's real picklist values (checked 2026-12-09), so they match.
 *
 * Ramp, Usage Management and DRO guides keep their own examples on purpose.
 */
export const STORY = {
  account: "Northwind Traders",
  street: "100 King Street West",
  city: "Toronto",
  state: "Ontario",
  postalCode: "M5X 1A9",
  country: "Canada",
  contact: "Olivia Chen",
  contactEmail: "olivia.chen@northwindtraders.com",
  contact2: "Marcus Reed",
  contact2Email: "marcus.reed@northwindtraders.com",
  opportunity: "Northwind Office Refresh 2027",
  lead: "Priya Nair",
  leadCompany: "Contoso Retail",
  catalog: "Northwind Workplace Catalog",
  categoryWorkstations: "Workstations",
  categoryPeripherals: "Peripherals",
  laptop: "Northwind Pro Laptop 14",
  laptopCode: "NW-LAP-14",
  dock: "Northwind Docking Station",
  dockCode: "NW-DOCK-01",
  support: "Northwind Premium Support",
  supportCode: "NW-SUP-01",
  bundle: "Northwind Office Starter Kit",
  quote: "Northwind Office Refresh Quote",
  billingPolicy: "Northwind Monthly Billing Policy",
  billingTreatment: "Northwind Advance Billing Treatment",
  taxEngine: "Canada Standard Tax Engine",
  taxPolicy: "Canada HST Policy",
  taxTreatment: "Canada HST 13 Taxable",
  taxCode: "CA-HST-13",
} as const;

/** Records that exist in a standard Salesforce Revenue Cloud demo / developer org. */
export const DEMO = {
  account: "Edge Communications",
  contact: "Rose Gonzalez",
  account2: "Burlington Textiles Corp of America",
  contact2: "Jack Rogers",
  priceBook: "Standard Price Book",
  catalog: "Hardware Catalog",
  category: "Laptops",
  bundle: "Laptop Basic Bundle",
} as const;

export const STORY_ADDRESS = `${STORY.street}, ${STORY.city}, ${STORY.state}, ${STORY.postalCode}, ${STORY.country}`;

/** Shown as the first line of a guide's examples: how the "Northwind" examples connect. */
export const STORY_LABEL = "Northwind story";
export const DEMO_LABEL = "Demo org data";
