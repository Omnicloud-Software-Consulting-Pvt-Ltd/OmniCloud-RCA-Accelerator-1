import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureRlmAppUsage, hasRlmAppUsage, type AppUsageApi } from "./appUsage";

function fake(opts: { rows?: Record<string, unknown>[]; noObject?: boolean; values?: string[]; createError?: string }) {
  const created: Record<string, unknown>[] = [];
  const api: AppUsageApi = {
    describe: async () => (opts.noObject ? null : { fields: [{ name: "RecordId", createable: true }, { name: "AppUsageType", createable: true, picklistValues: (opts.values ?? ["RevenueLifecycleManagement", "SubscriptionManagement"]).map(value => ({ value, active: true })) }] }),
    query: async soql => { assert.match(soql, /FROM AppUsageAssignment WHERE RecordId = '801X'/); return opts.rows ?? []; },
    create: async (_s, f) => { if (opts.createError) return { id: null, error: opts.createError }; created.push(f); return { id: "0j8NEW", error: null }; },
  };
  return { api, created };
}

test("p15: an order with no RLM usage assignment gets one (RecordId + RevenueLifecycleManagement)", async () => {
  const { api, created } = fake({});
  assert.equal(await hasRlmAppUsage(api, "801X"), false);
  assert.deepEqual(await ensureRlmAppUsage(api, "801X"), { status: "created", id: "0j8NEW", usageType: "RevenueLifecycleManagement" });
  assert.deepEqual(created, [{ RecordId: "801X", AppUsageType: "RevenueLifecycleManagement" }]);
});

test("p14: an existing RLM / Subscription assignment is kept, nothing created; other usage types don't count", async () => {
  for (const t of ["RevenueLifecycleManagement", "SubscriptionManagement"]) {
    const { api, created } = fake({ rows: [{ Id: "0j8OLD", AppUsageType: t }] });
    assert.equal((await ensureRlmAppUsage(api, "801X")).status, "exists");
    assert.equal(created.length, 0);
  }
  const other = fake({ rows: [{ Id: "0j8X", AppUsageType: "CommerceOrder" }] });
  assert.equal(await hasRlmAppUsage(other.api, "801X"), false);
  assert.equal((await ensureRlmAppUsage(other.api, "801X")).status, "created");
});

test("orgs without the object or the usage type are left alone; a Salesforce refusal is reported, never thrown", async () => {
  assert.equal(await hasRlmAppUsage(fake({ noObject: true }).api, "801X"), null);
  assert.equal((await ensureRlmAppUsage(fake({ noObject: true }).api, "801X")).status, "unsupported");
  assert.equal((await ensureRlmAppUsage(fake({ values: ["CommerceOrder"] }).api, "801X")).status, "unsupported");
  assert.deepEqual(await ensureRlmAppUsage(fake({ createError: "INSUFFICIENT_ACCESS" }).api, "801X"), { status: "failed", error: "INSUFFICIENT_ACCESS" });
});
