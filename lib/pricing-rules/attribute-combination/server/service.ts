/**
 * Orchestration for configuration: analyze a prompt, build a draft, save a version, activate or deactivate it.
 * Salesforce is only read here (product, attributes, native adjustments). Procedures are written to this module's store.
 * Every save and activation re-validates against the product's live attributes, so stale or tampered input is rejected.
 */
import { resolveOrSuggestProduct, resolveProduct2ById } from "@/lib/pricing-rules/attribute-based/productLookup";
import { discoverComboAttributes, withOrgCurrency } from "./attributes";
import type { DiscoveredAttribute, DiscoveredProduct, ProductCandidate } from "@/lib/pricing-rules/attribute-based/types";
import { extractProductName, parseIntentsWithAi, parseIntentsWithRules, singularize, withoutNoChangeIntents } from "../intent";
import { resolveIntent, validateRules, type IntentResolution, type RuleIntent } from "../validate";
import { generateArtifacts, withDefinitionIds } from "../generate";
import { computeChangeSummary, diffRules, mergeRules, summaryForNew, type ConfigDiff, type RequestedRule } from "../existing";
import { calculate } from "../engine";
import { parseDecisions, parseIntents, parseMode, parseRequested, parseRules, SchemaError } from "../schema";
import type { AttributeComboProcedure, CalculationMode, ChangeSummary, ExpressionSet, LookupTable, ProcedureVersion, RuleSpec, ValidationReport } from "../types";
import { scanNativeAdjustments, type NativeAdjustmentScan } from "./nativeAdjustments";
import { importNativeRows, type NativeImport } from "../nativeImport";
import { AbpcInputError, requireSfId, type AbpcContext } from "./context";
import { newId } from "./store";

const now = () => new Date().toISOString();

function wrapSchema<T>(fn: () => T): T {
  try { return fn(); } catch (e) { if (e instanceof SchemaError) throw new AbpcInputError(e.message); throw e; }
}

/* ── Read helpers ── */

export interface AttributeSummary {
  name: string;
  label: string;
  attributeDefinitionId: string | null;
  dataType: string;
  values: string[];
  required: boolean | null;
  active: boolean | null;
  priceImpacting: boolean | null;
  source: string | null;
  /** Inherited (or already overridden) attributes can be overridden at product level. */
  overridable: boolean;
  usedBy: string[];
  usable: boolean;
  unusableReason: string | null;
}

export function summarizeAttributes(attrs: DiscoveredAttribute[], procedures: AttributeComboProcedure[], native: NativeAdjustmentScan): AttributeSummary[] {
  return attrs.map(a => {
    const usedBy: string[] = [];
    for (const p of procedures) {
      const v = p.versions.find(x => x.version === (p.activeVersion ?? p.latestVersion));
      if (v?.rules.some(r => r.conditions.some(c => c.kind === "attribute" && (c.attributeDefinitionId === a.attributeDefinitionId || c.attributeName.toLowerCase() === a.name.toLowerCase())))) usedBy.push(p.name);
    }
    if (native.rows.some(r => r.conditions.some(c => c.attribute.toLowerCase() === a.name.toLowerCase() || c.attribute === a.attributeDefinitionId))) usedBy.push("Salesforce native attribute adjustments");
    const unusableReason = a.isActive === false ? "Attribute is inactive in Salesforce." : null;
    return {
      name: a.name, label: a.label || a.name, attributeDefinitionId: a.attributeDefinitionId ?? null, dataType: a.dataType || "Text",
      values: a.values.map(v => v.label || v.value), required: a.isRequired ?? null, active: a.isActive ?? null, priceImpacting: a.isPriceImpacting,
      source: a.source ?? null, overridable: a.source === "INHERITED" || a.source === "OVERRIDE", usedBy, usable: !unusableReason, unusableReason,
    };
  });
}

async function loadProductAndAttributes(ctx: AbpcContext, productId: string): Promise<{ product: DiscoveredProduct; attributes: DiscoveredAttribute[]; warnings: string[] }> {
  const found = await resolveProduct2ById(ctx.client, productId);
  if (!found) throw new AbpcInputError("That product wasn't found in the connected Salesforce org.", 404);
  const product = await withOrgCurrency(ctx.client, found);
  const { attributes, warnings } = await discoverComboAttributes(ctx.client, product.id);
  return { product, attributes, warnings };
}

