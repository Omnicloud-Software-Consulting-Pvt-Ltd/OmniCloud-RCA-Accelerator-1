/**
 * Salesforce Usage Management business APIs — request paths, request bodies and response parsers. Shapes verified 2026-11-16 against
 * a connected org (API 68.0) with read-only / non-existent-Id probes:
 *   POST /revenue/usage-management/usage-products/actions/validate  { productIds: [Id] }
 *        → { success, errors: [{ errorCode, message, products: [{ productId, validationResult: { validationErrors, validationWarnings } }] }] }
 *   POST /revenue/usage-management/usage-products/actions/activate  { activationRequests: [{ productId }] }
 *        → { success, activatedProducts, activationResults, errors: [{ errorCode, message }] }
 *   POST /revenue/usage-management/consumption/actions/trace        { liableSummaryIds: [Id] }
 *        → { success, data, error: { errorCode, message } }
 *   GET  /asset-management/assets/{assetId}/usage-details?effectiveDate=YYYY-MM-DD
 * Pure (no server imports) so the UI and tests share the parsing. Nothing here ever reports success Salesforce didn't report.
 */

export const USAGE_API_PATHS = {
  validate: "/revenue/usage-management/usage-products/actions/validate",
  activate: "/revenue/usage-management/usage-products/actions/activate",
  trace: "/revenue/usage-management/consumption/actions/trace",
  usageDetails: (assetId: string) => `/asset-management/assets/${assetId}/usage-details`,
} as const;

export const validateRequestBody = (productIds: string[]) => ({ productIds });
export const activateRequestBody = (productIds: string[]) => ({ activationRequests: productIds.map(productId => ({ productId })) });
export const traceRequestBody = (liableSummaryIds: string[]) => ({ liableSummaryIds });

