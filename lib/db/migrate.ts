import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { withTransaction } from "./pool";

/**
 * Applies the SQL files in db/migrations in file-name order (0001_…, 0002_…). Each file runs in its own transaction
 * together with its row in schema_migrations, so a failed file leaves nothing half-applied. An advisory lock stops two
 * deploys migrating at once. A file whose contents changed after it was applied is reported, never re-run.
 */

export const MIGRATIONS_DIR = path.join(process.cwd(), "db", "migrations");
const LOCK_ID = 727_101; // any fixed number, shared by every copy of this runner

export interface MigrationFile {
  version: string;
  sql: string;
  checksum: string;
}

export async function readMigrations(dir = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((n) => /^\d{4}_[a-z0-9_]+\.sql$/.test(n)).sort();
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(path.join(dir, name), "utf8");
      return { version: name.replace(/\.sql$/, ""), sql, checksum: createHash("sha256").update(sql).digest("hex") };
    }),
  );
}

export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
  changedAfterApply: string[];
}

export async function migrate(pool: Pool, files: MigrationFile[], log: (msg: string) => void = console.log): Promise<MigrateResult> {
  const lock = await pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await lock.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version     text        PRIMARY KEY,
      checksum    text        NOT NULL,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await lock.query<{ version: string; checksum: string }>("SELECT version, checksum FROM schema_migrations");
    const done = new Map(rows.map((r) => [r.version, r.checksum]));

    const result: MigrateResult = { applied: [], alreadyApplied: [], changedAfterApply: [] };
    for (const file of files) {
      const prior = done.get(file.version);
      if (prior !== undefined) {
        result.alreadyApplied.push(file.version);
        if (prior !== file.checksum) result.changedAfterApply.push(file.version);
        continue;
      }
      log(`Applying ${file.version} ...`);
      await withTransaction(pool, async (tx) => {
        await tx.query(file.sql);
        await tx.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [file.version, file.checksum]);
      });
      result.applied.push(file.version);
    }
    return result;
  } finally {
    await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => {});
    lock.release();
  }
}