const productProcedures = (procs: AttributeComboProcedure[], productId: string) => procs.filter(p => p.productId.slice(0, 15) === productId.slice(0, 15));

export interface ProcedureSummary {
  id: string;
  name: string;
  description: string;
  productId: string;
  productName: string;
  status: AttributeComboProcedure["status"];
  activeVersion: number | null;
  latestVersion: number;
  updatedAt: string;
  rules: RuleSpec[];
  calculationMode: CalculationMode;
  /** The version published to Salesforce's Calculation Details, or null when not published. */
  publishedVersion: number | null;
}

export function toSummary(p: AttributeComboProcedure): ProcedureSummary {
  const v = p.versions.find(x => x.version === p.latestVersion)!;
  return { id: p.id, name: p.name, description: p.description, productId: p.productId, productName: p.productName, status: p.status, activeVersion: p.activeVersion, latestVersion: p.latestVersion, updatedAt: p.updatedAt, rules: v.rules, calculationMode: v.calculationMode, publishedVersion: p.native?.version ?? null };
}

/* ── 1. Analyze ── */

export type AnalyzeResult =
  | { stage: "product-missing"; message: string }
  | { stage: "product-not-found" | "product-ambiguous"; productName: string; candidates: ProductCandidate[]; message: string }
  | { stage: "no-attributes"; product: DiscoveredProduct; message: string; warnings: string[] }
  | {
      stage: "analyzed";
      product: DiscoveredProduct;
      attributes: AttributeSummary[];
      interpreter: "ai" | "rules" | "resubmitted";
      interpreterNote: string | null;
      intents: RuleIntent[];
      resolutions: IntentResolution[];
      requested: RequestedRule[];
      allValid: boolean;
      existing: { procedures: ProcedureSummary[]; diffs: Record<string, ConfigDiff>; native: NativeAdjustmentScan; nativeImport: NativeImport | null };
      warnings: string[];
      storage: { durable: boolean; warning: string | null };
    };

