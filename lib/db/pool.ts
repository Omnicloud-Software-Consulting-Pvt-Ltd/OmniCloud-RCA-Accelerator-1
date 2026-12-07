import { Pool, type PoolClient } from "pg";

/**
 * The Postgres connection pool, server side only. DATABASE_URL comes from the environment (.env.local locally,
 * Secrets Manager in AWS):
 *
 *   local  postgres://rca_app:<password>@localhost:5432/rca_accelerator
 *   RDS    postgres://<user>:<password>@<endpoint>:5432/rca_accelerator?sslmode=verify-full&sslrootcert=/path/global-bundle.pem
 *
 * (RDS: download AWS's global-bundle.pem certificate bundle and point sslrootcert at it, so the connection is
 * encrypted and the server's certificate is checked.)
 */

export function databaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  const url = env.DATABASE_URL?.trim();
  return url ? url : null;
}

declare global {
  var __rcaDbPool: Pool | undefined;
}

/** One pool per server process (kept on globalThis so development hot reloads don't open new pools). Null if DATABASE_URL isn't set. */
export function getPool(): Pool | null {
  const url = databaseUrl();
  if (!url) return null;
  if (!globalThis.__rcaDbPool) {
    const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX) || 10, idleTimeoutMillis: 30_000 });
    // An idle client losing its connection (e.g. a database restart) must not crash the server.
    pool.on("error", (err) => console.error("[db] idle client error", { message: err.message }));
    globalThis.__rcaDbPool = pool;
  }
  return globalThis.__rcaDbPool;
}

export function requirePool(): Pool {
  const pool = getPool();
  if (!pool) throw new Error("DATABASE_URL is not set.");
  return pool;
}

/** Runs `fn` in a transaction: commits if it resolves, rolls back if it throws. */
export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
