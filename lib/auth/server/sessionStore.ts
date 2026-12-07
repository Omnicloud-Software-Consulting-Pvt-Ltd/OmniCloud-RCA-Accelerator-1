import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { getPool } from "@/lib/db/pool";
import { isPlanKey, type PlanKey } from "@/lib/subscription/plans";

/**
 * Server-side app sessions, keyed by the session ID in the cookie.
 *
 * With DATABASE_URL set (always in production, see config.ts) sessions live in Postgres (`app_sessions`), so they
 * survive restarts and work across several server instances. Without it (local development only) they fall back to
 * an in-memory map, where a restart signs everyone out.
 */

export interface AppSessionRecord {
  id: string;
  /** Cognito `sub` (or a fixed id in dev-bypass mode). */
  userSub: string;
  email: string;
  name?: string;
  provider: "cognito" | "dev";
  /** The signed-in user's row in `users`, and the company they're working in. Unset without a database. */
  userId?: string;
  companyId?: string;
  /** The plan picked on the website before sign-up, kept until Stripe Checkout completes. */
  pendingPlan?: PlanKey;
  createdAt: number;
  lastSeenAt: number;
}

type SessionChanges = Partial<Pick<AppSessionRecord, "pendingPlan" | "lastSeenAt">>;

export interface SessionStore {
  create(record: AppSessionRecord): Promise<void>;
  get(id: string): Promise<AppSessionRecord | null>;
  /** A key present in `changes` with value undefined clears that field. */
  update(id: string, changes: SessionChanges): Promise<void>;
  delete(id: string): Promise<void>;
}

/**
 * The cookie's sealed expiry is what enforces the 8-hour idle limit. Records are pruned after a longer period without
 * being read, only so storage can't grow without bound.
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

  async update(id: string, changes: SessionChanges) {
    const r = this.records.get(id);
    if (r) this.records.set(id, { ...r, ...changes });
  }

  async delete(id: string) {
    this.records.delete(id);
  }
}

/** Only the SHA-256 of the session ID is stored, so the table's contents can't be replayed as cookies. */
export const hashSessionId = (id: string) => createHash("sha256").update(id).digest("hex");

/** last_seen_at is only written when it's at least this stale, so every request isn't a database write. */
const TOUCH_AFTER_MS = 60 * 1000;

interface SessionRow {
  user_sub: string;
  email: string;
  name: string | null;
  provider: "cognito" | "dev";
  user_id: string | null;
  company_id: string | null;
  pending_plan: string | null;
  created_at: Date;
  last_seen_at: Date;
}

export class PgSessionStore implements SessionStore {
  constructor(private readonly pool: Pool) {}

  async create(r: AppSessionRecord) {
    await this.pool.query("DELETE FROM app_sessions WHERE last_seen_at < $1", [new Date(r.createdAt - PRUNE_AFTER_MS)]);
    await this.pool.query(
      `INSERT INTO app_sessions (id_hash, user_id, company_id, user_sub, email, name, provider, pending_plan, created_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [hashSessionId(r.id), r.userId ?? null, r.companyId ?? null, r.userSub, r.email, r.name ?? null, r.provider, r.pendingPlan ?? null, new Date(r.createdAt), new Date(r.lastSeenAt)],
    );
  }

  async get(id: string): Promise<AppSessionRecord | null> {
    const { rows } = await this.pool.query<SessionRow>(
      "SELECT user_sub, email, name, provider, user_id, company_id, pending_plan, created_at, last_seen_at FROM app_sessions WHERE id_hash = $1",
      [hashSessionId(id)],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id,
      userSub: row.user_sub,
      email: row.email,
      name: row.name ?? undefined,
      provider: row.provider,
      userId: row.user_id ?? undefined,
      companyId: row.company_id ?? undefined,
      pendingPlan: isPlanKey(row.pending_plan) ? row.pending_plan : undefined,
      createdAt: row.created_at.getTime(),
      lastSeenAt: row.last_seen_at.getTime(),
    };
  }

  async update(id: string, changes: SessionChanges) {
    const idHash = hashSessionId(id);
    if ("pendingPlan" in changes) {
      await this.pool.query("UPDATE app_sessions SET pending_plan = $2 WHERE id_hash = $1", [idHash, changes.pendingPlan ?? null]);
    }
    if (changes.lastSeenAt !== undefined) {
      const seen = new Date(changes.lastSeenAt);
      await this.pool.query("UPDATE app_sessions SET last_seen_at = $2 WHERE id_hash = $1 AND last_seen_at < $3", [idHash, seen, new Date(changes.lastSeenAt - TOUCH_AFTER_MS)]);
    }
  }

  async delete(id: string) {
    await this.pool.query("DELETE FROM app_sessions WHERE id_hash = $1", [hashSessionId(id)]);
  }
}

declare global {
  var __rcaAppSessions: Map<string, AppSessionRecord> | undefined;
}

/** Postgres when DATABASE_URL is set; otherwise one in-memory map per process (kept on globalThis across hot reloads). */
export function getSessionStore(): SessionStore {
  const pool = getPool();
  if (pool) return new PgSessionStore(pool);
  globalThis.__rcaAppSessions ??= new Map();
  return new MemorySessionStore(globalThis.__rcaAppSessions);
}
