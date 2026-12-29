/**
 * The app's pricing procedure builders — ONE list, shown both as cards on the Pricing Rules dashboard and in the
 * "Create Pricing Rule" chooser, so the two never drift apart. Each builder has its own route and workspace.
 */
export interface ProcedureBuilder {
  id: string;
  title: string;
  desc: string;
  /** Icon name understood by the dashboard shell and the pricing-rules Ic helper. */
  icon: string;
  badge?: string;
  route: string;
}

export const PROCEDURE_BUILDERS: ProcedureBuilder[] = [
  {
    id: "create-attribute-shared",
    title: "Attribute Based Pricing Procedure",
    desc: "Prompt-driven attribute pricing where every product reuses ONE Salesforce pricing procedure (no product Id in it). Each product only gets its own attribute adjustment records; the reusable procedure is created once and reused.",
    icon: "layers",
    badge: "AI",
    route: "/pricing-rules/attribute-shared",
  },
  {
    id: "create-tier-shared",
    title: "Tier Based Pricing Procedure",
    desc: "Prompt-driven tier (slab) pricing where every product reuses ONE Salesforce pricing procedure. Describe one product's quantity tiers (% off, amount off or override price), check and save them, review, and create. Each unit is priced by the tier it falls in.",
    icon: "layers",
    badge: "AI",
    route: "/pricing-rules/tier-shared",
  },
  {
    id: "create-volume-shared",
    title: "Volume Based Pricing Procedure",
    desc: "Prompt-driven volume (range) pricing where every product reuses ONE Salesforce pricing procedure. Describe one product's quantity bands (% off, amount off or override price), check and save them, review, and create. Every unit gets the rate of the band the total quantity falls in.",
    icon: "package",
    badge: "AI",
    route: "/pricing-rules/volume-shared",
  },
  {
    id: "create-bundle-shared",
    title: "Bundle Based Pricing Procedure",
    desc: "Prompt-driven bundle pricing where every bundle reuses ONE Salesforce pricing procedure. Describe one bundle's component prices (% off, amount off or override price inside the bundle), check and save them, review, and create.",
    icon: "cube",
    badge: "AI",
    route: "/pricing-rules/bundle-shared",
  },
  {
    id: "create-formula-pricing",
    title: "Formula Based Pricing Procedure",
    desc: "One Salesforce pricing procedure whose line price comes from formulas (e.g. List Price × 1.18, cost plus 25%, 10% off from 5 units), for every product or chosen products. Write in plain words, try on sample values, create & activate.",
    icon: "code",
    route: "/pricing-rules/formula-pricing",
  },
  {
    id: "create-unified-procedure",
    title: "Unified Pricing Procedure Generator",
    desc: "Generate a complete Salesforce Pricing Procedure from complex business requirements using AI. Combine tier-based, volume-based, attribute-based, bundle-based, formula-based pricing, discounts, filters, and conditional operations into one unified procedure.",
    icon: "wand",
    badge: "AI",
    route: "/pricing-rules/unified",
  },
];
