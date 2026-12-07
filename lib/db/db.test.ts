import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadEnvConfig } from "@next/env";
import { Pool } from "pg";
import { defaultCompanyName, ensureAccount } from "@/lib/accounts/server/accounts";
import { PgSessionStore, hashSessionId } from "@/lib/auth/server/sessionStore";
import { ensureStripeCustomer, liveSubscription, syncSubscription } from "@/lib/subscription/server/billing";
import { fakeStripe, fakeSubscription } from "@/lib/subscription/server/testFixtures";
import { migrate, readMigrations } from "./migrate";

/**
 * Database tests. They run against TEST_DATABASE_URL — a separate, throwaway database whose schema is WIPED at the
 * start — and are skipped when it isn't set. Never point it at a database whose data matters.
 */
loadEnvConfig(process.cwd());
const TEST_DB = process.env.TEST_DATABASE_URL?.trim();

test("a new company is named after a work email's domain, or the person for a personal mailbox", () => {
  assert.equal(defaultCompanyName({ email: "jane@acme.co.uk", name: "Jane" }), "acme.co.uk");
  assert.equal(defaultCompanyName({ email: "jane@Gmail.com", name: "Jane Doe" }), "Jane Doe's company");
  assert.equal(defaultCompanyName({ email: "jdoe@outlook.com" }), "jdoe's company");
});

