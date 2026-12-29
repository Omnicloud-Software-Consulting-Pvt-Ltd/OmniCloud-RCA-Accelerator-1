import { test } from "node:test";
import assert from "node:assert/strict";
import { BILLING_MODULES, getBillingModule, listFilterCondition } from "@/lib/billing/registry";
import { formFields } from "@/lib/billing/client";
import type { BillingFieldMeta, BillingModuleSchema } from "@/lib/billing/types";
import { isUsageModuleKey, isUsageRequestPath, SF_API_VERSION_USAGE, USAGE_ONLY_SOBJECTS } from "@/lib/billing/server/discovery";
import { BILLING_TO_USAGE_KEY, USAGE_MODULES, USAGE_SECTIONS, sectionForModule, toUsageModuleKey } from "./modules";
import {
  activateRequestBody, parseActivationResponse, parseTraceResponse, parseValidationResponse, traceRequestBody, validateRequestBody, USAGE_API_PATHS,
} from "./businessApi";
import { usageReadiness } from "./readiness";
import { issuesByStep, stepForSobject, usageModuleForSobject } from "./setupSteps";
import type { UsageProductConfig } from "./types";

/* ── Real Salesforce responses captured 2026-11-16 (API 68.0) ── */
const VALIDATION_FAILED = {
  errors: [{
    errorCode: "VALIDATION_FAILED", message: "Usage product validation failed. Resolve all related object errors and try again.",
    products: [{
      productId: "01tg8000006f8uZAAQ",
      validationResult: {
        validationErrors: [{ errors: [{ errorCode: "RECORD_NOT_FOUND", errorMessages: [{ errorDetails: [{ records: [{ id: "1CJg8000000BcYEGA0", name: "RCE-00000002" }, { id: "1CJg8000000BcYDGA0", name: "RCE-00000001" }], relatedObjectAPIName: "RateCardEntry" }], errorMessage: "No active rate card configured for the entire effective duration of the rate card entry record. Update the effective period of the rate card to cover the complete effective duration of the rate card entry." }] }], ruleName: "UsageRating_Inconsistent_Effectivity_Period" }],
        validationWarnings: [{ ruleName: "UsageRating_Required_Record_Missing", warnings: [{ warningCode: "RECORD_NOT_FOUND", warningMessages: [{ warningDetails: [{ records: [], relatedObjectAPIName: "RateCardEntry" }], warningMessage: "Some product selling models associated with the product are missing active rate card entries. Create and associate an active rate card entry for each product selling model and try again." }] }] }],
      },
    }],
  }],
  success: false,
};
const VALIDATE_MISSING_INPUT = { errors: [{ errorCode: "REQUIRED_FIELD_MISSING", message: "You must specify a value for the productId parameter.", products: [] }], success: false };
const ACTIVATE_NOT_FOUND = { activatedProducts: [], activationResults: null, errors: [{ errorCode: "INVALID_INPUT", message: "Records Not Found. Verify whether the ID(s) &quot;01t000000000000&quot; specified for the productId parameter exist, then try again." }], success: false };
const TRACE_INVALID = { data: null, error: { errorCode: "SF-USAGE-00034", message: "SF-USAGE-00034: The usage traceability request isn&#39;t valid. Check the input and try again." }, success: false };

test("request bodies match the shapes Salesforce accepts", () => {
  assert.deepEqual(validateRequestBody(["01tA"]), { productIds: ["01tA"] });
  assert.deepEqual(activateRequestBody(["01tA", "01tB"]), { activationRequests: [{ productId: "01tA" }, { productId: "01tB" }] });
  assert.deepEqual(traceRequestBody(["0x1"]), { liableSummaryIds: ["0x1"] });
  assert.equal(USAGE_API_PATHS.validate, "/revenue/usage-management/usage-products/actions/validate");
  assert.equal(USAGE_API_PATHS.activate, "/revenue/usage-management/usage-products/actions/activate");
  assert.equal(USAGE_API_PATHS.usageDetails("02iX"), "/asset-management/assets/02iX/usage-details");
});

