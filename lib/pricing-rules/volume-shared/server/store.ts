import fs from "node:fs/promises";
import path from "node:path";
import type { TierRow } from "@/lib/pricing-rules/tier-shared/tiers";

/**
 * The Reusable Volume Based Pricing card's saved work, per Salesforce org: each product's prompt, selling models and bands,
 * and what was created in Salesforce from the app. One JSON file per org under VOLUME_SHARED_DATA_DIR (default
 * <app>/.data/volume-shared), written atomically and serialized per org — the same approach as the other pricing cards.
 */
import type { TierSellingModel } from "@/lib/pricing-rules/tier-shared/server/store";
export type { TierSellingModel };
export interface VolumeCreation { at: string; by: string | null; scheduleId: string; tierIds: string[]; endedTierIds: string[]; tiers: TierRow[]; sellingModelIds: string[] }
export interface VolumeProduct {
  productId: string;
  productName: string;
  prompt: string;
  sellingModels: TierSellingModel[];
  tiers: TierRow[];
  updatedAt: string;
  /** Last time the tiers were created in Salesforce from the app. */
  created: VolumeCreation | null;
}
export interface VolumeSharedData {
  version: 1;
  orgId: string;
  products: VolumeProduct[];
  /** Versions of the reusable procedure created from this card. */
  procedureVersions: { versionNumber: number; at: string; by: string | null }[];
}

export class VolumeSharedStore {
  private queue = new Map<string, Promise<unknown>>();
  constructor(readonly dir: string = process.env.VOLUME_SHARED_DATA_DIR || path.join(process.cwd(), ".data", "volume-shared")) {}

  private file(orgId: string) {
    if (!/^[a-zA-Z0-9]{15,18}$/.test(orgId)) throw new Error("Invalid Salesforce org Id for pricing storage.");
    return path.join(this.dir, `${orgId.slice(0, 15)}.json`);
  }

  async load(orgId: string): Promise<VolumeSharedData> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(orgId), "utf8")) as VolumeSharedData;
      if (raw?.version === 1) return { ...raw, products: raw.products ?? [], procedureVersions: raw.procedureVersions ?? [] };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Volume pricing storage couldn't be read (${(e as Error).message}).`);
    }
    return { version: 1, orgId, products: [], procedureVersions: [] };
  }

  /** Read-modify-write, serialized per org and written atomically. If `fn` throws, nothing is written. */
  async update<T>(orgId: string, fn: (d: VolumeSharedData) => T): Promise<T> {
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

let store: VolumeSharedStore | null = null;
export const volumeSharedStore = () => (store ??= new VolumeSharedStore());
