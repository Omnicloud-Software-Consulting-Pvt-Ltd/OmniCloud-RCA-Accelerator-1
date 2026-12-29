/**
 * Reads a SAVED quote back from Salesforce and reconciles it (lib/pricing/reconcile.ts) against Salesforce running the same
 * procedure in memory. Everything org-specific — currency precision, tax capability, which procedure priced the quote — is
 * read from the connected org.
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { reconcileQuote, type ExpectedLine, type Reconciliation, type SavedLine, type TaxContext } from "../reconcile";

type Row = Record<string, unknown>;
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const s = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Decimal places of the quote's currency (CurrencyType in multi-currency orgs; the field's own scale otherwise). */
export async function currencyDecimals(client: SalesforceClient, isoCode: string | null): Promise<number> {
  if (isoCode) {
    const rows = await client.query<Row>(`SELECT DecimalPlaces FROM CurrencyType WHERE IsoCode = '${soqlEscape(isoCode)}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
    const d = n(rows[0]?.DecimalPlaces);
    if (d !== null) return d;
  }
  const f = (await client.describeObject("QuoteLineItem").catch(() => null))?.fields.find(x => x.name === "TotalPrice") as { scale?: number } | undefined;
  return typeof f?.scale === "number" ? f.scale : 2;
}

/** Can this org calculate tax at all? Read from the org: an active tax engine and an active taxable tax treatment. */
export async function taxContext(client: SalesforceClient): Promise<TaxContext> {
  const count = async (soql: string) => client.query<Row>(soql).then(r => r.records.length).catch(() => -1);
  const engines = await count("SELECT Id FROM TaxEngine WHERE Status = 'Active' LIMIT 5");
  const taxable = await count("SELECT Id FROM TaxTreatment WHERE Status = 'Active' AND IsTaxable = true LIMIT 5");
  if (engines < 0 || taxable < 0) return { canCalculate: true, reason: "the org's tax setup couldn't be read" };
  if (engines === 0 && taxable === 0) return { canCalculate: false, reason: "the org has no active tax engine and no active taxable tax treatment" };
  if (engines === 0) return { canCalculate: false, reason: "the org has no active tax engine" };
  if (taxable === 0) return { canCalculate: false, reason: "the org has no active taxable tax treatment" };
  return { canCalculate: true, reason: `${engines} active tax engine(s), ${taxable} taxable tax treatment(s)` };
}

/** Which procedure prices this quote: its Pricing Procedure field, else the quote plan's catch-all option, else the recipe default. */
export async function quotePricingProcedure(client: SalesforceClient, quoteId: string, selectorField: string | null): Promise<string | null> {
  if (selectorField) {
    const [q] = await client.query<Row>(`SELECT ${selectorField} FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`).then(r => r.records).catch(() => [] as Row[]);
    if (s(q?.[selectorField])) return s(q?.[selectorField]);
  }
  const crit = await client.query<Row>("SELECT ProcedurePlanOption.ExpressionSetApiName FROM ProcedurePlanCriterion WHERE Operator = 'IsNull' AND ProcedurePlanOption.ProcedurePlanSection.ProcedurePlanVersion.IsActive = true AND ProcedurePlanOption.ProcedurePlanSection.ProcedurePlanVersion.ProcedurePlanDefinition.PrimaryObject = 'Quote' LIMIT 1").then(r => r.records).catch(() => [] as Row[]);
  const viaPlan = s((crit[0]?.ProcedurePlanOption as Row | undefined)?.ExpressionSetApiName);
  if (viaPlan) return viaPlan;
  const [recipe] = await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1").then(r => r.records).catch(() => [] as Row[]);
  const id = s(recipe?.DefaultPricingProcedureId);
  if (!id) return null;
  const [es] = await client.query<Row>(`SELECT ApiName FROM ExpressionSet WHERE ExpressionSetDefinitionId = '${soqlEscape(id)}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  return s(es?.ApiName);
}

const ADJ_AMOUNT = /^(adjustmentAmount|appliedAdjustmentAmount|amount|totalAmount|adjustmentValue|value)$/i;

export interface QuoteReconciliation extends Reconciliation { procedure: string | null; currency: string | null; expectedError: string | null }

export async function reconcileSavedQuote(client: SalesforceClient, quoteId: string, procedure: string | null): Promise<QuoteReconciliation> {
  const [q] = (await client.query<Row>(`SELECT CurrencyIsoCode, Subtotal, TotalPrice, GrandTotal, Tax FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`).catch(() => client.query<Row>(`SELECT Subtotal, TotalPrice, GrandTotal, Tax FROM Quote WHERE Id = '${soqlEscape(quoteId)}'`))).records;
  const currency = s(q?.CurrencyIsoCode);
  const savedRows = (await client.query<Row>(`SELECT Id, Product2.Name, Quantity, ListPrice, NetUnitPrice, NetTotalPrice, TotalPrice, Subtotal, TotalAdjustmentAmount, Discount FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`)).records;
  // Bundle components whose price the bundle includes (read from the org; absent in orgs without these objects → unknown).
  const included = new Map((await client.query<Row>(`SELECT AssociatedQuoteLineId, ProductRelatedComponent.DoesBundlePriceIncludeChild FROM QuoteLineRelationship WHERE MainQuoteLine.QuoteId = '${soqlEscape(quoteId)}'`).then(r => r.records).catch(() => [] as Row[]))
    .map(r => [String(r.AssociatedQuoteLineId).slice(0, 15), (r.ProductRelatedComponent as Row | undefined)?.DoesBundlePriceIncludeChild === true]));
  const saved: SavedLine[] = savedRows.map(r => ({ includedInBundle: included.get(String(r.Id).slice(0, 15)) ?? null, id: String(r.Id), product: s((r.Product2 as Row | undefined)?.Name), quantity: n(r.Quantity), listPrice: n(r.ListPrice), netUnitPrice: n(r.NetUnitPrice), netTotalPrice: n(r.NetTotalPrice), totalPrice: n(r.TotalPrice), subtotal: n(r.Subtotal), totalAdjustmentAmount: n(r.TotalAdjustmentAmount), discount: n(r.Discount) }));
  let expected: ExpectedLine[] = [];
  let expectedError: string | null = null;
  if (!procedure) expectedError = "The quote's pricing procedure couldn't be determined.";
  else {
    const { priceQuoteWithProcedure } = await import("@/lib/pricing-rules/bundle-based/create/quotePricingTest");
    const r = await priceQuoteWithProcedure(client, { quoteId, procedureApiName: procedure }).catch(e => ({ success: false, error: e instanceof Error ? e.message : String(e), lines: [] }));
    if (!r.success) expectedError = r.error ?? "Salesforce didn't price the quote in memory.";
    expected = r.lines.map(l => ({
      id: l.quoteLineId, product: l.productName, listPrice: l.listPrice, netUnitPrice: l.netUnitPrice, netTotalPrice: l.netTotalPrice,
      adjustments: ("waterfall" in l ? l.waterfall : []).filter(w => w.adjustments.length).map(w => ({
        technique: w.elementType ?? w.name ?? "adjustment",
        amount: w.adjustments.map(a => { const k = Object.keys(a).find(x => ADJ_AMOUNT.test(x)); return k ? n(a[k]) : null; }).reduce<number | null>((t, x) => (x === null ? t : (t ?? 0) + x), null),
      })),
    }));
  }
  const [decimals, tax] = await Promise.all([currencyDecimals(client, currency), taxContext(client)]);
  const rec = reconcileQuote({ expected, saved, quote: { subtotal: n(q?.Subtotal), totalPrice: n(q?.TotalPrice), grandTotal: n(q?.GrandTotal), tax: n(q?.Tax) }, decimals, tax });
  if (expectedError) rec.notChecked.unshift({ scope: "Quote", field: "procedure prices", reason: expectedError });
  return { ...rec, ok: rec.ok && !expectedError, procedure, currency, expectedError };
}
