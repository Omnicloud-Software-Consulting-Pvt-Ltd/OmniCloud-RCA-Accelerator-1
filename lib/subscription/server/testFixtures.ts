import type Stripe from "stripe";

/** Test helper: a minimal Stripe subscription with the fields the app reads. */
export function fakeSubscription(
  over: Partial<{
    id: string;
    customer: string;
    status: Stripe.Subscription.Status;
    items: { lookup: string | null; quantity?: number; periodEnd?: number }[];
    trialEnd: number | null;
    cancelAtPeriodEnd: boolean;
    canceledAt: number | null;
    companyId: string;
  }> = {},
): Stripe.Subscription {
  const items = over.items ?? [{ lookup: "bundle_monthly", periodEnd: 1_800_000_000 }];
  return {
    id: over.id ?? "sub_123",
    customer: over.customer ?? "cus_123",
    status: over.status ?? "active",
    trial_end: over.trialEnd ?? null,
    cancel_at_period_end: over.cancelAtPeriodEnd ?? false,
    canceled_at: over.canceledAt ?? null,
    metadata: over.companyId ? { company_id: over.companyId } : {},
    items: {
      data: items.map((i, n) => ({ id: `si_${n}`, quantity: i.quantity ?? 1, current_period_end: i.periodEnd ?? 1_800_000_000, price: { id: `price_${n}`, lookup_key: i.lookup } })),
    },
  } as unknown as Stripe.Subscription;
}

/** Test helper: just enough of the Stripe client for billing.ts, backed by in-memory subscriptions. */
export function fakeStripe(subs: Map<string, Stripe.Subscription>) {
  let customers = 0;
  const created: { id: string; idempotencyKey?: string }[] = [];
  const client = {
    subscriptions: {
      retrieve: async (id: string) => {
        const s = subs.get(id);
        if (!s) throw new Error(`No such subscription: ${id}`);
        return s;
      },
    },
    customers: {
      create: async (_params: unknown, opts?: { idempotencyKey?: string }) => {
        const prior = created.find((c) => opts?.idempotencyKey && c.idempotencyKey === opts.idempotencyKey);
        if (prior) return { id: prior.id };
        const c = { id: `cus_fake_${++customers}`, idempotencyKey: opts?.idempotencyKey };
        created.push(c);
        return { id: c.id };
      },
    },
  };
  return { stripe: client as unknown as Stripe, created };
}
