import fs from "node:fs/promises";
import path from "node:path";

/**
 * Traceability for generated pricing procedures, per Salesforce org: business prompt → interpreted requirement → products →
 * procedure + steps → adjustment records → plan/recipe references → each quote pricing run (request, Salesforce response,
 * reconciliation). One JSON file per org under PRICING_TRACE_DATA_DIR (default <app>/.data/pricing-trace), written atomically
 * and serialized per org, like the pricing cards' stores.
 * Never stored: access tokens, session data, account/contact names, prices typed by customers outside the procedure.
 */

export interface TraceExecution {
  at: string; quoteId: string; quoteNumber: string | null;
  request: { endpoint: string; pricingPref: string };
  response: { ok: boolean; message: string; calculationStatus: string | null; lastPricedDate: string | null };
  diagnosis: { category: string; confirmed: boolean; problems: string[] } | null;
  reconciliation: { ok: boolean; checked: number; mismatches: { scope: string; field: string; expected: number | null; saved: number | null }[]; notChecked: number } | null;
}
export interface ProcedureTrace {
  apiName: string; createdAt: string | null; createdBy: string | null;
  prompt: string | null;
  requirement: { summary: string; operations: unknown[]; notes: string[] } | null;
  products: string[];
  procedure: { versionId: string | null; url: string | null; validated: boolean; deployed: boolean; verified: boolean; active: boolean } | null;
  steps: { label: string; ok: boolean; detail: string | null }[];
  references: { recipeDefault: string | null; planRoutes: string[] } | null;
  executions: TraceExecution[];
}
interface TraceData { version: 1; orgId: string; procedures: Record<string, ProcedureTrace> }

const MAX_EXECUTIONS = 20;
const MAX_PROMPT = 8000;

export class PricingTraceStore {
  private queue = new Map<string, Promise<unknown>>();
  constructor(readonly dir: string = process.env.PRICING_TRACE_DATA_DIR || path.join(process.cwd(), ".data", "pricing-trace")) {}

  private file(orgId: string) {
    if (!/^[a-zA-Z0-9]{15,18}$/.test(orgId)) throw new Error("Invalid Salesforce org Id for trace storage.");
    return path.join(this.dir, `${orgId.slice(0, 15)}.json`);
  }

  async load(orgId: string): Promise<TraceData> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(orgId), "utf8")) as TraceData;
      if (raw?.version === 1) return { ...raw, procedures: raw.procedures ?? {} };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Pricing trace storage couldn't be read (${(e as Error).message}).`);
    }
    return { version: 1, orgId, procedures: {} };
  }

  async update<T>(orgId: string, fn: (d: TraceData) => T): Promise<T> {
    const prev = this.queue.get(orgId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(async () => {
      const d = await this.load(orgId);
      const out = fn(d);
      await fs.mkdir(this.dir, { recursive: true });
      const target = this.file(orgId);
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(d, null, 2), "utf8");
      await fs.rename(tmp, target);
      return out;
    });
    this.queue.set(orgId, next);
    return next;
  }
}

let store: PricingTraceStore | null = null;
export const pricingTraceStore = () => (store ??= new PricingTraceStore());

const blank = (apiName: string): ProcedureTrace => ({ apiName, createdAt: null, createdBy: null, prompt: null, requirement: null, products: [], procedure: null, steps: [], references: null, executions: [] });

/** Records how a procedure was generated. Best effort: a trace failure never fails the pricing work. */
export async function traceProcedure(orgId: string, apiName: string, patch: Partial<Omit<ProcedureTrace, "apiName" | "executions">>): Promise<void> {
  try {
    await pricingTraceStore().update(orgId, d => {
      const t = d.procedures[apiName] ?? blank(apiName);
      d.procedures[apiName] = { ...t, ...patch, prompt: patch.prompt !== undefined ? (patch.prompt ?? "").slice(0, MAX_PROMPT) || null : t.prompt };
    });
  } catch { /* traceability is best effort */ }
}

/** Records one quote pricing run against the procedure that priced it (most recent first, capped). */
export async function traceExecution(orgId: string, apiName: string | null, e: TraceExecution): Promise<void> {
  if (!apiName) return;
  try {
    await pricingTraceStore().update(orgId, d => {
      const t = d.procedures[apiName] ?? blank(apiName);
      t.executions = [e, ...t.executions].slice(0, MAX_EXECUTIONS);
      d.procedures[apiName] = t;
    });
  } catch { /* best effort */ }
}
