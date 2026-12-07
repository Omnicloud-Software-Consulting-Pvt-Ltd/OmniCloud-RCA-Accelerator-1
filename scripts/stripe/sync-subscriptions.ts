/**
 * npm run stripe:sync — copies every Stripe subscription that belongs to a company into the `subscriptions` table.
 *
 * The webhook keeps the table up to date; this is the safety net: run it after the webhook was down or misconfigured,
 * or once when first connecting an environment, to catch anything missed. Safe to run any time (it only saves
 * Stripe's current state). Subscriptions that match no company are listed and skipped.
 */
import { loadEnvConfig } from "@next/env";
import Stripe from "stripe";
import { Pool } from "pg";
import { databaseUrl } from "../../lib/db/pool";
import { syncSubscription } from "../../lib/subscription/server/billing";

loadEnvConfig(process.cwd());

async function main() {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  const url = databaseUrl();
  if (!key || !url) {
    console.error("STRIPE_SECRET_KEY and DATABASE_URL must both be set (see .env.example).");
    process.exit(1);
  }
  const stripe = new Stripe(key);
  const pool = new Pool({ connectionString: url, max: 2 });
  const counts: Record<string, number> = {};
  try {
    for await (const sub of stripe.subscriptions.list({ status: "all", limit: 100 })) {
      const result = await syncSubscription(stripe, pool, sub.id);
      counts[result] = (counts[result] ?? 0) + 1;
      if (result === "no-company") console.log(`  skipped ${sub.id} (${sub.status}): no matching company`);
    }
    console.log(`Done: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") || "no subscriptions in Stripe"}.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Sync failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
