import fs from "node:fs/promises";
import path from "node:path";
import type { ManualDiscountSettings } from "../settings";

/**
 * The Manual Discount card's saved work, per Salesforce org: the prompt, the saved settings, and what was last created in
 * Salesforce from the app. One JSON file per org under MANUAL_DISCOUNT_DATA_DIR (default <app>/.data/manual-discount),
 * written atomically and serialized per org — the same approach as the other pricing cards.
 */
export interface ManualDeployment { apiName: string; label: string; versionNumber: number; settings: ManualDiscountSettings; at: string; by: string | null }
export interface ManualData {
  version: 1;
  orgId: string;
  prompt: string;
  settings: ManualDiscountSettings | null;
  updatedAt: string | null;
  deployed: ManualDeployment | null;
  history: ManualDeployment[];
  /** API names of procedures this card created, so a new version never overwrites a procedure made elsewhere. */
  ownedApiNames: string[];
}

export class ManualStore {
  private queue = new Map<string, Promise<unknown>>();
  constructor(readonly dir: string = process.env.MANUAL_DISCOUNT_DATA_DIR || path.join(process.cwd(), ".data", "manual-discount")) {}

  private file(orgId: string) {
    if (!/^[a-zA-Z0-9]{15,18}$/.test(orgId)) throw new Error("Invalid Salesforce org Id for pricing storage.");
    return path.join(this.dir, `${orgId.slice(0, 15)}.json`);
  }

  async load(orgId: string): Promise<ManualData> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(orgId), "utf8")) as ManualData;
      if (raw?.version === 1) return { ...raw, prompt: raw.prompt ?? "", settings: raw.settings ?? null, deployed: raw.deployed ?? null, history: raw.history ?? [], ownedApiNames: raw.ownedApiNames ?? [] };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Manual discount storage couldn't be read (${(e as Error).message}).`);
    }
    return { version: 1, orgId, prompt: "", settings: null, updatedAt: null, deployed: null, history: [], ownedApiNames: [] };
  }

  /** Read-modify-write, serialized per org and written atomically. If `fn` throws, nothing is written. */
  async update<T>(orgId: string, fn: (d: ManualData) => T): Promise<T> {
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

let store: ManualStore | null = null;
export const manualStore = () => (store ??= new ManualStore());