export async function analyze(ctx: AbpcContext, body: Record<string, unknown>): Promise<AnalyzeResult> {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 5000) : "";
  const resubmitted = body.intents !== undefined ? wrapSchema(() => parseIntents(body.intents)) : null;
  if (!prompt && !resubmitted) throw new AbpcInputError("Describe the pricing you want, for example: “For Laptop with 512 GB SSD, apply a 5% discount.”");
  const useAi = body.interpreter !== "rules" && !!ctx.aiKey;

  // Product: an explicit pick wins, then the prompt.
  let product: DiscoveredProduct | null = null;
  if (typeof body.productId === "string" && body.productId) {
    product = await resolveProduct2ById(ctx.client, requireSfId(body.productId, "Product"));
    if (!product) throw new AbpcInputError("That product wasn't found in the connected Salesforce org.", 404);
  } else {
    let name = extractProductName(prompt);
    if (!name && useAi) name = (await parseIntentsWithAi(ctx.aiKey!, prompt, [], null).catch(() => null))?.productName ?? null;
    if (!name) return { stage: "product-missing", message: "The prompt doesn't name a product. Pick the product, then generate again." };
    let res = await resolveOrSuggestProduct(ctx.client, name);
    const singular = singularize(name);
    if (res.status !== "resolved" && singular !== name) {
      const alt = await resolveOrSuggestProduct(ctx.client, singular);
      if (alt.status === "resolved" || res.candidates.length === 0) res = alt;
    }
    if (res.status === "ambiguous") return { stage: "product-ambiguous", productName: name, candidates: res.candidates, message: `More than one product matches “${name}”. Pick the right one.` };
    if (res.status === "not-found") return { stage: "product-not-found", productName: name, candidates: res.candidates, message: `No product named “${name}” was found.` };
    product = res.product;
  }
  product = await withOrgCurrency(ctx.client, product);

  const { attributes, warnings } = await discoverComboAttributes(ctx.client, product.id);
  if (attributes.length === 0) {
    return { stage: "no-attributes", product, warnings, message: `${product.name} has no attributes configured in Salesforce. Configure its attributes (directly or through its Product Classification) before creating attribute-based pricing.` };
  }

  // Interpretation
  let interpreter: "ai" | "rules" | "resubmitted" = "rules";
  let interpreterNote: string | null = ctx.aiKey ? null : "No AI key is configured, so the built-in rules interpreter was used.";
  let intents: RuleIntent[];
  if (resubmitted) { intents = resubmitted; interpreter = "resubmitted"; interpreterNote = null; }
  else if (useAi) {
    try { intents = (await parseIntentsWithAi(ctx.aiKey!, prompt, attributes, product.name)).intents; interpreter = "ai"; }
    catch (e) { intents = parseIntentsWithRules(prompt, attributes, product.name); interpreterNote = `The AI interpreter failed (${e instanceof Error ? e.message : "unknown error"}), so the built-in rules interpreter was used.`; }
  } else intents = parseIntentsWithRules(prompt, attributes, product.name);
  if (!resubmitted) {
    const kept = withoutNoChangeIntents(intents);
    intents = kept.intents;
    for (const t of kept.dropped) warnings.push(`“${t}” keeps the list price, so no rule is needed for it.`);
  }
  if (intents.length === 0) warnings.push("No pricing rule was found in the prompt. State a condition and an adjustment, for example “If SSD is 512 GB, apply a 5% discount.”");

  const resolutions = intents.map((it, i) => resolveIntent(it, attributes, (i + 1) * 10));
  const requested: RequestedRule[] = resolutions.filter(r => r.rule).map(r => ({ ...r.rule!, action: intents.find(i => i.id === r.intentId)!.action }));

  const data = await ctx.store.load(ctx.orgId);
  const procedures = productProcedures(data.procedures, product.id);
  const native = await scanNativeAdjustments(ctx.client, product.id);
  // Rows this module published belong to a procedure; the rest were created elsewhere and can be imported to edit.
  const owner = new Map<string, string>();
  for (const p of procedures) for (const id of p.native?.ruleIds ?? []) owner.set(id.slice(0, 15), p.id);
  for (const r of native.rows) r.ownerProcedureId = owner.get(r.ruleId.slice(0, 15)) ?? null;
  const foreign = native.rows.filter(r => !r.ownerProcedureId);
  const nativeImport = foreign.length
    ? importNativeRows(foreign, attributes.map(a => ({ name: a.name, attributeDefinitionId: a.attributeDefinitionId ?? null, values: a.values.map(v => v.value) })))
    : null;
  const diffs: Record<string, ConfigDiff> = {};
  for (const p of procedures) diffs[p.id] = diffRules(p.versions.find(v => v.version === p.latestVersion)!.rules, requested);

  return {
    stage: "analyzed", product, attributes: summarizeAttributes(attributes, procedures, native), interpreter, interpreterNote,
    intents, resolutions, requested, allValid: intents.length > 0 && resolutions.every(r => r.status === "valid"),
    existing: { procedures: procedures.map(toSummary), diffs, native, nativeImport }, warnings, storage: ctx.store.durability(),
  };
}

/* ── 2. Draft (generate without saving) ── */

export interface DraftResult {
  product: DiscoveredProduct;
  baseProcedure: ProcedureSummary | null;
  name: string;
  description: string;
  calculationMode: CalculationMode;
  rules: RuleSpec[];
  expressionSet: ExpressionSet;
  lookupTables: LookupTable[];
  validation: ValidationReport;
  changeSummary: ChangeSummary;
  version: number;
}

