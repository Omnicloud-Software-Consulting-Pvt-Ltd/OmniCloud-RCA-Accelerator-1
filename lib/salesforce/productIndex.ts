/**
 * Keeps the org's Product Catalog Management search index in step with what the app writes.
 *
 * Salesforce's own quote line editor ("Browse Catalogs") and product search read the PCM index, not the live records, so
 * products, bundles, attributes, catalog/category assignments, selling model options and prices the app creates stay
 * invisible there until the index is rebuilt. After any successful write that touches those objects, this schedules ONE
 * partial ("INCREMENTAL") rebuild per org — debounced so a batch of writes produces a single build — through the same
 * Connect API the org's "Index and Search" page uses (POST /connect/pcm/index/deploy), so the build shows in that page's
 * history (start, end, status). It waits for a build that is already running, falls back to a full build only when
 * Salesforce rejects the partial one, and never throws into the request that triggered it.
 *
 * Nothing is org-specific: the API version comes from the org's own version list, and an org without the PCM index
 * (endpoint missing / feature off) is detected once and skipped.
 */
import type { SalesforceClient } from "./client";

/** Objects whose records feed the product index (names are standard sObject API names). */
export const PRODUCT_INDEX_OBJECTS = [
  "Product2", "ProductCatalog", "ProductCategory", "ProductCategoryProduct",
  "ProductSellingModel", "ProductSellingModelOption", "PricebookEntry", "Pricebook2",
  "ProductRelatedComponent", "ProductComponentGroup", "ProductRelationshipType",
  "ProductAttributeDefinition", "ProductClassification", "ProductClassificationAttr",
  "AttributeDefinition", "AttributePicklist", "AttributePicklistValue", "AttributeCategory", "AttributeCategoryAttribute",
] as const;

const OBJECT_PATTERN = new RegExp(`(?:^|[^A-Za-z0-9_])(${PRODUCT_INDEX_OBJECTS.join("|")})(?![A-Za-z0-9_])`);
const INDEX_PATH = /\/connect\/pcm\//i;

/** True when a successful request with this method/url/body changed records the product index is built from. */
export function touchesProductIndex(method: string, url: string, body: unknown): boolean {
  if (!method || method.toUpperCase() === "GET" || method.toUpperCase() === "HEAD") return false;
  if (INDEX_PATH.test(url)) return false;
  // Reads sent as POST (queries, pricing, search) never name an sObject as a whole word in a write position; a false
  // positive only costs one extra partial rebuild.
  if (/\/(query|queryAll|search|parameterizedSearch)\b/i.test(url)) return false;
  if (OBJECT_PATTERN.test(url)) return true;
  const text = typeof body === "string" ? body : body == null ? "" : (() => { try { return JSON.stringify(body); } catch { return ""; } })();
  return OBJECT_PATTERN.test(text);
}

export interface ProductIndexRun {
  requestedAt: string;
  startedAt?: string;
  buildType?: "INCREMENTAL" | "FULL";
  outcome: "scheduled" | "waiting" | "started" | "skipped" | "failed";
  message?: string;
}

interface OrgState {
  client: SalesforceClient;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  pending: boolean;
  unsupported: string | null;
  version: string | null;
  last: ProductIndexRun | null;
  prefixes: Set<string> | null;
}

const DEBOUNCE_MS = 20_000;
const POLL_MS = 30_000;
const MAX_WAIT_MS = 20 * 60_000;
// One map per server process (route bundles can load this module separately), so a batch of writes from any route
// still produces a single build per org.
const g = globalThis as { __omniProductIndexStates?: Map<string, OrgState> };
const states: Map<string, OrgState> = (g.__omniProductIndexStates ??= new Map<string, OrgState>());

const stateFor = (client: SalesforceClient): OrgState => {
  let s = states.get(client.instanceUrl);
  if (!s) { s = { client, timer: null, running: false, pending: false, unsupported: null, version: null, last: null, prefixes: null }; states.set(client.instanceUrl, s); }
  s.client = client; // the most recent session's client (fresh token)
  return s;
};

/** Debounced request for a partial index rebuild of this client's org. Safe to call often; never throws. */
export function requestProductIndexRebuild(client: SalesforceClient): void {
  try {
    const s = stateFor(client);
    if (s.unsupported) return;
    s.pending = true;
    s.last = { requestedAt: new Date().toISOString(), outcome: "scheduled" };
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => { s.timer = null; void run(s); }, DEBOUNCE_MS);
    (s.timer as { unref?: () => void }).unref?.();
  } catch { /* never affects the caller */ }
}

