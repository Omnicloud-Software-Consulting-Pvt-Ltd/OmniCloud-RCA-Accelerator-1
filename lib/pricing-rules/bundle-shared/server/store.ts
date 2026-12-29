import fs from "node:fs/promises";
import path from "node:path";
import type { BundleLevelAdjustment, ComponentAdjustment } from "../bundle";

/**
 * The Reusable Bundle Based Pricing card's saved work, per Salesforce org: each bundle's prompt and component adjustments,
 * and what was created in Salesforce from the app. One JSON file per org under BUNDLE_SHARED_DATA_DIR (default
 * <app>/.data/bundle-shared), written atomically and serialized per org — the same approach as the other pricing cards.
 */
export interface BundleCreation {
  at: string; by: string | null; scheduleId: string; rowIds: string[]; endedRowIds: string[]; adjustments: ComponentAdjustment[];
  /** The whole-bundle adjustment created in Salesforce (null/absent = none). */
  bundleLevel?: BundleLevelAdjustment | null;
  /** Where it was created: "volume" (or absent) = a volume band "1 and above" on the bundle product; "bundle" = a Bundle Based
   *  Adjustment row on the bundle itself (2026-12-08..09 only — Salesforce never applies it; the next Create deletes it). */
  bundleLevelStore?: "volume" | "bundle";
}
export interface BundleRecord {
  bundleId: string;
  bundleName: string;
  prompt: string;
  adjustments: ComponentAdjustment[];
  /** Adjustment on the bundle line itself (a volume rule on the bundle product). Absent in data saved before it existed. */
  bundleLevel?: BundleLevelAdjustment | null;
  updatedAt: string;
  created: BundleCreation | null;
}
export interface BundleSharedData { version: 1; orgId: string; bundles: BundleRecord[]; procedureVersions: { versionNumber: number; at: string; by: string | null }[] }

export class BundleSharedStore {
  private queue = new Map<string, Promise<unknown>>();
  constructor(readonly dir: string = process.env.BUNDLE_SHARED_DATA_DIR || path.join(process.cwd(), ".data", "bundle-shared")) {}

  private file(orgId: string) {
    if (!/^[a-zA-Z0-9]{15,18}$/.test(orgId)) throw new Error("Invalid Salesforce org Id for pricing storage.");
    return path.join(this.dir, `${orgId.slice(0, 15)}.json`);
  }

  async load(orgId: string): Promise<BundleSharedData> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(orgId), "utf8")) as BundleSharedData;
      if (raw?.version === 1) return { ...raw, bundles: raw.bundles ?? [], procedureVersions: raw.procedureVersions ?? [] };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Bundle pricing storage couldn't be read (${(e as Error).message}).`);
    }
    return { version: 1, orgId, bundles: [], procedureVersions: [] };
  }

  /** Read-modify-write, serialized per org and written atomically. If `fn` throws, nothing is written. */
  async update<T>(orgId: string, fn: (d: BundleSharedData) => T): Promise<T> {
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

let store: BundleSharedStore | null = null;
export const bundleSharedStore = () => (store ??= new BundleSharedStore());
