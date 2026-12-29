/**
 * Formula pricing workspace: the org's saved formulas (draft list), THE canonical combined procedure that quotes use
 * (see ./combinedProcedure.ts), saving drafts, and an in-memory quote test with that procedure.
 * The older formulas-only procedure (Reusable_Formula_Based_Pricing_Procedure) is no longer built or updated: it is only
 * reported, so an admin can retire it. The org's default pricing procedure is only read.
 */
import { randomUUID } from "node:crypto";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceRecordUrl } from "@/lib/salesforce/recordUrl";
import { priceQuoteWithProcedure } from "@/lib/pricing-rules/bundle-based/create/quotePricingTest";
import { AbpcInputError, requireSfId, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { FORMULA_API_NAME, FORMULA_LABEL, MAX_PRODUCTS_PER_RULE, MAX_SAVED_RULES, enabledRules, ruleSignature, type FormulaRule } from "../design";
import { canonicalCombined, type CanonicalProcedure } from "./combinedProcedure";
import { formulaStore, type FormulaData } from "./store";

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

/** The retired formulas-only procedure, if it exists (shown so an admin can deactivate it; the app doesn't use it). */
export interface LegacyProcedure { apiName: string; label: string; activeVersion: number | null; url: string }

export interface FormulaWorkspace {
  saved: FormulaData;
  /** THE combined procedure quotes use (null = not created in this org yet). */
  canonical: CanonicalProcedure | null;
  /** The formulas the ACTIVE version was built from (null when the app has no record of it). */
  liveRules: FormulaRule[] | null;
  defaultProcedure: string | null;
  legacy: LegacyProcedure | null;
}

async function defaultProcedureName(client: SalesforceClient): Promise<string | null> {
  try {
    const [recipe] = (await client.query<Row>("SELECT DefaultPricingProcedureId FROM PricingRecipe WHERE IsActive = true LIMIT 1")).records;
    const defId = s(recipe?.DefaultPricingProcedureId);
    return defId ? s((await client.toolingQuery<Row>(`SELECT DeveloperName FROM ExpressionSetDefinition WHERE Id = '${soqlEscape(defId)}'`)).records[0]?.DeveloperName) : null;
  } catch { return null; }
}

async function legacyProcedure(client: SalesforceClient): Promise<LegacyProcedure | null> {
  const [es] = await client.query<Row>(`SELECT Id, Name FROM ExpressionSet WHERE ApiName = '${FORMULA_API_NAME}' LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  if (!es) return null;
  const [v] = await client.query<Row>(`SELECT VersionNumber FROM ExpressionSetVersion WHERE ExpressionSetId = '${soqlEscape(String(es.Id))}' AND IsActive = true LIMIT 1`).then(r => r.records).catch(() => [] as Row[]);
  return { apiName: FORMULA_API_NAME, label: String(es.Name ?? FORMULA_LABEL), activeVersion: v ? Number(v.VersionNumber) : null, url: buildSalesforceRecordUrl(client.instanceUrl, "ExpressionSet", String(es.Id)) };
}

export async function formulaWorkspace(ctx: AbpcContext): Promise<FormulaWorkspace> {
  const [saved, canonical, defaultProcedure, legacy] = await Promise.all([formulaStore().load(ctx), canonicalCombined(ctx), defaultProcedureName(ctx.client), legacyProcedure(ctx.client)]);
  const liveRules = canonical?.activeVersion ? (saved.combined ?? []).find(c => c.apiName === canonical.apiName && c.versionNumber === canonical.activeVersion!.number)?.rules ?? null : null;
  return { saved, canonical, liveRules, defaultProcedure, legacy };
}

/** Rules from a request body, cleaned: ids kept (or made), names/formulas trimmed, products deduped, flags kept. */
export function readRules(body: Record<string, unknown>, previous: FormulaRule[] = [], now = new Date().toISOString()): FormulaRule[] {
  const raw = Array.isArray(body.rules) ? body.rules : null;
  if (!raw) throw new AbpcInputError("Send the formulas to save.");
  if (raw.length > MAX_SAVED_RULES) throw new AbpcInputError(`Up to ${MAX_SAVED_RULES} formulas in the list.`);
  const before = new Map(previous.map(r => [r.id, r]));
  const seen = new Set<string>();
  return raw.map((r): FormulaRule => {
    const o = (r ?? {}) as Record<string, unknown>;
    const products = (Array.isArray(o.products) ? o.products : []).map(p => p as Record<string, unknown>)
      .filter(p => typeof p.id === "string").map(p => ({ id: String(p.id), name: String(p.name ?? p.id).slice(0, 120) }));
    const unique = [...new Map(products.map(p => [p.id, p])).values()];
    if (unique.length > MAX_PRODUCTS_PER_RULE) throw new AbpcInputError(`Up to ${MAX_PRODUCTS_PER_RULE} products per formula.`);
    // A stable id: the one sent (if well-formed and not repeated), else a new one.
    let id = typeof o.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(o.id) ? o.id : randomUUID();
    if (seen.has(id)) id = randomUUID();
    seen.add(id);
    const rule: FormulaRule = {
      id,
      name: String(o.name ?? "").trim().slice(0, 80),
      formula: String(o.formula ?? "").trim().slice(0, 500),
      products: unique,
      enabled: o.enabled !== false,
      description: typeof o.description === "string" && o.description.trim() ? o.description.trim().slice(0, 300) : undefined,
    };
    const prev = before.get(id);
    const changed = !prev || prev.name !== rule.name || ruleSignature(prev) !== ruleSignature(rule) || (prev.enabled !== false) !== rule.enabled || (prev.description ?? "") !== (rule.description ?? "");
    rule.createdAt = prev?.createdAt ?? now;
    rule.updatedAt = changed ? now : prev?.updatedAt ?? now;
    return rule;
  });
}

/** Saves the draft formulas (in the org's app data file; pricing doesn't change until the procedure is updated). */
export async function saveRules(ctx: AbpcContext, body: Record<string, unknown>): Promise<FormulaWorkspace> {
  const previous = (await formulaStore().load(ctx)).rules;
  const rules = readRules(body, previous);
  await formulaStore().update(ctx, d => { d.rules = rules; d.updatedAt = new Date().toISOString(); });
  return formulaWorkspace(ctx);
}

export interface FormulaTestLine { quoteLineId: string; productName: string; quantity: number | null; listPrice: number | null; netUnitPrice: number | null; netTotalPrice: number | null; formulas: string[] }

/**
 * Salesforce procedure check: prices a quote IN MEMORY with the canonical procedure's active version (nothing on the
 * quote is saved). This is Salesforce running the procedure, but not the quote's saved prices.
 */
export async function testFormula(ctx: AbpcContext, body: Record<string, unknown>): Promise<{ success: boolean; error: string | null; note: string; procedure: string; version: number; lines: FormulaTestLine[] }> {
  const quoteId = requireSfId(body.quoteId, "Quote");
  const canonical = await canonicalCombined(ctx);
  if (!canonical?.activeVersion) throw new AbpcInputError("Activate the formulas in Salesforce first.", 422);
  const r = await priceQuoteWithProcedure(ctx.client, { quoteId, procedureApiName: canonical.apiName });
  const rows = await ctx.client.query<Row>(`SELECT Id, Quantity, Product2Id FROM QuoteLineItem WHERE QuoteId = '${soqlEscape(quoteId)}'`).then(x => x.records).catch(() => [] as Row[]);
  const byId = new Map(rows.map(x => [String(x.Id), x]));
  const saved = await formulaStore().load(ctx);
  const live = (saved.combined ?? []).find(c => c.apiName === canonical.apiName && c.versionNumber === canonical.activeVersion!.number)?.rules ?? [];
  const lines = r.lines.map(l => {
    const q = byId.get(l.quoteLineId);
    const pid = String(q?.Product2Id ?? "").slice(0, 15);
    const formulas = enabledRules(live).filter(rule => !rule.products.length || rule.products.some(p => p.id.slice(0, 15) === pid)).map(rule => rule.name);
    return { quoteLineId: l.quoteLineId, productName: l.productName, quantity: n(q?.Quantity), listPrice: l.listPrice, netUnitPrice: l.netUnitPrice, netTotalPrice: l.netTotalPrice, formulas };
  });
  return { success: r.success, error: r.error ?? null, note: r.note, procedure: canonical.label, version: canonical.activeVersion.number, lines };
}

/** Active products by name or code, for limiting a formula to products. */
export async function searchProducts(ctx: AbpcContext, q: string): Promise<{ products: { id: string; name: string; code: string | null }[] }> {
  const term = q.trim().slice(0, 80);
  const where = term ? ` AND (Name LIKE '%${soqlEscape(term)}%' OR ProductCode LIKE '%${soqlEscape(term)}%')` : "";
  const rows = await ctx.client.query<Row>(`SELECT Id, Name, ProductCode FROM Product2 WHERE IsActive = true${where} ORDER BY Name LIMIT 25`).then(r => r.records);
  return { products: rows.map(r => ({ id: String(r.Id), name: String(r.Name ?? r.Id), code: s(r.ProductCode) })) };
}
