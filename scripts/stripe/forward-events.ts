/**
 * npm run stripe:forward — LOCAL DEVELOPMENT ONLY. Delivers the Stripe sandbox's events to this app's webhook on
 * your machine, as Stripe would to a deployed app (a stand-in for `stripe listen`, for machines where the Stripe CLI
 * can't run).
 *
 * It polls Stripe's Events API every few seconds, signs each new event with STRIPE_WEBHOOK_SECRET exactly as Stripe
 * does, and POSTs it to the webhook, so the real signature check and handler run. In production Stripe sends events
 * itself; this script is never used there.
 *
 *   npm run stripe:forward                          new events from now on, to http://localhost:3000
 *   npm run stripe:forward -- --port 3001           a different local port
 *   npm run stripe:forward -- --replay-minutes 60   also re-send the last hour's events first
 *
 * STRIPE_WEBHOOK_SECRET can be any value starting with whsec_ locally, as long as the app uses the same one.
 */
import { loadEnvConfig } from "@next/env";
import Stripe from "stripe";

loadEnvConfig(process.cwd());

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const POLL_MS = 3000;

async function main() {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!key?.startsWith("sk_test_")) throw new Error("STRIPE_SECRET_KEY must be a sandbox / test-mode key (sk_test_...). This script is for local development only.");
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set.");

  const port = Number(arg("port") ?? 3000);
  const target = `http://localhost:${port}/api/stripe/webhook`;
  const stripe = new Stripe(key);
  const seen = new Set<string>();
  let since = Math.floor(Date.now() / 1000) - Number(arg("replay-minutes") ?? 0) * 60;

  console.log(`Forwarding Stripe sandbox events to ${target} (Ctrl+C to stop)`);
  for (;;) {
    try {
      const fresh: Stripe.Event[] = [];
      for await (const ev of stripe.events.list({ created: { gte: since }, limit: 100 })) if (!seen.has(ev.id)) fresh.push(ev);
      fresh.sort((a, b) => a.created - b.created);

      for (const ev of fresh) {
        const payload = JSON.stringify(ev);
        const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
        const res = await fetch(target, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": header }, body: payload });
        const body = await res.text();
        console.log(`${new Date().toLocaleTimeString()}  ${res.status}  ${ev.type.padEnd(36)} ${ev.id}  ${body.slice(0, 120)}`);
        if (res.status >= 500) continue; // like Stripe: try again on the next poll
        seen.add(ev.id);
        since = Math.max(since, ev.created);
      }
    } catch (err) {
      console.error(`${new Date().toLocaleTimeString()}  forward error: ${err instanceof Error ? err.message : err}`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