async function buildDraft(ctx: AbpcContext, body: Record<string, unknown>): Promise<DraftResult & { base: AttributeComboProcedure | null; attributes: DiscoveredAttribute[] }> {
  const productId = requireSfId(body.productId, "Product");
  const calculationMode = wrapSchema(() => parseMode(body.calculationMode ?? "sequential"));
  const { product, attributes } = await loadProductAndAttributes(ctx, productId);

  const data = await ctx.store.load(ctx.orgId);
  const base = typeof body.baseProcedureId === "string" && body.baseProcedureId ? data.procedures.find(p => p.id === body.baseProcedureId) ?? null : null;
  if (body.baseProcedureId && !base) throw new AbpcInputError("The procedure being updated no longer exists.", 404);
  if (base && base.productId.slice(0, 15) !== product.id.slice(0, 15)) throw new AbpcInputError("That procedure belongs to a different product.");
  const baseRules = base ? base.versions.find(v => v.version === base.latestVersion)!.rules : [];

  let rules: RuleSpec[];
  let changeSummary: ChangeSummary;
  const conflictsResolved = Array.isArray(body.conflictsResolved) ? body.conflictsResolved.filter((x): x is string => typeof x === "string").slice(0, 200) : [];
  if (body.rules !== undefined) {
    rules = wrapSchema(() => parseRules(body.rules));
    changeSummary = base ? computeChangeSummary(baseRules, rules, conflictsResolved) : summaryForNew(rules);
  } else {
    const requested = wrapSchema(() => parseRequested(body.requested ?? []));
    if (base) {
      const diff = diffRules(baseRules, requested);
      const merged = mergeRules(baseRules, diff, wrapSchema(() => parseDecisions(body.decisions)));
      rules = merged.rules;
      changeSummary = merged.changeSummary;
    } else {
      rules = requested.map(({ action: _a, ...r }, i) => { void _a; return { ...r, sequence: (i + 1) * 10 }; });
      changeSummary = summaryForNew(rules);
    }
  }
  rules = withDefinitionIds(rules, attributes);

  const name = (typeof body.name === "string" && body.name.trim() ? body.name.trim() : base?.name ?? `${product.name} Attribute Pricing Combination`).slice(0, 120);
  const description = (typeof body.description === "string" ? body.description.trim() : base?.description ?? "").slice(0, 1000);
  const version = base ? base.latestVersion + 1 : 1;

  const validation = validateRules(rules, { attributes, calculationMode, productId: product.id, basePrice: product.basePrice });
  const artifacts = generateArtifacts({ procedureName: name, productId: product.id, productName: product.name, rules, version });
  if (artifacts.issues.length) {
    validation.issues.push(...artifacts.issues);
    if (artifacts.issues.some(i => i.severity === "error")) { validation.ok = false; validation.areas.lookup = "Failed"; }
    else if (validation.areas.lookup === "Validated") validation.areas.lookup = "Requires Attention";
  }
  if (base) {
    const otherNames = data.procedures.filter(p => p.id !== base.id && p.name.toLowerCase() === name.toLowerCase());
    if (otherNames.length) { validation.issues.push({ area: "dependency", severity: "error", message: `Another procedure is already named “${name}”.` }); validation.ok = false; validation.areas.dependency = "Failed"; }
  } else if (data.procedures.some(p => p.name.toLowerCase() === name.toLowerCase())) {
    validation.issues.push({ area: "dependency", severity: "error", message: `A procedure named “${name}” already exists. Choose another name, or update that procedure instead.` });
    validation.ok = false; validation.areas.dependency = "Failed";
  }

  return {
    product, base, attributes, baseProcedure: base ? toSummary(base) : null, name, description, calculationMode, rules,
    expressionSet: artifacts.expressionSet, lookupTables: artifacts.lookupTables, validation, changeSummary, version,
  };
}

export async function draft(ctx: AbpcContext, body: Record<string, unknown>): Promise<DraftResult> {
  const { base: _b, attributes: _a, ...out } = await buildDraft(ctx, body);
  void _b; void _a;
  return out;
}

/* ── 3. Save (never activates) ── */

export async function save(ctx: AbpcContext, body: Record<string, unknown>): Promise<{ procedure: AttributeComboProcedure }> {
  if (body.rules === undefined) throw new AbpcInputError("Save needs the reviewed rule list.");
  const d = await buildDraft(ctx, body);
  if (!d.validation.ok) throw new AbpcInputError(`The configuration has validation errors, so it wasn't saved: ${d.validation.issues.filter(i => i.severity === "error").map(i => i.message).join(" ")}`, 422);
  const expectedLatest = typeof body.expectedLatestVersion === "number" ? body.expectedLatestVersion : null;

  const procedure = await ctx.store.update(ctx.orgId, data => {
    const at = now();
    const version: ProcedureVersion = {
      version: d.version, createdAt: at, createdBy: ctx.username, rules: d.rules, calculationMode: d.calculationMode,
      expressionSet: d.expressionSet, lookupTables: d.lookupTables, validation: d.validation, changeSummary: d.changeSummary,
    };
    if (d.base) {
      const p = data.procedures.find(x => x.id === d.base!.id);
      if (!p) throw new AbpcInputError("The procedure being updated no longer exists.", 404);
      if (p.latestVersion !== d.version - 1 || (expectedLatest !== null && p.latestVersion !== expectedLatest)) {
        throw new AbpcInputError(`Someone saved version ${p.latestVersion} of this procedure while you were editing. Reload it and review again.`, 409);
      }
      p.versions.push(version);
      p.latestVersion = d.version;
      p.name = d.name;
      p.description = d.description;
      p.updatedAt = at;
      p.audit.push({ at, by: ctx.username, action: "version-saved", detail: `Version ${d.version} saved (${d.changeSummary.added.length} added, ${d.changeSummary.updated.length} updated, ${d.changeSummary.removed.length} removed, ${d.changeSummary.retained.length} kept).${p.status === "Active" ? ` Version ${p.activeVersion} stays active until you activate version ${d.version}.` : ""}` });
      return structuredClone(p);
    }
    const p: AttributeComboProcedure = {
      id: newId("abpc"), orgId: ctx.orgId, name: d.name, description: d.description, productId: d.product.id, productName: d.product.name,
      productCode: d.product.productCode || null, status: "Draft", activeVersion: null, latestVersion: 1, versions: [version],
      createdAt: at, createdBy: ctx.username, updatedAt: at,
      audit: [{ at, by: ctx.username, action: "created", detail: `Created with ${d.rules.length} rule(s), ${d.lookupTables.length} lookup table(s), ${d.calculationMode} calculation.` }],
    };
    data.procedures.push(p);
    return structuredClone(p);
  });
  return { procedure };
}

