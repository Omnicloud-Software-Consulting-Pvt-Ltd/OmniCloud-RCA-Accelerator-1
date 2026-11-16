import type { PlanKey } from "@/lib/subscription/plans";

/**
 * Server-side app sessions, keyed by the session ID in the cookie.
 *
 * INTERIM: this is an in-memory store, because the app has no database yet. It works for local development and a
 * single server instance; a restart signs everyone out (they sign straight back in if their Cognito session is still
 * open). It is replaced by an RDS-backed implementation of the same interface in Phase 1, which is why the interface
 * is async.
 */

export interface AppSessionRecord {
  id: string;
  /** Cognito `sub` (or a fixed id in dev-bypass mode). */
  userSub: string;
  email: string;
  name?: string;
  provider: "cognito" | "dev";
  /** The plan picked on the website before sign-up, kept until Stripe Checkout exists to use it. */
  pendingPlan?: PlanKey;
  createdAt: number;
  lastSeenAt: number;
}

export interface SessionStore {
  create(record: AppSessionRecord): Promise<void>;
  get(id: string): Promise<AppSessionRecord | null>;
  update(id: string, changes: Partial<Pick<AppSessionRecord, "pendingPlan" | "lastSeenAt">>): Promise<void>;
  delete(id: string): Promise<void>;
}

/**
 * The cookie's sealed expiry is what enforces the 8-hour idle limit. Records here are pruned after a longer period
 * without being read, only so the map can't grow without bound.
 */
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

export class MemorySessionStore implements SessionStore {
  constructor(private readonly records = new Map<string, AppSessionRecord>()) {}

  private prune(now: number) {
    for (const [id, r] of this.records) if (now - r.lastSeenAt > PRUNE_AFTER_MS) this.records.delete(id);
  }

  async create(record: AppSessionRecord) {
    this.prune(record.createdAt);
    this.records.set(record.id, { ...record });
  }

  async get(id: string) {
    const r = this.records.get(id);
    return r ? { ...r } : null;
  }

  async update(id: string, changes: Partial<Pick<AppSessionRecord, "pendingPlan" | "lastSeenAt">>) {
    const r = this.records.get(id);
    if (r) this.records.set(id, { ...r, ...changes });
  }

  async delete(id: string) {
    this.records.delete(id);
  }
}

declare global {
  var __rcaAppSessions: Map<string, AppSessionRecord> | undefined;
}

/** One store per server process (kept on globalThis so development hot reloads don't sign everyone out). */
export function getSessionStore(): SessionStore {
  globalThis.__rcaAppSessions ??= new Map();
  return new MemorySessionStore(globalThis.__rcaAppSessions);
}
