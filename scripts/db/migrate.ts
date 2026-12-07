/**
 * npm run db:migrate — applies pending database migrations (db/migrations/*.sql) to DATABASE_URL.
 * Reads .env.local / .env the same way Next.js does, so locally no extra setup is needed. In AWS, run it as a deploy
 * step before the new version starts serving.
 */
import { loadEnvConfig } from "@next/env";
import { Pool } from "pg";
import { migrate, readMigrations } from "../../lib/db/migrate";
import { databaseUrl } from "../../lib/db/pool";

loadEnvConfig(process.cwd());

async function main() {
  const url = databaseUrl();
  if (!url) {
    console.error("DATABASE_URL is not set (add it to .env.local, see .env.example).");
    process.exit(1);
  }
  const pool = new Pool({ connectionString: url, max: 2 });
  try {
    const result = await migrate(pool, await readMigrations());
    console.log(result.applied.length ? `Applied: ${result.applied.join(", ")}` : "Database is up to date.");
    if (result.changedAfterApply.length) {
      console.warn(`WARNING: these migrations changed after they were applied and were NOT re-run: ${result.changedAfterApply.join(", ")}.\nAdd a new migration file instead of editing an applied one.`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