/* ── 4. Read ── */

export async function list(ctx: AbpcContext, productId: string | null): Promise<{ procedures: ProcedureSummary[]; storage: { durable: boolean; warning: string | null } }> {
  const data = await ctx.store.load(ctx.orgId);
  const procs = productId ? productProcedures(data.procedures, productId) : data.procedures;
  return { procedures: procs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(toSummary), storage: ctx.store.durability() };
}

export async function get(ctx: AbpcContext, id: string): Promise<{ procedure: AttributeComboProcedure; applications: number }> {
  const data = await ctx.store.load(ctx.orgId);
  const procedure = data.procedures.find(p => p.id === id);
  if (!procedure) throw new AbpcInputError("Procedure not found.", 404);
  return { procedure, applications: data.applications.filter(a => a.procedureId === id).length };
}

/* ── 5. Activation ── */

export async function activate(ctx: AbpcContext, id: string, body: Record<string, unknown>) {
  const data = await ctx.store.load(ctx.orgId);
  const p = data.procedures.find(x => x.id === id);
  if (!p) throw new AbpcInputError("Procedure not found.", 404);
  const versionNo = typeof body.version === "number" ? body.version : p.latestVersion;
  const v = p.versions.find(x => x.version === versionNo);
  if (!v) throw new AbpcInputError(`Version ${versionNo} doesn't exist.`, 404);

  // Re-validate against the product's attributes as they are now.
  const attributes = (await discoverComboAttributes(ctx.client, p.productId)).attributes;
  const product = await resolveProduct2ById(ctx.client, p.productId);
  const validation = validateRules(v.rules, { attributes, calculationMode: v.calculationMode, productId: product?.id ?? null, basePrice: product?.basePrice ?? null });
  if (!validation.ok) {
    return { activated: false, needsConfirmation: false, validation, message: "This version no longer validates against the product's current attributes, so it can't be activated. Update the configuration first." };
  }
  const others = productProcedures(data.procedures, p.productId).filter(x => x.id !== p.id && x.status === "Active");
  if (others.length && body.replaceActive !== true) {
    return { activated: false, needsConfirmation: true, activeProcedures: others.map(toSummary), validation, message: `${others.map(o => o.name).join(", ")} is already active for ${p.productName}. Only one procedure can price a product. Activating this one deactivates it.` };
  }

  const updated = await ctx.store.update(ctx.orgId, d => {
    const at = now();
    for (const o of d.procedures) {
      if (o.id !== p.id && o.productId.slice(0, 15) === p.productId.slice(0, 15) && o.status === "Active") {
        o.status = "Inactive"; o.updatedAt = at;
        o.audit.push({ at, by: ctx.username, action: "deactivated", detail: `Deactivated because “${p.name}” was activated for the same product.` });
      }
    }
    const me = d.procedures.find(x => x.id === p.id)!;
    me.status = "Active"; me.activeVersion = versionNo; me.updatedAt = at;
    me.audit.push({ at, by: ctx.username, action: "activated", detail: `Version ${versionNo} activated. Quote lines for ${me.productName} are now priced with it.` });
    return structuredClone(me);
  });
  return { activated: true, needsConfirmation: false, validation, procedure: updated };
}

