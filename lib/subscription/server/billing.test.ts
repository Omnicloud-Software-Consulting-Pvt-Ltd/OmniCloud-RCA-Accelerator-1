import { test } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import { snapshotOf } from "./billing";
import { fakeSubscription } from "./testFixtures";
import { subscriptionIdOf } from "@/app/api/stripe/webhook/route";

test("a subscription snapshot takes the plan from the plan item and counts extra seats", () => {
  const snap = snapshotOf(
    fakeSubscription({
      items: [{ lookup: "extra_seat_yearly", quantity: 3 }, { lookup: "rca_yearly", periodEnd: 1_900_000_000 }],
      trialEnd: 1_700_000_000,
      companyId: "c-1",
    }),
  );
  assert.equal(snap.plan, "rca_yearly");
  assert.equal(snap.extraSeats, 3);
  assert.equal(snap.currentPeriodEnd?.getTime(), 1_900_000_000_000);
  assert.equal(snap.trialEnd?.getTime(), 1_700_000_000_000);
  assert.equal(snap.companyIdFromMetadata, "c-1");
  assert.equal(snap.stripeCustomerId, "cus_123");
});

test("the webhook finds the subscription in each event type it handles, and ignores the rest", () => {
  const ev = (type: string, object: Record<string, unknown>) => ({ id: "evt_1", type, data: { object } }) as unknown as Stripe.Event;
  assert.equal(subscriptionIdOf(ev("checkout.session.completed", { mode: "subscription", subscription: "sub_a" })), "sub_a");
  assert.equal(subscriptionIdOf(ev("checkout.session.completed", { mode: "payment", subscription: null })), null);
  assert.equal(subscriptionIdOf(ev("customer.subscription.updated", { id: "sub_b" })), "sub_b");
  assert.equal(subscriptionIdOf(ev("customer.subscription.deleted", { id: "sub_c" })), "sub_c");
  assert.equal(subscriptionIdOf(ev("invoice.paid", { parent: { subscription_details: { subscription: "sub_d" } } })), "sub_d");
  assert.equal(subscriptionIdOf(ev("invoice.payment_failed", { parent: { subscription_details: { subscription: { id: "sub_e" } } } })), "sub_e");
  assert.equal(subscriptionIdOf(ev("invoice.paid", { parent: null })), null);
  assert.equal(subscriptionIdOf(ev("customer.created", { id: "cus_1" })), null);
});