test("validation failure maps every error and warning to the exact Salesforce records", () => {
  const r = parseValidationResponse(201, VALIDATION_FAILED);
  assert.equal(r.success, false);
  assert.deepEqual(r.productIds, ["01tg8000006f8uZAAQ"]);
  const errors = r.issues.filter(i => i.severity === "error");
  const warnings = r.issues.filter(i => i.severity === "warning");
  assert.equal(errors.length, 1, "the generic top-level message is dropped when product detail exists");
  assert.equal(errors[0].ruleName, "UsageRating_Inconsistent_Effectivity_Period");
  assert.deepEqual(errors[0].records.map(x => [x.sobject, x.name, x.id]), [["RateCardEntry", "RCE-00000002", "1CJg8000000BcYEGA0"], ["RateCardEntry", "RCE-00000001", "1CJg8000000BcYDGA0"]]);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0].objects, ["RateCardEntry"]);
  // The guided setup sends both to the Rates step.
  assert.deepEqual([...issuesByStep(r.issues).keys()], ["rates"]);
});

test("validation success is only Salesforce's success: true without errors", () => {
  assert.equal(parseValidationResponse(201, { success: true, products: [{ productId: "01tA", validationResult: { validationErrors: [], validationWarnings: [] } }] }).success, true);
  const withWarning = parseValidationResponse(201, { success: true, products: [{ productId: "01tA", validationResult: { validationWarnings: [{ ruleName: "R", warnings: [{ warningCode: "W", warningMessages: [{ warningMessage: "careful", warningDetails: [] }] }] }] } }] });
  assert.equal(withWarning.success, true);
  assert.equal(withWarning.issues[0].severity, "warning");
  const missing = parseValidationResponse(201, VALIDATE_MISSING_INPUT);
  assert.equal(missing.success, false);
  assert.match(missing.issues[0].message, /productId/);
  assert.equal(parseValidationResponse(400, [{ errorCode: "JSON_PARSER_ERROR", message: "Unrecognized field" }]).success, false);
  assert.equal(parseValidationResponse(201, {}).success, false, "an empty body is never success");
  assert.equal(parseValidationResponse(500, { success: true }).success, false, "an HTTP error is never success");
});

test("activation is reported only when Salesforce confirms it", () => {
  const nf = parseActivationResponse(201, ACTIVATE_NOT_FOUND);
  assert.equal(nf.success, false);
  assert.match(nf.errors[0].message, /"01t000000000000"/, "Salesforce's HTML-escaped quotes are unescaped");
  const ok = parseActivationResponse(201, { success: true, activatedProducts: [{ productId: "01tA" }], errors: [] });
  assert.equal(ok.success, true);
  assert.deepEqual(ok.activatedProductIds, ["01tA"]);
  assert.equal(parseActivationResponse(201, { success: true, activationResults: [{ productId: "01tA", errors: [{ errorCode: "X", message: "partial" }] }] }).success, false);
  assert.equal(parseActivationResponse(201, { activatedProducts: ["01tA"] }).success, false, "no explicit success flag → not success");
});