/** For a composite delete (ids only): schedules a rebuild when any id belongs to an index object. Never throws. */
export async function requestRebuildForDeletedIds(client: SalesforceClient, ids: string[]): Promise<void> {
  try {
    const s = stateFor(client);
    if (s.unsupported || !ids.length) return;
    if (!s.prefixes) {
      const g = await client.describeSObjects();
      const names = new Set<string>(PRODUCT_INDEX_OBJECTS);
      s.prefixes = new Set(g.sobjects.filter(o => names.has(o.name) && o.keyPrefix).map(o => String(o.keyPrefix)));
    }
    if (ids.some(id => s.prefixes!.has(id.slice(0, 3)))) requestProductIndexRebuild(client);
  } catch { /* best effort */ }
}

/** What the app last did for this org's index (for status displays). */
export function lastProductIndexRun(instanceUrl: string): ProductIndexRun | null {
  return states.get(instanceUrl.replace(/\/$/, ""))?.last ?? null;
}

/* ── internals ── */

async function apiVersion(s: OrgState): Promise<string> {
  if (s.version) return s.version;
  const list = await s.client.request<{ version: string }[]>(`${s.client.instanceUrl}/services/data/`);
  const latest = (Array.isArray(list) ? list : []).map(v => v.version).filter(Boolean).sort((a, b) => Number(a) - Number(b)).at(-1);
  if (!latest) throw new Error("The org returned no API versions.");
  s.version = `v${latest}`;
  return s.version;
}

const base = async (s: OrgState) => `${s.client.instanceUrl}/services/data/${await apiVersion(s)}/connect/pcm/index`;

interface SnapshotsResponse { snapshots?: { snapshotIndexes?: { indexLogs?: { indexBuildStatus?: string }[] }[] }[] }

/** Statuses meaning a build has not finished yet (Salesforce allows one build at a time). */
const isBusy = (status: string | undefined) => !!status && /PROGRESS|QUEUE|PENDING|START|RUNNING|SUBMIT|BUILDING/i.test(status);

async function buildRunning(s: OrgState): Promise<boolean> {
  const r = await s.client.request<SnapshotsResponse>(`${await base(s)}/snapshots`);
  return (r?.snapshots ?? []).some(x => (x.snapshotIndexes ?? []).some(i => (i.indexLogs ?? []).some(l => isBusy(l.indexBuildStatus))));
}

const errorText = (e: unknown) => {
  const err = e as { message?: string; status?: number; body?: unknown };
  const body = Array.isArray(err?.body) ? err.body[0] as { errorCode?: string; message?: string } : (err?.body as { errors?: { errorCode?: string; messageDetail?: string }[] } | undefined)?.errors?.[0];
  return { status: err?.status ?? 0, code: (body as { errorCode?: string } | undefined)?.errorCode ?? "", message: err?.message ?? String(e) };
};

async function deploy(s: OrgState, buildType: "INCREMENTAL" | "FULL"): Promise<void> {
  await s.client.request(`${await base(s)}/deploy`, { method: "POST", body: JSON.stringify({ buildType }) });
}

async function run(s: OrgState): Promise<void> {
  if (s.running) return; // the finishing run picks up `pending`
  s.running = true;
  s.pending = false;
  const requestedAt = s.last?.requestedAt ?? new Date().toISOString();
  try {
    const waitStart = Date.now();
    while (await buildRunning(s)) {
      s.last = { requestedAt, outcome: "waiting", message: "Waiting for the index build already running in Salesforce." };
      if (Date.now() - waitStart > MAX_WAIT_MS) throw new Error("A Salesforce index build has been running for over 20 minutes; the app's rebuild was not started.");
      await new Promise(r => { const t = setTimeout(r, POLL_MS); (t as { unref?: () => void }).unref?.(); });
    }
    try {
      await deploy(s, "INCREMENTAL");
      s.last = { requestedAt, startedAt: new Date().toISOString(), buildType: "INCREMENTAL", outcome: "started" };
    } catch (e) {
      const t = errorText(e);
      if (t.status === 404 || /NOT_FOUND|FUNCTIONALITY_NOT_ENABLED|INVALID_API_VERSION/i.test(`${t.code} ${t.message}`)) {
        s.unsupported = t.message;
        s.last = { requestedAt, outcome: "skipped", message: `This org has no product search index to rebuild: ${t.message}` };
        return;
      }
      // A partial build needs an existing full index; Salesforce rejects it otherwise — build the full index instead.
      await deploy(s, "FULL");
      s.last = { requestedAt, startedAt: new Date().toISOString(), buildType: "FULL", outcome: "started", message: `Partial rebuild was rejected (${t.message}); started a full rebuild.` };
    }
  } catch (e) {
    s.last = { requestedAt, outcome: "failed", message: errorText(e).message };
  } finally {
    s.running = false;
    if (s.pending && !s.unsupported) requestProductIndexRebuild(s.client);
  }
}