export interface UsageIssueRecord { id: string | null; name: string | null; sobject: string | null }
export interface UsageValidationIssue {
  productId: string | null;
  severity: "error" | "warning";
  ruleName: string | null;
  code: string | null;
  message: string;
  /** The exact records Salesforce named for this issue (e.g. RateCardEntry RCE-00000002). */
  records: UsageIssueRecord[];
  /** Objects Salesforce named without specific records (e.g. "RateCardEntry" missing). */
  objects: string[];
}
export interface UsageValidationResult {
  /** Salesforce's own verdict — true only when Salesforce returned success: true. */
  success: boolean;
  httpStatus: number;
  issues: UsageValidationIssue[];
  /** Products Salesforce reported on (whether or not they had issues). */
  productIds: string[];
  raw: unknown;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
/** Salesforce HTML-escapes apostrophes / quotes in some business-API messages. */
export const unescapeSf = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

function detailRecords(details: unknown): { records: UsageIssueRecord[]; objects: string[] } {
  const records: UsageIssueRecord[] = [];
  const objects: string[] = [];
  for (const d of arr(details)) {
    const o = obj(d);
    if (!o) continue;
    const sobject = str(o.relatedObjectAPIName);
    const recs = arr(o.records);
    if (!recs.length && sobject) objects.push(sobject);
    for (const r of recs) {
      const ro = obj(r);
      if (ro) records.push({ id: str(ro.id) ?? str(ro.Id), name: str(ro.name) ?? str(ro.Name), sobject });
    }
  }
  return { records, objects };
}

function productIssues(product: Record<string, unknown>): UsageValidationIssue[] {
  const productId = str(product.productId);
  const vr = obj(product.validationResult) ?? {};
  const out: UsageValidationIssue[] = [];
  for (const group of arr(vr.validationErrors)) {
    const g = obj(group) ?? {};
    for (const e of arr(g.errors)) {
      const eo = obj(e) ?? {};
      const msgs = arr(eo.errorMessages);
      if (!msgs.length) out.push({ productId, severity: "error", ruleName: str(g.ruleName), code: str(eo.errorCode), message: unescapeSf(str(eo.message) ?? "Validation error"), records: [], objects: [] });
      for (const m of msgs) {
        const mo = obj(m) ?? {};
        const { records, objects } = detailRecords(mo.errorDetails);
        out.push({ productId, severity: "error", ruleName: str(g.ruleName), code: str(eo.errorCode), message: unescapeSf(str(mo.errorMessage) ?? "Validation error"), records, objects });
      }
    }
  }
  for (const group of arr(vr.validationWarnings)) {
    const g = obj(group) ?? {};
    for (const w of arr(g.warnings)) {
      const wo = obj(w) ?? {};
      const msgs = arr(wo.warningMessages);
      if (!msgs.length) out.push({ productId, severity: "warning", ruleName: str(g.ruleName), code: str(wo.warningCode), message: unescapeSf(str(wo.message) ?? "Validation warning"), records: [], objects: [] });
      for (const m of msgs) {
        const mo = obj(m) ?? {};
        const { records, objects } = detailRecords(mo.warningDetails);
        out.push({ productId, severity: "warning", ruleName: str(g.ruleName), code: str(wo.warningCode), message: unescapeSf(str(mo.warningMessage) ?? "Validation warning"), records, objects });
      }
    }
  }
  return out;
}

/** Parse the Usage Product Validation response (any HTTP status). */
export function parseValidationResponse(httpStatus: number, body: unknown): UsageValidationResult {
  const issues: UsageValidationIssue[] = [];
  const productIds = new Set<string>();
  const b = obj(body);
  const seen = (p: Record<string, unknown>) => { const id = str(p.productId); if (id) productIds.add(id); issues.push(...productIssues(p)); };

  // Non-JSON / REST error array (e.g. JSON_PARSER_ERROR): [{ errorCode, message }]
  if (Array.isArray(body)) {
    for (const e of body) { const eo = obj(e) ?? {}; issues.push({ productId: null, severity: "error", ruleName: null, code: str(eo.errorCode), message: unescapeSf(str(eo.message) ?? "Request failed"), records: [], objects: [] }); }
    return { success: false, httpStatus, issues, productIds: [], raw: body };
  }
  for (const e of arr(b?.errors)) {
    const eo = obj(e) ?? {};
    const products = arr(eo.products).map(obj).filter((p): p is Record<string, unknown> => !!p);
    products.forEach(seen);
    // The top-level error ("Usage product validation failed…") only adds information when no product-level detail came with it.
    if (!products.some(p => productIssues(p).length)) issues.push({ productId: null, severity: "error", ruleName: null, code: str(eo.errorCode), message: unescapeSf(str(eo.message) ?? "Validation failed"), records: [], objects: [] });
  }
  for (const p of arr(b?.products)) { const po = obj(p); if (po) seen(po); }
  const success = b?.success === true && !issues.some(i => i.severity === "error") && httpStatus < 400;
  return { success, httpStatus, issues, productIds: [...productIds], raw: body };
}

export interface UsageActivationResult {
  /** True only when Salesforce returned success: true with no errors. */
  success: boolean;
  httpStatus: number;
  activatedProductIds: string[];
  errors: { code: string | null; message: string }[];
  raw: unknown;
}

export function parseActivationResponse(httpStatus: number, body: unknown): UsageActivationResult {
  const errors: UsageActivationResult["errors"] = [];
  if (Array.isArray(body)) {
    for (const e of body) { const eo = obj(e) ?? {}; errors.push({ code: str(eo.errorCode), message: unescapeSf(str(eo.message) ?? "Request failed") }); }
    return { success: false, httpStatus, activatedProductIds: [], errors, raw: body };
  }
  const b = obj(body) ?? {};
  for (const e of arr(b.errors)) { const eo = obj(e) ?? {}; errors.push({ code: str(eo.errorCode), message: unescapeSf(str(eo.message) ?? "Activation error") }); }
  const activatedProductIds = arr(b.activatedProducts)
    .map(p => (typeof p === "string" ? p : str(obj(p)?.productId) ?? str(obj(p)?.id)))
    .filter((x): x is string => !!x);
  // activationResults may carry per-product errors.
  for (const r of arr(b.activationResults)) {
    const ro = obj(r) ?? {};
    for (const e of arr(ro.errors)) { const eo = obj(e) ?? {}; errors.push({ code: str(eo.errorCode), message: unescapeSf(`${str(ro.productId) ? `${ro.productId}: ` : ""}${str(eo.message) ?? "Activation error"}`) }); }
  }
  return { success: b.success === true && errors.length === 0 && httpStatus < 400, httpStatus, activatedProductIds, errors, raw: body };
}

export interface UsageTraceResult { success: boolean; httpStatus: number; data: unknown; error: { code: string | null; message: string } | null; raw: unknown }

export function parseTraceResponse(httpStatus: number, body: unknown): UsageTraceResult {
  if (Array.isArray(body)) {
    const eo = obj(body[0]) ?? {};
    return { success: false, httpStatus, data: null, error: { code: str(eo.errorCode), message: unescapeSf(str(eo.message) ?? "Request failed") }, raw: body };
  }
  const b = obj(body) ?? {};
  const e = obj(b.error);
  return {
    success: b.success === true && !e && httpStatus < 400, httpStatus, data: b.data ?? null,
    error: e ? { code: str(e.errorCode), message: unescapeSf(str(e.message) ?? "Trace failed") } : b.success === true ? null : { code: null, message: "Salesforce didn't confirm the trace request." },
    raw: body,
  };
}

/** A GET on a POST-only business API returns 405 when the resource exists in the org (404 when it doesn't). */
export const endpointExists = (status: number) => status !== 404;
