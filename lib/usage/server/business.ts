import type { SalesforceClient } from "@/lib/salesforce/client";
import { apiUrl, latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { createTTLCache } from "@/lib/salesforce/cache";
import {
  USAGE_API_PATHS, activateRequestBody, parseActivationResponse, parseTraceResponse, parseValidationResponse, traceRequestBody, validateRequestBody,
  type UsageActivationResult, type UsageTraceResult, type UsageValidationResult,
} from "@/lib/usage/businessApi";

/**
 * Salesforce Usage Management business APIs, called with the request's own session at the org's NEWEST API version (the business
 * APIs are versioned with the platform). Every result is Salesforce's own response, parsed — success is never inferred.
 */
async function post(client: SalesforceClient, path: string, body: unknown): Promise<{ status: number; json: unknown; version: string }> {
  const version = await latestApiVersion(client);
  const r = await client.requestWithDiagnostics(apiUrl(client, version, path), { method: "POST", body: JSON.stringify(body) });
  return { status: r.status, json: r.json ?? (r.rawText ? r.rawText : null), version };
}

export async function validateUsageProducts(client: SalesforceClient, productIds: string[]): Promise<UsageValidationResult & { apiVersion: string }> {
  const r = await post(client, USAGE_API_PATHS.validate, validateRequestBody(productIds));
  return { ...parseValidationResponse(r.status, r.json), apiVersion: r.version };
}

export async function activateUsageProducts(client: SalesforceClient, productIds: string[]): Promise<UsageActivationResult & { apiVersion: string }> {
  const r = await post(client, USAGE_API_PATHS.activate, activateRequestBody(productIds));
  return { ...parseActivationResponse(r.status, r.json), apiVersion: r.version };
}

export async function traceConsumption(client: SalesforceClient, liableSummaryIds: string[]): Promise<UsageTraceResult & { apiVersion: string }> {
  const r = await post(client, USAGE_API_PATHS.trace, traceRequestBody(liableSummaryIds));
  return { ...parseTraceResponse(r.status, r.json), apiVersion: r.version };
}

export async function assetUsageDetails(client: SalesforceClient, assetId: string, effectiveDate: string): Promise<{ success: boolean; httpStatus: number; data: unknown; error: string | null; apiVersion: string }> {
  const version = await latestApiVersion(client);
  const r = await client.requestWithDiagnostics(apiUrl(client, version, `${USAGE_API_PATHS.usageDetails(assetId)}?effectiveDate=${encodeURIComponent(effectiveDate)}`), { method: "GET" });
  const body = r.json as Record<string, unknown> | unknown[] | null;
  const errs = Array.isArray(body) ? body : Array.isArray((body as Record<string, unknown> | null)?.errors) ? ((body as Record<string, unknown>).errors as unknown[]) : [];
  const error = errs.length ? errs.map(e => (e as { message?: string }).message ?? "Error").join("; ") : r.status >= 400 ? `Salesforce returned HTTP ${r.status}.` : null;
  return { success: !error && r.status < 400, httpStatus: r.status, data: error ? null : body, error, apiVersion: version };
}

/**
 * Which business APIs this org exposes — a GET on each POST-only resource returns 405 (exists) or 404 (doesn't). Read-only; cached
 * per org for an hour. Anything else (auth, network) is "unknown", never "available".
 */
const capCache = createTTLCache<Record<"validate" | "activate" | "trace" | "usageDetails", "available" | "unavailable" | "unknown">>(3_600_000);

export async function businessApiAvailability(client: SalesforceClient) {
  return capCache.getOrCompute(client.instanceUrl, async () => {
    const version = await latestApiVersion(client);
    const probe = async (path: string): Promise<"available" | "unavailable" | "unknown"> => {
      try {
        const r = await client.requestWithDiagnostics(apiUrl(client, version, path), { method: "GET" });
        if (r.status === 404) return "unavailable";
        // 405 = POST-only resource exists; 400/200 = the GET resource exists and only complained about its input.
        return r.status === 405 || r.status === 400 || r.status === 200 ? "available" : "unknown";
      } catch { return "unknown"; }
    };
    const [validate, activate, trace, usageDetails] = await Promise.all([
      probe(USAGE_API_PATHS.validate), probe(USAGE_API_PATHS.activate), probe(USAGE_API_PATHS.trace), probe(USAGE_API_PATHS.usageDetails("02i000000000000")),
    ]);
    return { validate, activate, trace, usageDetails };
  });
}