export async function deactivate(ctx: AbpcContext, id: string) {
  const procedure = await ctx.store.update(ctx.orgId, d => {
    const me = d.procedures.find(x => x.id === id);
    if (!me) throw new AbpcInputError("Procedure not found.", 404);
    // Salesforce would keep applying published adjustments to quotes after deactivation.
    if (me.native) throw new AbpcInputError(`This procedure is published to Salesforce (v${me.native.version}), so Salesforce keeps applying it. Remove it from Salesforce first (Procedures → Show in Salesforce Calculation Details).`, 409);
    const at = now();
    me.status = "Inactive"; me.updatedAt = at;
    me.audit.push({ at, by: ctx.username, action: "deactivated", detail: `Deactivated. Quote lines are no longer priced with version ${me.activeVersion}.` });
    return structuredClone(me);
  });
  return { procedure };
}

/* ── 6. What-if simulation ── */

/**
 * Price preview for a quote line being configured: the product's ACTIVE procedure applied to the chosen attribute
 * values (keyed by AttributeDefinition Id and/or name). Read-only. `procedure: null` when the product has none.
 */
export async function previewLinePrice(ctx: AbpcContext, body: Record<string, unknown>) {
  const productId = requireSfId(body.productId, "Product");
  const data = await ctx.store.load(ctx.orgId);
  const p = productProcedures(data.procedures, productId).find(x => x.status === "Active" && x.activeVersion !== null);
  if (!p) return { procedure: null, breakdown: null };
  const v = p.versions.find(x => x.version === p.activeVersion)!;
  const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? x : d);
  const attributesById: Record<string, string> = {};
  const attributesByName: Record<string, string> = {};
  const byId = (body.attributesById && typeof body.attributesById === "object" ? body.attributesById : {}) as Record<string, unknown>;
  const byName = (body.attributesByName && typeof body.attributesByName === "object" ? body.attributesByName : {}) as Record<string, unknown>;
  for (const [k, val] of Object.entries(byId)) if (typeof val === "string" && val) { attributesById[k] = val; attributesById[k.slice(0, 15)] = val; }
  for (const [k, val] of Object.entries(byName)) if (typeof val === "string" && val) attributesByName[k.toLowerCase()] = val;
  // Rules hold 18-character definition Ids; accept 15-character keys too.
  for (const s of v.expressionSet.steps) if (s.kind === "expression") for (const c of s.conditions) if (c.kind === "attribute" && c.attributeDefinitionId && attributesById[c.attributeDefinitionId.slice(0, 15)] !== undefined) attributesById[c.attributeDefinitionId] = attributesById[c.attributeDefinitionId.slice(0, 15)];
  const quantity = num(body.quantity, 1);
  const breakdown = calculate({
    expressionSet: v.expressionSet, lookupTables: v.lookupTables, calculationMode: v.calculationMode,
    ctx: { basePrice: num(body.listPrice, 0), quantity, quoteQuantity: quantity, lineDiscountPercent: num(body.discountPercent, 0), attributesById, attributesByName },
  });
  return { procedure: { id: p.id, name: p.name, version: v.version, publishedToSalesforce: p.native?.version === v.version }, breakdown };
}

export async function simulate(ctx: AbpcContext, body: Record<string, unknown>) {
  const data = await ctx.store.load(ctx.orgId);
  const p = data.procedures.find(x => x.id === body.procedureId);
  if (!p) throw new AbpcInputError("Procedure not found.", 404);
  const v = p.versions.find(x => x.version === (typeof body.version === "number" ? body.version : p.activeVersion ?? p.latestVersion));
  if (!v) throw new AbpcInputError("Version not found.", 404);
  const attrs = (body.attributes && typeof body.attributes === "object" ? body.attributes : {}) as Record<string, unknown>;
  const attributesByName: Record<string, string> = {};
  for (const [k, val] of Object.entries(attrs)) if (typeof val === "string") attributesByName[k.toLowerCase()] = val;
  const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? x : d);
  const quantity = num(body.quantity, 1);
  const breakdown = calculate({
    expressionSet: v.expressionSet, lookupTables: v.lookupTables, calculationMode: v.calculationMode,
    ctx: { basePrice: num(body.basePrice, 0), quantity, quoteQuantity: num(body.quoteQuantity, quantity), lineDiscountPercent: num(body.lineDiscountPercent, 0), attributesById: {}, attributesByName },
  });
  return { breakdown, version: v.version };
}
