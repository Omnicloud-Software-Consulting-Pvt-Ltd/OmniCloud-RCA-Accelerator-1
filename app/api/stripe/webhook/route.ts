import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { getPool } from "@/lib/db/pool";
import { getStripe } from "@/lib/stripe/server";
import { syncSubscription } from "@/lib/subscription/server/billing";

/**
 * POST /api/stripe/webhook — Stripe tells the app about payments and subscription changes here.
 *
 * Public (no app session; see proxyRules), so every request must carry a valid Stripe signature made with
 * STRIPE_WEBHOOK_SECRET, checked against the raw body. Answers:
 *   2xx  handled, or an event this app doesn't need
 *   400  bad or missing signature (not from Stripe)
 *   500  couldn't save — Stripe retries with backoff, and the event isn't recorded, so the retry is processed
 *
 * In the Stripe dashboard, send these events: checkout.session.completed, customer.subscription.created,
 * customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed.
 */

/** The subscription an event is about, or null if the event isn't about one. */
export function subscriptionIdOf(event: Stripe.Event): string | null {
  const obj = event.data.object as unknown as Record<string, unknown>;
  const idOf = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null);
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return obj.mode === "subscription" ? idOf(obj.subscription) : null;
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return idOf(obj.id);
    case "invoice.paid":
    case "invoice.payment_failed": {
      const details = (obj.parent as { subscription_details?: { subscription?: unknown } } | null)?.subscription_details;
      return idOf(details?.subscription);
    }
    default:
      return null;
  }
}

export async function POST(req: NextRequest) {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const pool = getPool();
  if (!stripe || !secret || !pool) {
    console.error("[stripe-webhook] not configured", { stripe: !!stripe, webhookSecret: !!secret, database: !!pool });
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing Stripe-Signature header" }, { status: 400 });

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(await req.text(), signature, secret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  const subscriptionId = subscriptionIdOf(event);
  if (!subscriptionId) return NextResponse.json({ received: true, ignored: event.type });

  try {
    const result = await syncSubscription(stripe, pool, subscriptionId, { id: event.id, type: event.type });
    console.info("[stripe-webhook]", { event: event.type, id: event.id, subscription: subscriptionId, result });
    return NextResponse.json({ received: true, result });
  } catch (err) {
    console.error("[stripe-webhook] processing failed; Stripe will retry", { event: event.type, id: event.id, message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