describe("with a database", { skip: TEST_DB ? false : "TEST_DATABASE_URL is not set" }, () => {
  let pool: Pool;

  before(async () => {
    pool = new Pool({ connectionString: TEST_DB, max: 5 });
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  });
  after(async () => {
    await pool?.end();
  });

  test("migrations apply once, then report the database as up to date", async () => {
    const files = await readMigrations();
    assert.ok(files.length > 0);
    const first = await migrate(pool, files, () => {});
    assert.deepEqual(first.applied, files.map((f) => f.version));
    const second = await migrate(pool, files, () => {});
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.changedAfterApply, []);
  });

  test("an edited, already-applied migration is reported and not re-run", async () => {
    const files = await readMigrations();
    const edited = files.map((f, i) => (i === 0 ? { ...f, checksum: "changed" } : f));
    const result = await migrate(pool, edited, () => {});
    assert.deepEqual(result.applied, []);
    assert.deepEqual(result.changedAfterApply, [files[0].version]);
  });

  test("the first sign-in creates the user and their company with them as Owner; later sign-ins reuse it", async () => {
    const user = { provider: "cognito" as const, userSub: "sub-first-signin", email: "owner@acme.example", name: "Olive Owner" };
    const first = await ensureAccount(pool, user);
    assert.equal(first.newCompany, true);
    assert.equal(first.role, "owner");

    const again = await ensureAccount(pool, { ...user, email: "olive@acme.example" });
    assert.equal(again.newCompany, false);
    assert.equal(again.companyId, first.companyId);
    assert.equal(again.userId, first.userId);

    const { rows } = await pool.query("SELECT c.name, u.email FROM companies c JOIN company_members m ON m.company_id = c.id JOIN users u ON u.id = m.user_id WHERE u.id = $1", [first.userId]);
    assert.deepEqual(rows, [{ name: "acme.example", email: "olive@acme.example" }]);
  });

  test("two first sign-ins at the same moment create one company, not two", async () => {
    const user = { provider: "cognito" as const, userSub: "sub-race", email: "race@beta.example" };
    const results = await Promise.all([ensureAccount(pool, user), ensureAccount(pool, user), ensureAccount(pool, user)]);
    assert.equal(new Set(results.map((r) => r.companyId)).size, 1);
    assert.equal(results.filter((r) => r.newCompany).length, 1);
  });

  test("sessions are stored by hash, read back, updated and deleted", async () => {
    const store = new PgSessionStore(pool);
    const account = await ensureAccount(pool, { provider: "dev", userSub: "dev-local", email: "developer@localhost", name: "Local developer" });
    const now = Date.now();
    const id = "raw-session-id-value";
    await store.create({ id, userSub: "dev-local", email: "developer@localhost", name: "Local developer", provider: "dev", ...account, pendingPlan: "bundle_monthly", createdAt: now, lastSeenAt: now });

    const { rows } = await pool.query<{ id_hash: string }>("SELECT id_hash FROM app_sessions");
    assert.ok(rows.some((r) => r.id_hash === hashSessionId(id)));
    assert.ok(!rows.some((r) => r.id_hash === id), "the raw session ID is never stored");

    const got = await store.get(id);
    assert.equal(got?.companyId, account.companyId);
    assert.equal(got?.userId, account.userId);
    assert.equal(got?.pendingPlan, "bundle_monthly");

    await store.update(id, { pendingPlan: undefined });
    assert.equal((await store.get(id))?.pendingPlan, undefined);

    // last_seen_at is only written once it's at least a minute stale.
    await store.update(id, { lastSeenAt: now + 10_000 });
    assert.equal((await store.get(id))?.lastSeenAt, now);
    await store.update(id, { lastSeenAt: now + 120_000 });
    assert.equal((await store.get(id))?.lastSeenAt, now + 120_000);

    await store.delete(id);
    assert.equal(await store.get(id), null);
  });

  // ── Billing ────────────────────────────────────────────────────────────────

  test("a webhook event saves the subscription; a redelivered event is skipped; later changes update the same row", async () => {
    const account = await ensureAccount(pool, { provider: "cognito", userSub: "sub-billing", email: "pay@gamma.example" });
    const subs = new Map([["sub_live", fakeSubscription({ id: "sub_live", customer: "cus_gamma", companyId: account.companyId })]]);
    const { stripe } = fakeStripe(subs);

    assert.equal(await syncSubscription(stripe, pool, "sub_live", { id: "evt_1", type: "checkout.session.completed" }), "saved");
    assert.equal(await syncSubscription(stripe, pool, "sub_live", { id: "evt_1", type: "checkout.session.completed" }), "duplicate-event");
    assert.deepEqual(await liveSubscription(pool, account.companyId), { plan: "bundle_monthly", status: "active" });

    const { rows: company } = await pool.query("SELECT stripe_customer_id FROM companies WHERE id = $1", [account.companyId]);
    assert.equal(company[0].stripe_customer_id, "cus_gamma", "the company picks up the subscription's Stripe customer");

    subs.set("sub_live", fakeSubscription({ id: "sub_live", customer: "cus_gamma", companyId: account.companyId, status: "canceled", canceledAt: 1_800_000_000 }));
    assert.equal(await syncSubscription(stripe, pool, "sub_live", { id: "evt_2", type: "customer.subscription.deleted" }), "saved");
    assert.equal(await liveSubscription(pool, account.companyId), null, "a canceled plan no longer blocks buying again");
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM subscriptions WHERE stripe_subscription_id = 'sub_live'");
    assert.equal(rows[0].n, 1);
  });

  test("a subscription without company metadata is matched by the company's Stripe customer, or skipped if none matches", async () => {
    const account = await ensureAccount(pool, { provider: "cognito", userSub: "sub-delta", email: "ops@delta.example" });
    await pool.query("UPDATE companies SET stripe_customer_id = 'cus_delta' WHERE id = $1", [account.companyId]);
    const subs = new Map([
      ["sub_delta", fakeSubscription({ id: "sub_delta", customer: "cus_delta", items: [{ lookup: "rcb_yearly" }] })],
      ["sub_orphan", fakeSubscription({ id: "sub_orphan", customer: "cus_nobody" })],
    ]);
    const { stripe } = fakeStripe(subs);
    assert.equal(await syncSubscription(stripe, pool, "sub_delta"), "saved");
    assert.equal((await liveSubscription(pool, account.companyId))?.plan, "rcb_yearly");
    assert.equal(await syncSubscription(stripe, pool, "sub_orphan", { id: "evt_orphan", type: "invoice.paid" }), "no-company");
  });

  test("a company gets one Stripe customer, reused on every later checkout", async () => {
    const account = await ensureAccount(pool, { provider: "cognito", userSub: "sub-epsilon", email: "buyer@epsilon.example" });
    const { stripe, created } = fakeStripe(new Map());
    const first = await ensureStripeCustomer(stripe, pool, { companyId: account.companyId, email: "buyer@epsilon.example" });
    const again = await ensureStripeCustomer(stripe, pool, { companyId: account.companyId, email: "buyer@epsilon.example" });
    const [x, y] = await Promise.all([1, 2].map(() => ensureStripeCustomer(stripe, pool, { companyId: account.companyId, email: "buyer@epsilon.example" })));
    assert.equal(new Set([first, again, x, y]).size, 1);
    assert.equal(created.length, 1);
  });
});
