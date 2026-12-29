import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { SELECTOR } from "@/lib/pricing-rules/formula-pricing/selector";
import { enabledRules } from "@/lib/pricing-rules/formula-pricing/design";
import { formulaStore } from "@/lib/pricing-rules/formula-pricing/server/store";

/**
 * What priced each quote line: the price Salesforce saved next to the list price, and the pricing rules set up for the
 * line's product (formula, tier, volume, attribute, bundle). Lets the seller see on the quote whether a rule changed the
 * price, without opening Salesforce. Read-only; every source that can't be read in this org is simply skipped.
 */

export type PricingRuleKind = "formula" | "tier" | "volume" | "attribute" | "bundle";
export interface LinePricingInsight {
  lineId: string;
  listPrice: number | null;
  discount: number | null;
  netUnitPrice: number | null;
  /** "rule" = Salesforce's price differs from list price after the manual discount; "list" = list price (± discount). */
  outcome: "rule" | "discount" | "list" | "unknown";
  rules: { kind: PricingRuleKind; label: string }[];
  note: string | null;
}
export interface QuotePricingInsight {
  /** The procedure this quote is routed to (null = the org's default pricing). */
  procedure: string | null;
  lines: Record<string, LinePricingInsight>;
}

type Row = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : null);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const k15 = (id: unknown) => String(id ?? "").slice(0, 15);
const quiet = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => { try { return await fn(); } catch { return fallback; } };
const inList = (ids: string[]) => ids.map(i => `'${soqlEscape(i)}'`).join(",");

export async function quotePricingInsight(client: SalesforceClient, quoteId: string, orgId: string | null): Promise<QuotePricingInsight> {
  const lines = (await client.query<Row>(`SELECT Id, Product2Id, Quantity, ListPrice, Discount, NetUnitPrice, UnitPrice FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`)).records;
  const out: QuotePricingInsight = { procedure: null, lines: {} };
  if (!lines.length) return out;
  const productIds = [...new Set(lines.map(l => String(l.Product2Id)))];

  const quoteFields = await quiet(async () => (await client.describeObject("Quote")).fields.map(f => f.name), [] as string[]);
  if (quoteFields.includes(SELECTOR.fieldApiName)) {
    out.procedure = await quiet(async () => str((await client.query<Row>(`SELECT ${SELECTOR.fieldApiName} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`)).records[0]?.[SELECTOR.fieldApiName]), null);
  }

  const { byProduct: rulesByProduct, everyProduct } = await productPricingRules(client, orgId, productIds);

  for (const l of lines) {
    const list = num(l.ListPrice), disc = num(l.Discount) ?? 0, net = num(l.NetUnitPrice) ?? num(l.UnitPrice);
    const rules = [...(rulesByProduct.get(k15(l.Product2Id)) ?? []), ...everyProduct];
    let outcome: LinePricingInsight["outcome"] = "unknown";
    if (list != null && net != null) {
      const afterDiscount = list * (1 - disc / 100);
      outcome = Math.abs(net - afterDiscount) > 0.005 ? "rule" : disc ? "discount" : "list";
    }
    const hasFormula = rules.some(r => r.kind === "formula");
    let note: string | null = null;
    if (hasFormula && !out.procedure) note = "This product has a formula, but the quote uses the default pricing (no Pricing Procedure set), so the formula didn't run.";
    else if (rules.length && outcome !== "rule") note = "A pricing rule exists for this product but didn't change the price for this quantity.";
    out.lines[String(l.Id)] = { lineId: String(l.Id), listPrice: list, discount: disc, netUnitPrice: net, outcome, rules, note };
  }
  return out;
}

export type PricingRuleTag = { kind: PricingRuleKind; label: string };

/**
 * The pricing rules set up for these products: tier/volume tiers, attribute and bundle adjustments, and the formulas of
 * the latest active formula procedure (rules for every product are returned separately). Keys are 15-character Ids.
 */
export async function productPricingRules(client: SalesforceClient, orgId: string | null, productIds: string[]): Promise<{ byProduct: Map<string, PricingRuleTag[]>; everyProduct: PricingRuleTag[] }> {
  if (!productIds.length) return { byProduct: new Map(), everyProduct: [] };
  const rulesByProduct = new Map<string, PricingRuleTag[]>();
  const add = (productId: unknown, kind: PricingRuleKind, label: string) => {
    const key = k15(productId); const list = rulesByProduct.get(key) ?? [];
    if (!list.some(r => r.kind === kind && r.label === label)) list.push({ kind, label });
    rulesByProduct.set(key, list);
  };
  const [tiers, attrs, bundles, formulas] = await Promise.all([
    quiet(async () => (await client.query<Row>(`SELECT Product2Id, PriceAdjustmentSchedule.Name, LowerBound, UpperBound, TierType, TierValue FROM PriceAdjustmentTier WHERE Product2Id IN (${inList(productIds)}) ORDER BY LowerBound`)).records, [] as Row[]),
    quiet(async () => (await client.query<Row>(`SELECT ProductId, PriceAdjustmentSchedule.Name FROM AttributeBasedAdjustment WHERE ProductId IN (${inList(productIds)})`)).records, [] as Row[]),
    quiet(async () => (await client.query<Row>(`SELECT ProductId, RootBundleId, PriceAdjustmentSchedule.Name FROM BundleBasedAdjustment WHERE ProductId IN (${inList(productIds)}) OR RootBundleId IN (${inList(productIds)})`)).records, [] as Row[]),
    orgId ? quiet(async () => enabledRules((await formulaStore().load({ client, orgId })).combined?.[0]?.rules ?? []), []) : Promise.resolve([]),
  ]);
  for (const t of tiers) {
    const schedule = str((t.PriceAdjustmentSchedule as Row | undefined)?.Name) ?? "";
    const kind: PricingRuleKind = /tier/i.test(schedule) ? "tier" : "volume";
    const upper = num(t.UpperBound);
    const value = num(t.TierValue);
    const type = String(t.TierType ?? "");
    const amount = value == null ? "" : type === "AdjustmentPercentage" ? ` ${value}% off` : type === "OverrideAmount" ? ` price ${value}` : ` ${value} off`;
    add(t.Product2Id, kind, `${num(t.LowerBound) ?? 0}${upper == null ? "+" : `–${upper}`} units${amount}`);
  }
  for (const a of attrs) add(a.ProductId, "attribute", str((a.PriceAdjustmentSchedule as Row | undefined)?.Name) ?? "Attribute adjustment");
  for (const b of bundles) add(b.ProductId, "bundle", "Bundle adjustment");
  const everyProduct = formulas.filter(r => !r.products.length).map(r => ({ kind: "formula" as const, label: `${r.name} (all products): ${r.formula}` }));
  for (const r of formulas) for (const p of r.products) add(p.id, "formula", `${r.name}: ${r.formula}`);

  return { byProduct: rulesByProduct, everyProduct };
}
