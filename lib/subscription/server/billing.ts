import type Stripe from "stripe";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "@/lib/db/pool";
import { isPlanKey } from "../plans";

/**
 * The app's copy of each company's Stripe billing state.
 *
 * Stripe is the source of truth. Whenever anything changes (a webhook, or the customer landing on the success page),
 * the app fetches the subscription's CURRENT state from Stripe and saves that, rather than trusting the event's own
 * snapshot. Stripe doesn't guarantee event order, so "fetch latest, then save" can't be overtaken by an older event.
 */

type Db = Pool | PoolClient;

/** Subscription statuses that mean "this company already has a plan": no second checkout, send them to the portal. */
export const LIVE_STATUSES = new Set<Stripe.Subscription.Status>(["active", "trialing", "past_due", "unpaid", "paused"]);

export interface SubscriptionSnapshot {
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  plan: string;
  status: Stripe.Subscription.Status;
  extraSeats: number;
  trialEnd: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  companyIdFromMetadata: string | null;
}

const fromUnix = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);

/** The fields the app stores, read from a Stripe subscription. The plan is the item whose price lookup key is a plan key. */
export function snapshotOf(sub: Stripe.Subscription): SubscriptionSnapshot {
  const items = sub.items.data;
  const planItem = items.find((i) => isPlanKey(i.price.lookup_key)) ?? items[0];
  const seats = items.filter((i) => i.price.lookup_key?.startsWith("extra_seat_")).reduce((n, i) => n + (i.quantity ?? 0), 0);
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  return {
    stripeSubscriptionId: sub.id,
    stripeCustomerId: customer,
    plan: planItem?.price.lookup_key ?? planItem?.price.id ?? "unknown",
    status: sub.status,
    extraSeats: seats,
    trialEnd: fromUnix(sub.trial_end),
    currentPeriodEnd: fromUnix(planItem?.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    canceledAt: fromUnix(sub.canceled_at),
    companyIdFromMetadata: sub.metadata?.company_id || null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which company a subscription belongs to: the company_id put in its metadata at checkout, else the company with that Stripe customer. */
export async function companyForSubscription(db: Db, snap: SubscriptionSnapshot): Promise<string | null> {
  if (snap.companyIdFromMetadata && UUID.test(snap.companyIdFromMetadata)) {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM companies WHERE id = $1", [snap.companyIdFromMetadata]);
    if (rows[0]) return rows[0].id;
  }
  const { rows } = await db.query<{ id: string }>("SELECT id FROM companies WHERE stripe_customer_id = $1", [snap.stripeCustomerId]);
  return rows[0]?.id ?? null;
}

/** Inserts or updates the company's row for this subscription, and records the Stripe customer on the company if it has none yet. */
export async function saveSubscription(db: Db, companyId: string, snap: SubscriptionSnapshot): Promise<void> {
  await db.query(
    `INSERT INTO subscriptions (company_id, stripe_subscription_id, plan, status, extra_seats, trial_end, current_period_end, cancel_at_period_end, canceled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET
       plan = EXCLUDED.plan, status = EXCLUDED.status, extra_seats = EXCLUDED.extra_seats, trial_end = EXCLUDED.trial_end,
       current_period_end = EXCLUDED.current_period_end, cancel_at_period_end = EXCLUDED.cancel_at_period_end,
       canceled_at = EXCLUDED.canceled_at, updated_at = now()`,
    [companyId, snap.stripeSubscriptionId, snap.plan, snap.status, snap.extraSeats, snap.trialEnd, snap.currentPeriodEnd, snap.cancelAtPeriodEnd, snap.canceledAt],
  );
  const { rowCount } = await db.query("UPDATE companies SET stripe_customer_id = $2, updated_at = now() WHERE id = $1 AND stripe_customer_id IS NULL", [companyId, snap.stripeCustomerId]);
  if (!rowCount) {
    const { rows } = await db.query<{ stripe_customer_id: string | null }>("SELECT stripe_customer_id FROM companies WHERE id = $1", [companyId]);
    if (rows[0]?.stripe_customer_id && rows[0].stripe_customer_id !== snap.stripeCustomerId) {
      console.warn("[billing] subscription's Stripe customer differs from the company's", { companyId, subscription: snap.stripeSubscriptionId });
    }
  }
}

export type SyncResult = "saved" | "duplicate-event" | "no-company";

/**
 * Fetches the subscription's current state from Stripe and saves it. With an event ID, the event is recorded in the
 * same transaction, so a redelivered event is skipped and a failed save is retried by Stripe.
 */
export async function syncSubscription(stripe: Stripe, pool: Pool, subscriptionId: string, event?: { id: string; type: string }): Promise<SyncResult> {
  const snap = snapshotOf(await stripe.subscriptions.retrieve(subscriptionId));
  return withTransaction(pool, async (tx) => {
    if (event) {
      const { rowCount } = await tx.query("INSERT INTO stripe_events (id, type) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [event.id, event.type]);
      if (!rowCount) return "duplicate-event";
    }
    const companyId = await companyForSubscription(tx, snap);
    if (!companyId) {
      console.warn("[billing] subscription matches no company; not saved", { subscription: snap.stripeSubscriptionId });
      return "no-company";
    }
    await saveSubscription(tx, companyId, snap);
    return "saved";
  });
}

/** The company's current plan, if it has one Stripe still considers live (see LIVE_STATUSES). */
export async function liveSubscription(db: Db, companyId: string): Promise<{ plan: string; status: string } | null> {
  const { rows } = await db.query<{ plan: string; status: string }>(
    `SELECT plan, status FROM subscriptions WHERE company_id = $1 AND status = ANY($2) ORDER BY updated_at DESC LIMIT 1`,
    [companyId, [...LIVE_STATUSES]],
  );
  return rows[0] ?? null;
}

const LOOKS_LIKE_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * The company's Stripe customer, created on first use and reused for every checkout and the billing portal, so one
 * company = one Stripe customer. The idempotency key makes a retry or a second tab reuse the same customer.
 */
export async function ensureStripeCustomer(stripe: Stripe, pool: Pool, p: { companyId: string; email: string }): Promise<string> {
  const { rows } = await pool.query<{ name: string; stripe_customer_id: string | null }>("SELECT name, stripe_customer_id FROM companies WHERE id = $1", [p.companyId]);
  const company = rows[0];
  if (!company) throw new Error(`Company ${p.companyId} not found.`);
  if (company.stripe_customer_id) return company.stripe_customer_id;

  const customer = await stripe.customers.create(
    { name: company.name, email: LOOKS_LIKE_EMAIL.test(p.email) ? p.email : undefined, metadata: { company_id: p.companyId } },
    { idempotencyKey: `company-customer-${p.companyId}` },
  );
  const { rows: updated } = await pool.query<{ stripe_customer_id: string }>(
    "UPDATE companies SET stripe_customer_id = COALESCE(stripe_customer_id, $2), updated_at = now() WHERE id = $1 RETURNING stripe_customer_id",
    [p.companyId, customer.id],
  );
  return updated[0].stripe_customer_id;
}
