import fs from "node:fs/promises";
import path from "node:path";
import type { AttributeComboProcedure, QuoteLineApplication } from "../types";

/**
 * Server-side persistence for Attribute-Based Pricing Procedure Combination. Follows the same approach as the RAMP store:
 * one JSON document per Salesforce org under ABPC_DATA_DIR (default <app>/.data/attribute-combination). Writes are atomic
 * (temp file + rename) and serialized per org. It is durable wherever the app's disk persists. On a serverless host with an
 * ephemeral disk it is not, and `durability()` says so, so the UI can warn.
 */
export interface AbpcData { version: 1; orgId: string; procedures: AttributeComboProcedure[]; applications: QuoteLineApplication[] }
const MAX_APPLICATIONS = 20_000;

export class AbpcStore {
  private queue = new Map<string, Promise<unknown>>();
  constructor(readonly dir: string = process.env.ABPC_DATA_DIR || path.join(process.cwd(), ".data", "attribute-combination")) {}

  durability(): { durable: boolean; warning: string | null } {
    const serverless = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
    const durable = !serverless || !!process.env.ABPC_DATA_DIR;
    return { durable, warning: durable ? null : "This deployment's disk is temporary, so saved pricing procedures are kept only until the server restarts. Set ABPC_DATA_DIR to persistent storage." };
  }

  private file(orgId: string) {
    if (!/^[a-zA-Z0-9]{15,18}$/.test(orgId)) throw new Error("Invalid Salesforce org Id for pricing storage.");
    return path.join(this.dir, `${orgId.slice(0, 15)}.json`);
  }

  async load(orgId: string): Promise<AbpcData> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(orgId), "utf8")) as AbpcData;
      if (raw?.version === 1) return { ...raw, procedures: raw.procedures ?? [], applications: raw.applications ?? [] };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Pricing procedure storage couldn't be read (${(e as Error).message}).`);
    }
    return { version: 1, orgId, procedures: [], applications: [] };
  }

  /** Read-modify-write, serialized per org and written atomically. If `fn` throws, nothing is written. */
  async update<T>(orgId: string, fn: (d: AbpcData) => T): Promise<T> {
    const key = this.file(orgId);
    const prev = this.queue.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(async () => {
      const data = await this.load(orgId);
      const out = fn(data);
      if (data.applications.length > MAX_APPLICATIONS) data.applications = data.applications.slice(-MAX_APPLICATIONS);
      await fs.mkdir(this.dir, { recursive: true });
      const tmp = `${key}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data), "utf8");
      await fs.rename(tmp, key);
      return out;
    });
    this.queue.set(key, run);
    try { return await run; } finally { if (this.queue.get(key) === run) this.queue.delete(key); }
  }
}

let shared: AbpcStore | null = null;
export const abpcStore = () => (shared ??= new AbpcStore());
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