test("trace errors keep Salesforce's own message", () => {
  const r = parseTraceResponse(201, TRACE_INVALID);
  assert.equal(r.success, false);
  assert.equal(r.error?.code, "SF-USAGE-00034");
  assert.match(r.error!.message, /isn't valid/);
  assert.equal(parseTraceResponse(201, { success: true, data: { nodes: [] } }).success, true);
});

test("usage registry: unique um- keys, every section module exists, generated objects are view-only", () => {
  const keys = USAGE_MODULES.map(m => m.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) {
    assert.ok(k.startsWith("um-"), k);
    assert.ok(!BILLING_MODULES.some(b => b.key === k), `${k} collides with a billing module`);
    assert.equal(getBillingModule(k)?.group, "usage-management");
  }
  for (const s of USAGE_SECTIONS) for (const m of s.modules) assert.ok(getBillingModule(m), `${s.id} → ${m}`);
  for (const k of ["um-usage-summaries", "um-ratable-summaries", "um-liable-summaries", "um-entitlement-accounts", "um-entitlement-buckets", "um-entitlement-entries"]) assert.ok(getBillingModule(k)!.viewOnly, `${k} must be view-only`);
  assert.ok(!getBillingModule("um-transaction-journals")!.viewOnly, "usage ingestion must be creatable");
  // Billing's own usage modules → the matching usage module (same Salesforce object).
  for (const [b, u] of Object.entries(BILLING_TO_USAGE_KEY)) assert.equal(getBillingModule(b)!.candidates[0], getBillingModule(u)!.candidates[0], `${b} → ${u}`);
  assert.equal(toUsageModuleKey("usage-resources"), "um-usage-resources");
  assert.equal(sectionForModule("rate-card-entries"), "rate-card-entries");
  assert.equal(sectionForModule("um-overage-policies"), "policies");
});

test("list filters: usage products need a Usage Model Type; journals are Usage Management only", () => {
  assert.deepEqual(getBillingModule("um-usage-products")!.listFilter, [{ field: "UsageModelType", value: "Anchor" }]);
  assert.equal(listFilterCondition({ field: "UsageModelType", op: "!=", value: null }), "UsageModelType != null");
  assert.equal(listFilterCondition({ field: "UsageType", value: "UsageManagement" }), "UsageType = 'UsageManagement'");
  assert.equal(listFilterCondition({ field: "Name", value: "O'Brien\\x" }), "Name = 'O\\'Brien\\\\x'");
  assert.equal(getBillingModule("um-usage-products")!.referenceTarget, false, "Product2 lookups keep opening the Products module");
});

test("usage requests run on the usage API version; billing requests are unchanged", () => {
  assert.equal(SF_API_VERSION_USAGE, "v66.0");
  assert.equal(isUsageRequestPath("/api/usage/overview"), true);
  assert.equal(isUsageRequestPath("/api/billing/um-overage-policies/schema"), true);
  assert.equal(isUsageRequestPath("/api/billing/usage-resources"), false);
  assert.equal(isUsageRequestPath("/api/billing/billing-policies/abc"), false);
  assert.equal(isUsageModuleKey("um-product-usage-grants"), true);
  assert.equal(isUsageModuleKey("product-usage-grants"), false);
  assert.equal(isUsageModuleKey(null), false);
  for (const o of ["ProductUsageResourcePolicy", "UsageResourcePolicy", "UsageOveragePolicy", "UsageCommitmentPolicy"]) assert.ok(USAGE_ONLY_SOBJECTS.has(o));
});

test("curated form: usage products show the listed Product2 fields plus required ones only", () => {
  const f = (name: string, extra: Partial<BillingFieldMeta> = {}): BillingFieldMeta => ({ name, label: name, type: "string", required: false, createable: true, updateable: true, nillable: true, defaultedOnCreate: false, isNameField: false, length: 80, precision: null, scale: null, helpText: null, picklistValues: [], restrictedPicklist: false, controllerName: null, referenceTo: [], relationshipName: null, referenceModules: {}, calculated: false, custom: false, system: false, ...extra });
  const schema = { moduleKey: "um-usage-products", fields: [f("Name", { required: true }), f("UsageModelType"), f("ProductCode"), f("ConfigureDuringSale"), f("Custom_Required__c", { required: true })] } as unknown as BillingModuleSchema;
  assert.deepEqual(formFields(schema).map(x => x.name), ["Name", "UsageModelType", "ProductCode", "Custom_Required__c"]);
  const other = { moduleKey: "um-usage-resources", fields: [f("Name"), f("Anything")] } as unknown as BillingModuleSchema;
  assert.deepEqual(formFields(other).map(x => x.name), ["Name", "Anything"], "modules without formFields are unchanged");
});

const baseConfig = (): UsageProductConfig => ({
  product: { id: "01tA", name: "AI API Access", code: "AIAPI", usageModelType: "Anchor", usageModelLabel: "Anchor", isActive: false, description: null, salesforceUrl: "x" },
  sellingModels: [{ id: "PSMO1", modelId: "0jP1", name: "Term Based - Monthly", type: "TermDefined", isDefault: true }],
  pricebookEntries: [],
  resources: [{
    purId: "PUR1", purName: "PUR-1", status: "Draft", effectiveStart: "2026-11-16", effectiveEnd: null, isOptional: false,
    resource: { id: "UR1", name: "API Calls", code: "API_CALLS", category: "Usage", status: "Active", unitClass: { id: "UC1", name: "API Usage" }, defaultUnit: { id: "U1", name: "Calls" } },
    tokenResource: null,
    grants: [{ id: "G1", name: "G-1", label: null, status: "Draft", quantity: 10000, unit: { id: "U1", name: "Calls" }, unitClass: { id: "UC1", name: "API Usage" }, type: "Grant", drawdownOrder: "ExpiringFirst", validityTerm: 1, validityUnit: "Month", renewalPolicy: null, rolloverPolicy: null, sellingModel: null, effectiveStart: "2026-11-16" }],
    policies: [], resourcePolicies: [],
  }],
  rateCardEntries: [{ id: "RCE1", name: "RCE-1", status: "Draft", rate: 0.1, rateCard: { id: "RC1", name: "API Calls Rates", type: "Base", effectiveFrom: "2026-11-16T00:00:00.000+0000", effectiveTo: null }, resource: { id: "UR1", name: "API Calls" }, product: { id: "01tA", name: "AI API Access" }, sellingModel: null, unit: { id: "U1", name: "Calls" }, effectiveFrom: "2026-11-16T00:00:00.000+0000", effectiveTo: null, tiers: 0 }],
  priceBookRateCards: [{ id: "PBRC1", pricebook: { id: "01s1", name: "Standard Price Book" }, rateCard: { id: "RC1", name: "API Calls Rates" } }], bindingPolicies: [], unavailable: [],
});

test("readiness: a complete anchor product has no errors; gaps point at the step that fixes them", () => {
  const active = baseConfig();
  active.resources[0].status = "Active";
  active.rateCardEntries[0].status = "Active";
  const ok = usageReadiness(active);
  assert.ok(!ok.some(c => c.status === "error"), JSON.stringify(ok));
  assert.equal(ok.find(c => c.id === "drafts")?.status, "info", "Draft grants are fine — activation sets them Active");

  // Salesforce validation rejects Draft product usage resources and Draft rate card entries (verified live, p10).
  const drafts = usageReadiness(baseConfig());
  assert.equal(drafts.find(c => c.id === "draft-resources")?.status, "error");
  assert.equal(drafts.find(c => c.id === "draft-resources")?.step, "associations");
  assert.equal(drafts.find(c => c.id === "draft-rates")?.status, "error");

  const c = baseConfig();
  c.product.usageModelType = null;
  c.rateCardEntries = [];
  c.resources.push({ ...c.resources[0], purId: "PUR2", grants: [] });
  const checks = usageReadiness(c);
  assert.equal(checks.find(x => x.id === "model")?.status, "error");
  assert.equal(checks.find(x => x.id === "rates")?.step, "rates");
  assert.equal(checks.find(x => x.id === "duplicates")?.status, "warning");

  const late = baseConfig();
  late.rateCardEntries[0].effectiveFrom = "2026-01-01T00:00:00.000+0000"; // before the card starts
  assert.equal(usageReadiness(late).find(x => x.id === "rate-periods")?.status, "warning");
});

test("validation records route to their usage page and guided step", () => {
  assert.equal(usageModuleForSobject("RateCardEntry"), "um-rate-card-entries");
  assert.equal(usageModuleForSobject("ProductUsageGrant"), "um-product-usage-grants");
  assert.equal(usageModuleForSobject("UsageResourceBillingPolicy"), "um-aggregation-policies");
  assert.equal(usageModuleForSobject("Nope"), null);
  assert.equal(stepForSobject("UsageOveragePolicy"), "policies");
  assert.equal(stepForSobject("ProductUsageResource"), "associations");
});

test("activation: real p10 responses — product activated vs nothing left to activate", () => {
  // Captured live 2026-11-17 (p10, v68): a Draft grant was promoted, so the product is listed.
  const done = parseActivationResponse(201, { activatedProducts: ["01tg8000008lWe9AAE"], activationResults: { productActivationResults: [], productValidationResults: [] }, errors: [], success: true });
  assert.equal(done.success, true);
  assert.deepEqual(done.activatedProductIds, ["01tg8000008lWe9AAE"]);
  // Same call when every related record was already Active: success, but nothing activated.
  const noop = parseActivationResponse(201, { activatedProducts: [], activationResults: { productActivationResults: [], productValidationResults: [] }, errors: [], success: true });
  assert.equal(noop.success, true);
  assert.deepEqual(noop.activatedProductIds, []);
});

test("lookup tables: stale when records changed after the later of full and incremental sync", async () => {
  const { isStale, toLookupTable } = await import("./decisionTables");
  // Real p13 values 2026-11-17: PBE created 09:14 after the 08:52 full sync → stale; an incremental sync after the change → current.
  assert.equal(isStale({ lastSync: "2026-11-17T08:52:21.000+0000", lastIncrementalSync: null, sourceChangedAt: "2026-11-17T09:14:28.000+0000" }), true);
  assert.equal(isStale({ lastSync: "2026-11-17T08:36:46.000+0000", lastIncrementalSync: "2026-11-17T09:30:00.000+0000", sourceChangedAt: "2026-11-17T09:25:28.000+0000" }), false);
  assert.equal(isStale({ lastSync: null, lastIncrementalSync: null, sourceChangedAt: "2026-11-17T09:25:28.000+0000" }), true);
  assert.equal(isStale({ lastSync: "2026-11-17T08:52:21.000+0000", lastIncrementalSync: null, sourceChangedAt: null }), false);
  const row = toLookupTable({ Id: "0lD1", DeveloperName: "Pricebook_Rate_Card_Decision_Table", SourceObject: "PriceBookRateCard", LastSyncDate: "2024-10-09T04:48:26.000+0000", RefreshStatus: "Queued" }, "2026-11-17T09:19:43.000+0000");
  assert.equal(row.stale, true);
  assert.equal(row.refreshing, true);
});

test("create-status rule: usage resources and rate card entries must be created Draft (p13: 'Draft status only')", async () => {
  const { ACTIVATABLE_USAGE_MODULES } = await import("./modules");
  for (const k of ["um-usage-resources", "um-rate-card-entries"]) {
    assert.deepEqual(getBillingModule(k)!.createStatus && { f: getBillingModule(k)!.createStatus!.field, v: getBillingModule(k)!.createStatus!.value }, { f: "Status", v: "Draft" }, k);
    assert.ok(ACTIVATABLE_USAGE_MODULES.includes(k), `${k} can be set Active from the guided setup`);
  }
  assert.equal(getBillingModule("um-product-usage-resources")!.createStatus, undefined, "PUR can be created Active (p13)");
});

test("rate unit must be a Currency or Token unit (p13: 'Wrong Unit Of Measure Type')", async () => {
  const { rateUnitIssue } = await import("@/lib/billing/server/rules");
  assert.equal(rateUnitIssue({ name: "INR", classType: "Currency", className: "Currency" }), null);
  assert.equal(rateUnitIssue({ name: "Tokens", classType: "Token", className: "AI Tokens" }), null);
  const bad = rateUnitIssue({ name: "API REQUESTS", classType: "Usage", className: "Count" });
  assert.equal(bad?.severity, "error");
  assert.equal(bad?.field, "RateUnitOfMeasureId");
  assert.equal(rateUnitIssue(null), null);
});

test("token resource is never used (Anchor usage products only)", async () => {
  const { tokenResourceIssue } = await import("@/lib/billing/server/rules");
  assert.equal(tokenResourceIssue(null), null);
  const bad = tokenResourceIssue("1BR000000000009");
  assert.equal(bad?.severity, "error");
  assert.equal(bad?.field, "TokenResourceId");
});

test("readiness: a rate card without a price book rate card blocks (UsageRating_ProductPBRC_Pricebook_Mismatch)", () => {
  const c = baseConfig();
  c.resources[0].status = "Active"; c.rateCardEntries[0].status = "Active";
  c.priceBookRateCards = [];
  assert.equal(usageReadiness(c).find(x => x.id === "price-book-rate-cards")?.status, "error", "RC1 has no PBRC");
  c.priceBookRateCards = [{ id: "PBRC1", pricebook: { id: "01s1", name: "Standard Price Book" }, rateCard: { id: "RC1", name: "API Calls Rates" } }];
  assert.equal(usageReadiness(c).find(x => x.id === "price-book-rate-cards"), undefined);
});

test("AI date-only values for date/time fields are midnight in the user's Salesforce time zone, not UTC (p13 E2E 6)", async () => {
  const { coerceFieldValue, zonedMidnightIso } = await import("@/lib/billing/server/values");
  assert.equal(zonedMidnightIso("2026-11-18", "Asia/Kolkata"), "2026-11-17T18:30:00.000Z");
  assert.equal(zonedMidnightIso("2026-07-01", "America/New_York"), "2026-07-01T04:00:00.000Z");
  assert.equal(zonedMidnightIso("2026-01-15", "America/New_York"), "2026-01-15T05:00:00.000Z");
  assert.equal(zonedMidnightIso("2026-11-18", "Not/AZone"), null);
  const f = { name: "EffectiveStartDate", label: "Effective Start Date", type: "datetime" } as unknown as Parameters<typeof coerceFieldValue>[0];
  for (const raw of ["2026-11-18", "2026-11-18T00:00:00Z", "2026-11-18T00:00:00.000+00:00"]) {
    assert.deepEqual(coerceFieldValue(f, raw, { timeZone: "Asia/Kolkata" }), { ok: true, value: "2026-11-17T18:30:00.000Z" }, raw);
  }
  // A real time of day is kept; without a time zone the old UTC behaviour stays.
  assert.deepEqual(coerceFieldValue(f, "2026-11-18T10:15:00Z", { timeZone: "Asia/Kolkata" }), { ok: true, value: "2026-11-18T10:15:00.000Z" });
  assert.deepEqual(coerceFieldValue(f, "2026-11-18"), { ok: true, value: "2026-11-18T00:00:00.000Z" });
});

test("usage model rules: Anchor only — other models, Commit grants and commitment policies are refused", async () => {
  const { usageModelIssues, grantBindingIssues, rateCardModelIssues } = await import("./modelRules");
  const pol = (o: Partial<{ overage: boolean; ratingFrequency: boolean; aggregation: boolean; commitment: boolean }>) => ({ overage: false, ratingFrequency: false, aggregation: false, commitment: false, ...o });
  const res = (o: Partial<{ grants: { label: string | null; type: string | null }[]; policies: ReturnType<typeof pol>[] }> = {}) => ({ name: "Minutes", category: "Usage", grants: [{ label: "g", type: "Grant" }], policies: [pol({ overage: true, ratingFrequency: true, aggregation: true })], ...o });
  // Anchor is the supported model.
  assert.equal(usageModelIssues("Anchor", [res()]).length, 0);
  assert.equal(usageModelIssues(null, [res()]).length, 0);
  // Every other usage model type is refused.
  for (const m of ["Pack", "CommitmentQuantity", "CommitmentSpend", "Commit"]) {
    const issues = usageModelIssues(m, [res()]);
    assert.equal(issues.length, 1, m);
    assert.equal(issues[0].field, "UsageModelType");
  }
  // Anchor with a Commit grant or a commitment policy is refused.
  assert.match(usageModelIssues("Anchor", [res({ grants: [{ label: "c", type: "Commit" }] })])[0].message, /type Grant/);
  assert.match(usageModelIssues("Anchor", [res({ policies: [pol({ commitment: true })] })])[0].message, /Usage Commitment Policy/);
  // Binding: Anchor only.
  assert.equal(grantBindingIssues("Anchor", "Self", null).length, 0);
  assert.equal(grantBindingIssues("Anchor", "Target", null)[0].field, "GrantBindingTargetType");
  assert.equal(grantBindingIssues("Pack", "Self", null)[0].field, "Product2Id");
  assert.equal(grantBindingIssues("CommitmentQuantity", "Self", null)[0].field, "Product2Id");
  // Rate cards: Anchor products only; Tier entries have no flat rate.
  assert.equal(rateCardModelIssues("Base", [{ productModel: "Anchor", productName: "A", hasRate: true }]).length, 0);
  assert.equal(rateCardModelIssues("Tier", [{ productModel: "Anchor", productName: "A", hasRate: true }])[0].field, "Rate");
  assert.equal(rateCardModelIssues("Tier", [{ productModel: "Anchor", productName: "A", hasRate: false }]).length, 0);
  assert.equal(rateCardModelIssues("Base", [{ productModel: "CommitmentQuantity", productName: "Q", hasRate: true }])[0].field, "ProductId");
});

test("usage recipes, prompt guides and module guides are linked and complete", async () => {
  const { USAGE_RECIPES, recipeExamplesFor } = await import("./recipes");
  const { usagePromptGuide } = await import("@/lib/ai/promptGuides/usage");
  const { moduleGuideKeyFor, getModuleGuide } = await import("@/lib/help/moduleGuides");
  assert.deepEqual(USAGE_RECIPES.map(r => r.model), ["Anchor"]);
  for (const r of USAGE_RECIPES) {
    for (const s of r.steps) if (s.moduleKey) assert.ok(getBillingModule(s.moduleKey), `${r.id}: ${s.moduleKey} is a registry module`);
    const product = r.steps.find(s => s.moduleKey === "um-usage-products")?.prompt ?? "";
    assert.match(product, new RegExp(`usage model type ${r.modelLabel}`), `${r.id} product prompt names its model`);
    assert.ok(r.steps.some(s => /Quotes/.test(s.where)), `${r.id} ends with a quote`);
    assert.ok(!/\b(Pack|Commitment|Commit)\b/.test(r.steps.map(s => s.prompt ?? "").join("\n")), `${r.id}: Anchor only`);
  }
  // Each page's guide shows that page's step from every recipe that has one.
  assert.equal(recipeExamplesFor("um-usage-products").length, 1);
  assert.equal(usagePromptGuide("um-usage-products").moreExamples?.length, 0);
  assert.match(usagePromptGuide("um-units-of-measure").title, /Unit of Measure/);
  assert.ok(usagePromptGuide("um-usage-summaries").title.length > 0, "unknown pages fall back to the generic usage guide");
  // Every Usage Management sidebar page has a "Learn about this module" guide.
  for (const s of USAGE_SECTIONS) {
    const itemId = s.id === "home" ? "usage-management" : `usage-${s.id}`;
    assert.ok(getModuleGuide(moduleGuideKeyFor({ itemId, groupId: "usage" })), `guide for ${itemId}`);
  }
});

test("usage model type: only Anchor is offered — registry, picklist allow-list and the usage-products list", async () => {
  const { USAGE_MODEL_TYPES, SUPPORTED_USAGE_MODELS, USAGE_MODULES } = await import("./modules");
  assert.deepEqual(USAGE_MODEL_TYPES.map(t => t.value), ["Anchor"]);
  assert.deepEqual(SUPPORTED_USAGE_MODELS, ["Anchor"]);
  const products = USAGE_MODULES.find(m => m.key === "um-usage-products")!;
  assert.deepEqual(products.picklistAllow?.UsageModelType, ["Anchor"]);
  assert.deepEqual(products.listFilter, [{ field: "UsageModelType", value: "Anchor" }]);
  assert.deepEqual(USAGE_MODULES.find(m => m.key === "um-product-usage-grants")!.picklistAllow?.Type, ["Grant"]);
  assert.ok(!USAGE_MODULES.some(m => m.key === "um-commitment-policies"), "commitment policy module removed");
  assert.ok(!USAGE_SECTIONS.some(sec => sec.modules.includes("um-commitment-policies")));
  assert.ok(!USAGE_MODULES.find(m => m.key === "um-product-usage-resources")!.formFields!.includes("TokenResourceId"));
});
