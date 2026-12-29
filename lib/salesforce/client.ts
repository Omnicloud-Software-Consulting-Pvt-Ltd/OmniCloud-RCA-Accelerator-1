import { requestProductIndexRebuild, requestRebuildForDeletedIds, touchesProductIndex } from "./productIndex";

export const SF_API_VERSION = "v60.0";
// RCA-era objects (Quote, QuoteLineItem, ProductRelatedComponent, ProductSellingModelOption, ...)
// need a newer API surface than the v60.0 default used elsewhere in the app.
export const SF_API_VERSION_RCA = "v62.0";

/**
 * Escape a user-supplied string for safe interpolation into a SOQL literal
 * (backslash + single-quote escaping). Apply to every user-supplied string
 * before building a query — this is the app's only SOQL-injection defense.
 */
export function soqlEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * The one place an API version string ("v61.0", "61.0", "V61.0", ...) gets
 * normalized to its bare numeric form. REST/Tooling URLs need a "v" prefix
 * (`/services/data/v61.0/...`); the SOAP Metadata endpoint does NOT
 * (`/services/Soap/m/61.0` — a literal `v` there fails with "Invalid Api
 * version specified on URL"). Every endpoint builder in this file composes
 * its own prefix (or lack of one) from this single normalized core, so a
 * caller passing an already-"v"-prefixed version can never end up with a
 * doubled or wrongly-placed prefix in one URL scheme but not the other.
 */
export function normalizeApiVersionNumber(version: string): string {
  return version.replace(/^v/i, "").trim();
}

/** Builds a `{instanceUrl}/services/data/vXX.X{path}` REST URL — the single place this shape is assembled, for any API version (not just a client's own configured one; see the pricing-rules Connect Pricing execute endpoint, which needs a newer version than the rest of that module). */
export function buildDataApiUrl(instanceUrl: string, apiVersion: string, path: string): string {
  const base = `${instanceUrl.replace(/\/+$/, "")}/services/data/v${normalizeApiVersionNumber(apiVersion)}`;
  return path ? (path.startsWith("/") ? `${base}${path}` : `${base}/${path}`) : base;
}

/** Builds the `{instanceUrl}/services/Soap/m/XX.X` Metadata API SOAP endpoint — no "v" prefix on the version segment, unlike the REST/Tooling APIs. */
export function buildMetadataSoapUrl(instanceUrl: string, apiVersion: string): string {
  return `${instanceUrl.replace(/\/+$/, "")}/services/Soap/m/${normalizeApiVersionNumber(apiVersion)}`;
}

/* ── Types ── */
export interface SalesforceUserInfo {
  sub: string;
  user_id: string;
  organization_id: string;
  name: string;
  email: string;
  preferred_username: string;
  display_name: string;
  nickname: string;
  urls: Record<string, string>;
}

export interface SalesforceRecord {
  [key: string]: unknown;
  Id?: string;
  attributes?: { type: string; url: string };
}

export interface QueryResult<T = SalesforceRecord> {
  totalSize: number;
  done: boolean;
  records: T[];
  nextRecordsUrl?: string;
}

export interface CreateResult {
  id: string;
  success: boolean;
  errors: unknown[];
}

export interface DescribeResult {
  name: string;
  label: string;
  labelPlural: string;
  fields: DescribeField[];
  recordTypeInfos: unknown[];
  urls: Record<string, string>;
  /**
   * Every OTHER object with a direct foreign-key field pointing AT this
   * object — Salesforce's own authoritative relationship metadata, always
   * present on a full describe. This is the correct, name-independent way
   * to discover "which objects reference Product2" (§Inspect the actual
   * API calls, not object-name guessing): never infer a relationship object
   * by pattern-matching its name when this array already states it exactly.
   */
  childRelationships?: { childSObject: string; field: string; relationshipName: string | null }[];
}

export interface DescribeField {
  name: string;
  label: string;
  type: string;
  length?: number;
  nillable?: boolean;
  createable?: boolean;
  updateable?: boolean;
  accessible?: boolean;
  calculated?: boolean;
  custom?: boolean;
  filterable?: boolean;
  defaultedOnCreate?: boolean;
  referenceTo?: string[];
  relationshipName?: string | null;
  picklistValues?: { value: string; label: string; active: boolean; defaultValue?: boolean; validFor?: string }[];
  /** Dependent-picklist metadata Salesforce Describe actually returns — never assume a picklist is independent. */
  restrictedPicklist?: boolean;
  /** The API name of this field's controlling field, when this is a dependent picklist/checkbox. Null/undefined = not dependent on anything. */
  controllerName?: string | null;
  /** True for the object's record-name field (Name, or e.g. DocumentNumber / an auto-number) — Describe's own flag, never guessed. */
  nameField?: boolean;
  autoNumber?: boolean;
  dependentPicklist?: boolean;
  inlineHelpText?: string | null;
  precision?: number;
  scale?: number;
}

export interface OrgLimits {
  [key: string]: { Max: number; Remaining: number };
}

export interface CompositeResult {
  id?: string;
  success: boolean;
  errors: { message: string; statusCode: string; fields?: string[] }[];
}

/* ── Error class ── */
export class SalesforceError extends Error {
  status: number;
  errorCode?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  /**
   * §Do not collapse the error: the exact response text, populated ONLY when
   * the body could not be parsed as JSON at all (a raw HTML error page, a
   * truncated stream, an empty-but-non-204 response, etc.) — previously this
   * case discarded the entire response silently (`res.json().catch(() =>
   * null)`), leaving `body: null` and no way to see what Salesforce actually
   * sent back. When `body` parses successfully, this stays null (nothing
   * lost — the parsed body already has everything).
   */
  rawText: string | null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(message: string, status: number, body?: any, rawText: string | null = null) {
    super(message);
    this.name = "SalesforceError";
    this.status = status;
    this.body = body;
    this.rawText = rawText;
    this.errorCode = Array.isArray(body) ? body[0]?.errorCode : body?.errorCode;
  }
}

/* ── OAuth refresh config (enables transparent token refresh) ── */
export interface RefreshConfig {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  loginBase: string;
  /** Called with the new access token after a successful refresh. */
  onRefreshed?: (newAccessToken: string) => void;
}

/**
 * One instrumented call/record, collected on `SalesforceClient.debugLog`
 * whenever a caller opts into Debug Mode. Always collected (the array push
 * itself is negligible cost) — callers decide whether to surface it in an
 * API response. This is the single, non-invasive instrumentation point for
 * "every SOQL query / REST endpoint / Metadata API request / record Id
 * created / retry" rather than threading a logger through every call site
 * across every module that uses this client.
 */
export interface SalesforceDebugLogEntry {
  type: "soql" | "rest" | "metadata-soap" | "record" | "retry" | "deploy-response" | "xml-diagnostic" | "zip-diagnostic" | "native-create-request" | "native-create-response" | "execution-trace";
  detail: string;
  timestamp: number;
  /** §API/JSON Audit Trail — populated only on `type: "rest"` entries produced by `request()` itself;
   * every other `logDebug()` call site (manual diagnostics) leaves these undefined. Request/response
   * bodies are captured as-received/as-sent — sanitization for secrets happens at the point a caller
   * builds a user-facing audit log from this array (see lib/salesforce/auditLog.ts), never here. */
  method?: string;
  url?: string;
  requestBody?: unknown;
  responseBody?: unknown;
  httpStatus?: number;
  durationMs?: number;
}

/** Non-cryptographic, one-way digest (two FNV-1a 32-bit passes) — used only to tell login sessions apart in cache keys. */
function sessionDigest(value: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 2 * i) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/* ── SalesforceClient ── */
export class SalesforceClient {
  readonly instanceUrl: string;
  private accessToken: string;
  readonly apiVersion: string;
  private readonly refresh?: RefreshConfig;
  readonly debugLog: SalesforceDebugLogEntry[] = [];
  /**
   * Cache scope for anything USER-dependent (describe createable/FLS, record visibility, permission probes): the org's
   * instance URL plus a digest of this login session (its refresh token, else its access token). A login session belongs to
   * exactly one org and one user, so two users — or two orgs — never share these cache entries. Never contains a token.
   * Org-level facts (API versions, org currency) may still key by `instanceUrl`, which is unique per org.
   */
  readonly cacheScope: string;

  constructor(
    instanceUrl: string,
    accessToken: string,
    apiVersion = SF_API_VERSION,
    refresh?: RefreshConfig,
  ) {
    this.instanceUrl = instanceUrl.replace(/\/$/, "");
    this.accessToken = accessToken;
    this.apiVersion = apiVersion;
    this.refresh = refresh;
    this.cacheScope = `${this.instanceUrl}#${sessionDigest(refresh?.refreshToken || accessToken)}`;
  }

  /** Manual debug-log entry point for callers that know something worth recording beyond a plain SOQL/REST/SOAP call (e.g. a retry). */
  logDebug(type: SalesforceDebugLogEntry["type"], detail: string): void {
    this.debugLog.push({ type, detail, timestamp: Date.now() });
  }

  /** §API/JSON Audit Trail — records the full request/response of a single REST call. `requestBody`
   * is parsed back to an object when it was sent as a JSON string, so the audit log holds real JSON,
   * not an escaped string. */
  private recordAudit(method: string, url: string, requestBody: unknown, responseBody: unknown, httpStatus: number, durationMs: number): void {
    let parsedRequest = requestBody;
    if (typeof requestBody === "string") {
      try { parsedRequest = JSON.parse(requestBody); } catch { /* not JSON (e.g. form-encoded) — keep the raw string */ }
    }
    this.debugLog.push({ type: "rest", detail: `${method} ${url}`, timestamp: Date.now(), method, url, requestBody: parsedRequest, responseBody, httpStatus, durationMs });
  }

  /* Exchange the refresh token for a fresh access token. Returns true on success. */
  private async tryRefresh(): Promise<boolean> {
    if (!this.refresh) return false;
    const { refreshToken, clientId, clientSecret, loginBase, onRefreshed } = this.refresh;
    try {
      const res = await fetch(`${loginBase}/services/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
        cache: "no-store",
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.access_token) return false;
      this.accessToken = data.access_token;
      onRefreshed?.(data.access_token);
      return true;
    } catch {
      return false;
    }
  }

  get dataApiBase() {
    return buildDataApiUrl(this.instanceUrl, this.apiVersion, "");
  }

  get toolingApiBase() {
    return `${this.dataApiBase}/tooling`;
  }

  /* ── Core request ── */
  async request<T = unknown>(
    path: string,
    options: RequestInit = {},
    _retried = false,
  ): Promise<T> {
    const url = path.startsWith("http") ? path : `${this.dataApiBase}${path}`;
    const method = options.method ?? "GET";
    const startedAt = Date.now();
    if (!_retried) this.logDebug("rest", `${method} ${url}`);

    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...options.headers,
      },
    });

    if (res.status === 204) {
      this.recordAudit(method, url, options.body, undefined, res.status, Date.now() - startedAt);
      if (touchesProductIndex(method, url, options.body)) requestProductIndexRebuild(this);
      return undefined as T;
    }

    // §Do not collapse the error: read the raw text ONCE (a Response body
    // can only be consumed once), then attempt JSON parsing — if parsing
    // fails, the raw text is kept on the thrown error rather than silently
    // discarded (the previous `res.json().catch(() => null)` swallowed a
    // non-JSON response — e.g. a Connect REST 500 returning an HTML/plain-
    // text error page — leaving `body: null` with zero diagnostic value).
    const text = await res.text();
    let body: unknown = null;
    let parseFailed = false;
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        parseFailed = true;
      }
    }

    if (!res.ok) {
      // Access token expired → refresh once and retry transparently.
      if (res.status === 401 && !_retried && this.refresh) {
        const refreshed = await this.tryRefresh();
        if (refreshed) return this.request<T>(path, options, true);
      }
      this.recordAudit(method, url, options.body, body ?? (parseFailed ? text.slice(0, 2000) : undefined), res.status, Date.now() - startedAt);
      const bodyRecord = body as { message?: string; error_description?: string } | null;
      const message = Array.isArray(body)
        ? ((body[0] as { message?: string } | undefined)?.message ?? res.statusText)
        : (bodyRecord?.message ?? bodyRecord?.error_description ?? (parseFailed ? text.slice(0, 500) : res.statusText));
      throw new SalesforceError(message, res.status, body, parseFailed ? text : null);
    }

    this.recordAudit(method, url, options.body, body, res.status, Date.now() - startedAt);
    // Catalog data changed → keep Salesforce's product search index (Browse Catalogs) in step, in the background.
    if (touchesProductIndex(method, url, options.body)) requestProductIndexRebuild(this);
    return body as T;
  }

  /* ── Validation ── */
  async validate(): Promise<OrgLimits> {
    return this.request<OrgLimits>("/limits");
  }

  /* ── User info ── */
  async getUserInfo(): Promise<SalesforceUserInfo> {
    return this.request<SalesforceUserInfo>(
      `${this.instanceUrl}/services/oauth2/userinfo`,
    );
  }

  /* ── SOQL ── */
  async query<T = SalesforceRecord>(soql: string): Promise<QueryResult<T>> {
    this.logDebug("soql", soql);
    return this.request<QueryResult<T>>(
      `/query/?q=${encodeURIComponent(soql)}`,
    );
  }

  async queryAll<T = SalesforceRecord>(soql: string): Promise<T[]> {
    const records: T[] = [];
    let result = await this.query<T>(soql);
    records.push(...result.records);
    while (!result.done && result.nextRecordsUrl) {
      result = await this.request<QueryResult<T>>(result.nextRecordsUrl);
      records.push(...result.records);
    }
    return records;
  }

  /* ── Record CRUD ── */
  async getRecord(
    sobject: string,
    id: string,
    fields?: string[],
  ): Promise<SalesforceRecord> {
    const qs = fields?.length ? `?fields=${fields.join(",")}` : "";
    return this.request<SalesforceRecord>(`/sobjects/${sobject}/${id}${qs}`);
  }

  async createRecord(
    sobject: string,
    fields: Record<string, unknown>,
  ): Promise<CreateResult> {
    const result = await this.request<CreateResult>(`/sobjects/${sobject}`, {
      method: "POST",
      body: JSON.stringify(fields),
    });
    if (result?.id) this.logDebug("record", `Created ${sobject} ${result.id}`);
    return result;
  }

  async updateRecord(
    sobject: string,
    id: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    await this.request(`/sobjects/${sobject}/${id}`, {
      method: "PATCH",
      body: JSON.stringify(fields),
    });
    this.logDebug("record", `Updated ${sobject} ${id}`);
  }

  async deleteRecord(sobject: string, id: string): Promise<void> {
    return this.request(`/sobjects/${sobject}/${id}`, { method: "DELETE" });
  }

  /**
   * Raw binary fetch (e.g. ContentVersion VersionData) — bypasses request()'s
   * JSON parsing, since a binary body would fail `res.json()`. Used by the
   * Contract module's document-download proxy (§4.4): the app has no
   * browser-level Salesforce session cookie, so files are streamed through
   * this server rather than a direct Salesforce URL.
   */
  async getBinary(path: string, _retried = false): Promise<{ buffer: Buffer; contentType: string }> {
    const url = path.startsWith("http") ? path : `${this.dataApiBase}${path}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${this.accessToken}` } });
    if (!res.ok) {
      if (res.status === 401 && !_retried && this.refresh) {
        const refreshed = await this.tryRefresh();
        if (refreshed) return this.getBinary(path, true);
      }
      throw new SalesforceError(`Failed to fetch binary content (HTTP ${res.status})`, res.status);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }

  /* ── Describe ── */
  async describeObject(sobject: string): Promise<DescribeResult> {
    return this.request<DescribeResult>(`/sobjects/${sobject}/describe`);
  }

  async describeSObjects(): Promise<{ sobjects: { name: string; label: string; labelPlural: string; createable: boolean; queryable: boolean; updateable?: boolean; keyPrefix?: string | null }[] }> {
    return this.request("/sobjects");
  }

  /* ── Bulk / composite CRUD (capped at Salesforce's 200-record composite limit) ── */
  private static readonly COMPOSITE_LIMIT = 200;

  async compositeCreate(
    sobject: string,
    records: Record<string, unknown>[],
    allOrNone = false,
  ): Promise<CompositeResult[]> {
    if (records.length > SalesforceClient.COMPOSITE_LIMIT) {
      throw new Error(`compositeCreate: ${records.length} records exceeds the ${SalesforceClient.COMPOSITE_LIMIT}-record composite limit`);
    }
    if (records.length === 0) return [];
    return this.request<CompositeResult[]>("/composite/sobjects", {
      method: "POST",
      body: JSON.stringify({
        allOrNone,
        records: records.map(r => ({ attributes: { type: sobject }, ...r })),
      }),
    });
  }

  async compositeUpdate(
    sobject: string,
    records: { Id: string; [key: string]: unknown }[],
    allOrNone = false,
  ): Promise<CompositeResult[]> {
    if (records.length > SalesforceClient.COMPOSITE_LIMIT) {
      throw new Error(`compositeUpdate: ${records.length} records exceeds the ${SalesforceClient.COMPOSITE_LIMIT}-record composite limit`);
    }
    if (records.length === 0) return [];
    return this.request<CompositeResult[]>("/composite/sobjects", {
      method: "PATCH",
      body: JSON.stringify({
        allOrNone,
        records: records.map(r => ({ attributes: { type: sobject }, ...r })),
      }),
    });
  }

  /** Best-effort delete: reports success/failure per record rather than failing the whole batch on one bad id. */
  async compositeDelete(ids: string[], allOrNone = false): Promise<CompositeResult[]> {
    if (ids.length === 0) return [];
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += SalesforceClient.COMPOSITE_LIMIT) {
      chunks.push(ids.slice(i, i + SalesforceClient.COMPOSITE_LIMIT));
    }
    const results: CompositeResult[] = [];
    for (const chunk of chunks) {
      const qs = `ids=${chunk.join(",")}&allOrNone=${allOrNone}`;
      results.push(...(await this.request<CompositeResult[]>(`/composite/sobjects?${qs}`, { method: "DELETE" })));
    }
    const deleted = results.filter(r => r.success).map(r => r.id).filter(Boolean) as string[];
    if (deleted.length) void requestRebuildForDeletedIds(this, deleted);
    return results;
  }

  /** Generic Connect REST POST — used for platform actions like Instant Pricing. */
  async connectPost<T = unknown>(path: string, body: unknown): Promise<T> {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return this.request<T>(`/connect${normalized}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  /* ── Metadata API (SOAP) ──
   * Nothing else in this app talks to the SOAP Metadata API — every other
   * "metadata" read goes through the Tooling API (§Metadata queries via
   * Tooling API below). Expression Set deploy/retrieve genuinely requires
   * the SOAP endpoint (there is no REST equivalent for arbitrary metadata
   * deploy), so this is new, narrowly-scoped surface: a single raw
   * envelope-in/text-out primitive. Callers (lib/pricing-rules/metadata/*)
   * own building request envelopes and parsing responses — this method's
   * only job is auth + fault detection, mirroring how `request()` owns
   * auth + error detection for the REST surface.
   */
  get metadataSoapEndpoint(): string {
    return buildMetadataSoapUrl(this.instanceUrl, this.apiVersion);
  }

  async metadataSoapCall(soapAction: string, bodyXml: string): Promise<string> {
    this.logDebug("metadata-soap", `${soapAction} -> ${this.metadataSoapEndpoint}`);
    const envelope =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:met="http://soap.sforce.com/2006/04/metadata">` +
      `<soapenv:Header><met:SessionHeader><met:sessionId>${this.accessToken}</met:sessionId></met:SessionHeader></soapenv:Header>` +
      `<soapenv:Body>${bodyXml}</soapenv:Body>` +
      `</soapenv:Envelope>`;

    const res = await fetch(this.metadataSoapEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=UTF-8",
        SOAPAction: soapAction,
      },
      body: envelope,
    });
    const text = await res.text();

    if (!res.ok || text.includes("<soapenv:Fault>") || text.includes("<faultstring>")) {
      const faultMatch = text.match(/<faultstring>([\s\S]*?)<\/faultstring>/);
      throw new SalesforceError(
        faultMatch ? faultMatch[1] : `Metadata SOAP call failed (${soapAction})`,
        res.status || 500,
        null,
        text,
      );
    }
    return text;
  }

  /* ── Partner API (SOAP) ──
   * Only for operations with no REST equivalent — today just Lead conversion (`convertLead`). Envelope in, raw response text out;
   * an expired session is refreshed once and retried, any SOAP fault becomes a SalesforceError.
   */
  get partnerSoapEndpoint(): string {
    return `${this.instanceUrl}/services/Soap/u/${normalizeApiVersionNumber(this.apiVersion)}`;
  }

  async partnerSoapCall(bodyXml: string, _retried = false): Promise<string> {
    if (!_retried) this.logDebug("rest", `SOAP POST ${this.partnerSoapEndpoint}`);
    const envelope =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="urn:partner.soap.sforce.com">` +
      `<soapenv:Header><urn:SessionHeader><urn:sessionId>${this.accessToken}</urn:sessionId></urn:SessionHeader></soapenv:Header>` +
      `<soapenv:Body>${bodyXml}</soapenv:Body>` +
      `</soapenv:Envelope>`;
    const res = await fetch(this.partnerSoapEndpoint, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=UTF-8", SOAPAction: '""' },
      body: envelope,
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok || /<(?:\w+:)?Fault>/.test(text)) {
      if (!_retried && this.refresh && text.includes("INVALID_SESSION_ID") && (await this.tryRefresh())) return this.partnerSoapCall(bodyXml, true);
      const fault = text.match(/<faultstring>([\s\S]*?)<\/faultstring>/);
      throw new SalesforceError(fault ? fault[1] : "Salesforce SOAP call failed", res.status === 500 ? 400 : res.status || 500, null, text);
    }
    return text;
  }

  /**
   * §Never lose the real Salesforce response: unlike `request()` (which
   * throws a SalesforceError on non-2xx and discards the raw text on
   * success), this NEVER throws for an HTTP-level response and ALWAYS
   * returns the complete transcript — status, statusText, content-type,
   * the raw response text read exactly once, and the JSON-parsed body
   * when parseable. Built for diagnosing an endpoint whose actual
   * response shape isn't fully known yet (e.g. a Connect/Actions resource
   * that may return an empty per-record error stub, an unexpected
   * envelope shape, or a non-JSON body) — callers that need to SEE what
   * Salesforce really sent, not just get a parsed T, should use this
   * instead of `request()`. Still throws for a genuine network-level
   * failure (fetch itself rejecting) — callers must catch that
   * separately and read `.name`/`.message`/`.cause`, never
   * `JSON.stringify()` the caught error (Error objects serialize to `{}`
   * — `message`/`stack` are non-enumerable own properties).
   */
  async requestWithDiagnostics(path: string, options: RequestInit = {}): Promise<{
    url: string;
    status: number;
    statusText: string;
    contentType: string | null;
    rawText: string;
    json: unknown;
    jsonParseError: string | null;
  }> {
    const url = path.startsWith("http") ? path : `${this.dataApiBase}${path}`;
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...options.headers,
      },
    });
    const rawText = await res.text();
    let json: unknown = null;
    let jsonParseError: string | null = null;
    if (rawText.length > 0) {
      try {
        json = JSON.parse(rawText);
      } catch (err) {
        jsonParseError = err instanceof Error ? err.message : "Failed to parse response as JSON.";
      }
    }
    if (res.ok && touchesProductIndex(options.method ?? "GET", url, options.body)) requestProductIndexRebuild(this);
    return {
      url, status: res.status, statusText: res.statusText,
      contentType: res.headers.get("content-type"),
      rawText, json, jsonParseError,
    };
  }

  /* ── Tooling API ── */
  async toolingQuery<T = SalesforceRecord>(soql: string): Promise<QueryResult<T>> {
    this.logDebug("soql", `[Tooling] ${soql}`);
    return this.request<QueryResult<T>>(
      `${this.toolingApiBase}/query/?q=${encodeURIComponent(soql)}`,
    );
  }

  /* ── Metadata queries via Tooling API ── */
  async listApexClasses(limit = 50) {
    return this.toolingQuery<{ Id: string; Name: string; ApiVersion: number; Status: string; LengthWithoutComments: number }>(
      `SELECT Id, Name, ApiVersion, Status, LengthWithoutComments FROM ApexClass ORDER BY Name LIMIT ${limit}`,
    );
  }

  async listApexTriggers(limit = 50) {
    return this.toolingQuery<{ Id: string; Name: string; TableEnumOrId: string; Status: string }>(
      `SELECT Id, Name, TableEnumOrId, Status FROM ApexTrigger ORDER BY Name LIMIT ${limit}`,
    );
  }

  async listLwcComponents(limit = 50) {
    return this.toolingQuery<{ Id: string; DeveloperName: string; MasterLabel: string; ApiVersion: number }>(
      `SELECT Id, DeveloperName, MasterLabel, ApiVersion FROM LightningComponentBundle ORDER BY DeveloperName LIMIT ${limit}`,
    );
  }

  async listFlows(limit = 50) {
    return this.toolingQuery<{ Id: string; DeveloperName: string; MasterLabel: string; ProcessType: string; Status: string }>(
      `SELECT Id, DeveloperName, MasterLabel, ProcessType, Status FROM FlowDefinition ORDER BY MasterLabel LIMIT ${limit}`,
    );
  }

  async listValidationRules(limit = 50) {
    return this.toolingQuery<{ Id: string; EntityDefinitionId: string; ValidationName: string; Active: boolean }>(
      `SELECT Id, EntityDefinitionId, ValidationName, Active FROM ValidationRule ORDER BY ValidationName LIMIT ${limit}`,
    );
  }

  async listCustomObjects(limit = 50) {
    return this.toolingQuery<{ Id: string; DeveloperName: string; Label: string; DeploymentStatus: string }>(
      `SELECT Id, DeveloperName, Label, DeploymentStatus FROM CustomObject ORDER BY DeveloperName LIMIT ${limit}`,
    );
  }

  async listCustomFields(sobject?: string, limit = 50) {
    const where = sobject ? `WHERE EntityDefinition.QualifiedApiName = '${sobject}' ` : "";
    return this.toolingQuery<{ Id: string; DeveloperName: string; Label: string; DataType: string }>(
      `SELECT Id, DeveloperName, Label, DataType FROM CustomField ${where}ORDER BY DeveloperName LIMIT ${limit}`,
    );
  }

  async listPermissionSets(limit = 50) {
    return this.query<{ Id: string; Name: string; Label: string; IsCustom: boolean; Type: string }>(
      `SELECT Id, Name, Label, IsCustom, Type FROM PermissionSet WHERE IsCustom = true ORDER BY Label LIMIT ${limit}`,
    );
  }

  async listReports(limit = 50) {
    return this.query<{ Id: string; Name: string; FolderName: string; LastRunDate: string }>(
      `SELECT Id, Name, FolderName, LastRunDate FROM Report ORDER BY LastModifiedDate DESC LIMIT ${limit}`,
    );
  }

  async listDashboards(limit = 50) {
    return this.query<{ Id: string; Title: string; FolderName: string; LastModifiedDate: string }>(
      `SELECT Id, Title, FolderName, LastModifiedDate FROM Dashboard ORDER BY LastModifiedDate DESC LIMIT ${limit}`,
    );
  }
}

/* ── Server-side session helpers (only import in API routes, not client components) ── */
export const SESSION_COOKIE = "sf_session";
// 30 days — the access token inside may expire sooner, but the refresh token
// (when present) keeps the session alive transparently up to this window.
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

export interface SFServerSession {
  instanceUrl: string;
  accessToken: string;
  /** Present for OAuth sessions; enables transparent token refresh. */
  refreshToken?: string;
  /** Needed to pick the right login host when refreshing. */
  environment?: "sandbox" | "production";
  /** Connected App creds captured at auth time, so refresh is self-contained. */
  clientId?: string;
  clientSecret?: string;
}

export function encodeSession(session: SFServerSession): string {
  return Buffer.from(JSON.stringify(session)).toString("base64url");
}

export function decodeSession(encoded: string): SFServerSession | null {
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SFServerSession;
  } catch {
    return null;
  }
}

