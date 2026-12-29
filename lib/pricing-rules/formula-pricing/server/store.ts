import fs from "node:fs/promises";
import path from "node:path";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { OrgJsonFile } from "@/lib/salesforce/orgFileStore";
import type { FormulaRule } from "../design";

/**
 * Formula pricing data per Salesforce org, stored IN that org as a Salesforce File (see lib/salesforce/orgFileStore.ts):
 * the draft formulas, the formula-only procedure's deployments, and the combined (default + formulas) procedures.
 * Durable wherever the app is hosted and isolated per org. Data saved by earlier app versions in a local JSON file
 * (.data/formula-pricing/<orgId>.json) is migrated into the org once, on first read; the local file is never written again.
 */
export interface FormulaDeployment { versionNumber: number; rules: FormulaRule[]; at: string; by: string | null }

/** A combined procedure: the org's default pricing procedure + formula groups, routed to by the Quote selector. */
export interface CombinedDeployment {
  apiName: string;
  label: string;
  versionNumber: number;
  rules: FormulaRule[];
  /** The default procedure version it was copied from — a change there means the combined one must be rebuilt. */
  base: { apiName: string; versionId: string; versionNumber: number; lastModified: string };
  at: string;
  by: string | null;
}

/**
 * Taken BEFORE the canonical combined procedure is changed: enough to roll back (the previous version itself stays in
 * Salesforce, inactive, with all its steps) and to audit what changed.
 */
export interface RollbackSnapshot {
  at: string;
  by: string | null;
  reason: "update" | "rollback";
  procedure: string;
  /** The version that was active before the change (null = the procedure didn't exist yet). */
  previousActive: { versionNumber: number; versionId: string } | null;
  /** The formulas that version was built from (from the app's records; null if unknown). */
  previousRules: FormulaRule[] | null;
  /** Step names of the previous active version, as read from Salesforce. */
  previousSteps: string[];
  plan: { developerName: string | null; active: boolean; options: { priority: number; procedure: string | null; criteria: string }[] };
  settings: { orchestration: boolean | null; excludeDefault: boolean | null };
}

export interface FormulaData {
  version: 1;
  orgId: string;
  rules: FormulaRule[];
  updatedAt: string | null;
  deployed: FormulaDeployment | null;
  history: FormulaDeployment[];
  combined?: CombinedDeployment[];
  /** Set when the org's file holds data written for another org; that data is ignored. */
  foreignOrgId?: string;
  snapshots?: RollbackSnapshot[];
  /** Last create/update attempt of the canonical procedure, successful or not (shown as the sync status). */
  lastSync?: { at: string; ok: boolean; versionNumber: number | null; message: string; problems: string[] } | null;
}

export interface FormulaStoreContext { client: SalesforceClient; orgId: string }

const empty = (orgId: string): FormulaData => ({ version: 1, orgId, rules: [], updatedAt: null, deployed: null, history: [], combined: [], snapshots: [], lastSync: null });
const sameOrg = (a: string | undefined | null, b: string) => !!a && a.slice(0, 15) === b.slice(0, 15);

/** Data an earlier app version kept on the server's disk (read-only, for the one-time migration). */
async function legacyLocal(orgId: string): Promise<FormulaData | null> {
  if (!/^[a-zA-Z0-9]{15,18}$/.test(orgId)) return null;
  const dir = process.env.FORMULA_PRICING_DATA_DIR || path.join(process.cwd(), ".data", "formula-pricing");
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, `${orgId.slice(0, 15)}.json`), "utf8")) as FormulaData;
    return raw?.version === 1 ? raw : null;
  } catch { return null; }
}

export class FormulaStore {
  private file = new OrgJsonFile<FormulaData>("formula-pricing");
  private queue = new Map<string, Promise<unknown>>();

  private normalize(d: FormulaData, orgId: string): FormulaData {
    return { ...empty(orgId), ...d, orgId, rules: d.rules ?? [], history: d.history ?? [], deployed: d.deployed ?? null, combined: d.combined ?? [], snapshots: d.snapshots ?? [], lastSync: d.lastSync ?? null };
  }

  /**
   * Data written for a DIFFERENT org (e.g. a file copied into a sandbox by a refresh) is never loaded or deployed: the
   * org starts empty and the first save replaces it.
   */
  async load(ctx: FormulaStoreContext): Promise<FormulaData> {
    const snap = await this.file.read(ctx.client);
    if (snap.data) return sameOrg(snap.data.orgId, ctx.orgId) ? this.normalize(snap.data, ctx.orgId) : { ...empty(ctx.orgId), foreignOrgId: snap.data.orgId ?? "unknown" } as FormulaData;
    const legacy = await legacyLocal(ctx.orgId);
    if (!legacy) return empty(ctx.orgId);
    await this.update(ctx, d => { Object.assign(d, this.normalize(legacy, ctx.orgId)); });
    return this.normalize(legacy, ctx.orgId);
  }

  /** Read-modify-write in the org's file, serialized per org within this server. If `fn` throws, nothing is written. */
  async update<T>(ctx: FormulaStoreContext, fn: (d: FormulaData) => T): Promise<T> {
    const prev = this.queue.get(ctx.orgId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(async () => {
      const { result } = await this.file.update(ctx.client, () => empty(ctx.orgId), d => {
        // Another org's data is replaced, never merged.
        if (!sameOrg(d.orgId, ctx.orgId)) { for (const k of Object.keys(d)) delete (d as unknown as Record<string, unknown>)[k]; Object.assign(d, empty(ctx.orgId)); }
        const n = this.normalize(d, ctx.orgId); Object.assign(d, n); return fn(d);
      });
      return result;
    });
    this.queue.set(ctx.orgId, next);
    return next;
  }
}

let store: FormulaStore | null = null;
export const formulaStore = () => (store ??= new FormulaStore());