/**
 * httpOnly cookie options for the SF session.
 *
 * sameSite is "lax", not "strict": this cookie must be present when the
 * browser lands back on this app via a cross-site top-level redirect (e.g.
 * a third-party OAuth callback). Strict withholds cookies on any cross-site
 * navigation, including redirects. Lax still omits the cookie on cross-site POSTs
 * and on fetch/XHR/iframe requests of any method, which is what actually
 * matters for CSRF — every state-changing route in this app is POST-only.
 */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_MAX_AGE,
  };
}

/**
 * Build a SalesforceClient from a stored session, wiring up transparent OAuth
 * refresh when a refresh token + Connected App credentials are available.
 * Pass `onRefreshed` to capture the new access token and persist it to the cookie.
 */
export function clientFromSession(
  session: SFServerSession,
  opts: { apiVersion?: string; onRefreshed?: (token: string) => void } = {},
): SalesforceClient {
  const clientId = session.clientId ?? process.env.SALESFORCE_CLIENT_ID;
  const clientSecret = session.clientSecret ?? process.env.SALESFORCE_CLIENT_SECRET;
  const refresh: RefreshConfig | undefined =
    session.refreshToken && clientId && clientSecret
      ? {
          refreshToken: session.refreshToken,
          clientId,
          clientSecret,
          loginBase:
            session.environment === "production"
              ? "https://login.salesforce.com"
              : "https://test.salesforce.com",
          onRefreshed: opts.onRefreshed,
        }
      : undefined;
  return new SalesforceClient(
    session.instanceUrl,
    session.accessToken,
    opts.apiVersion ?? SF_API_VERSION,
    refresh,
  );
}
