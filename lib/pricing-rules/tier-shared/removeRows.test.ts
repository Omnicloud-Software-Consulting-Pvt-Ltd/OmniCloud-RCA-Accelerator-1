/**
 * Remove from Salesforce: schedule off → delete the product's rows → schedule on (always) → refresh the lookup table.
 * Run: `npx tsx --test lib/pricing-rules/tier-shared/removeRows.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { checkConfirmedIds, refreshAndWait, removeScheduleRows } from "./server/removeRows";

/** The lookup table: Completed before; after a refresh request it reports Completed with a newer sync date. */
function tableMock(states: { RefreshStatus: string; LastSyncDate: string }[]) {
  let i = 0;
  return { query: async () => ({ records: [{ DeveloperName: "T", ...states[Math.min(i++, states.length - 1)] }] }) };
}
function mockClient(deleteOk: boolean) {
  const calls: string[] = [];
  const client = {
    ...tableMock([{ RefreshStatus: "Completed", LastSyncDate: "a" }, { RefreshStatus: "Completed", LastSyncDate: "b" }]),
    updateRecord: async (_o: string, _id: string, v: Record<string, unknown>) => { calls.push(`active=${v.IsActive}`); },
    compositeDelete: async (ids: string[]) => { calls.push(`delete ${ids.length}`); return ids.map(id => (deleteOk ? { id, success: true, errors: [] } : { id, success: false, errors: [{ message: "nope" }] })); },
    request: async () => { calls.push("refresh"); return {}; },
  } as unknown as SalesforceClient;
  return { client, calls };
}
const opts = { scheduleId: "84X000000000001AAA", scheduleName: "Standard Tier Based Adjustment", scheduleActive: true, rowIds: ["84Y000000000001AAA", "84Y000000000002AAA"], lookup: { id: "0lD000000000001AAA", apiName: "Tiered_Adjustment_Tier_Decision_Table", name: "Tier" }, rowWord: "Tier" };

test("removes the rows with the schedule off, switches it back on, refreshes the lookup table", async () => {
  const { client, calls } = mockClient(true);
  const r = await removeScheduleRows(client, opts);
  assert.equal(r.ok, true);
  assert.equal(r.removed, 2);
  assert.deepEqual(calls, ["active=false", "delete 2", "active=true", "refresh"]);
});

test("a failed delete still switches the schedule back on, and nothing is refreshed", async () => {
  const { client, calls } = mockClient(false);
  const r = await removeScheduleRows(client, opts);
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /nope/);
  assert.deepEqual(calls, ["active=false", "delete 2", "active=true"]);
});

test("only the rows the user reviewed can be removed", () => {
  const rows = [{ id: "84Y000000000001AAA" }, { id: "84Y000000000002AAA" }] as Parameters<typeof checkConfirmedIds>[1];
  assert.doesNotThrow(() => checkConfirmedIds(["84Y000000000001", "84Y000000000002AAA"], rows));
  assert.throws(() => checkConfirmedIds(["84Y000000000001AAA"], rows), /changed since you reviewed/);
});

const lookup = { id: "0lD000000000001AAA", apiName: "T", name: "T" };
test("refresh: waits for a running refresh, asks for a full one, confirms it finished", async () => {
  const sent: string[] = [];
  const client = { ...tableMock([{ RefreshStatus: "InProgress", LastSyncDate: "a" }, { RefreshStatus: "Completed", LastSyncDate: "a" }, { RefreshStatus: "InProgress", LastSyncDate: "a" }, { RefreshStatus: "Completed", LastSyncDate: "b" }]),
    request: async (_u: string, o: { body: string }) => { sent.push(o.body); return [{ isSuccess: true }]; } } as unknown as SalesforceClient;
  const r = await refreshAndWait(client, lookup, 5000, 1);
  assert.deepEqual(r, { refreshed: true, warning: null });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /"isDecisionTableIncremental":false/);
});
test("refresh: never claims success when Salesforce doesn't finish", async () => {
  const client = { ...tableMock([{ RefreshStatus: "Completed", LastSyncDate: "a" }, { RefreshStatus: "InProgress", LastSyncDate: "a" }]),
    request: async () => [{ isSuccess: true }] } as unknown as SalesforceClient;
  const r = await refreshAndWait(client, lookup, 30, 1);
  assert.equal(r.refreshed, false);
  assert.match(r.warning ?? "", /hasn't finished/);
});
test("refresh: a stuck earlier refresh is reported, not hidden", async () => {
  let asked = false;
  const client = { ...tableMock([{ RefreshStatus: "InProgress", LastSyncDate: "a" }]), request: async () => { asked = true; return [{ isSuccess: true }]; } } as unknown as SalesforceClient;
  const r = await refreshAndWait(client, lookup, 30, 1);
  assert.equal(r.refreshed, false);
  assert.equal(asked, false);
  assert.match(r.warning ?? "", /still busy/);
});
test("refresh: an out-of-storage org is named as the reason", async () => {
  const client = { ...tableMock([{ RefreshStatus: "Completed", LastSyncDate: "a" }, { RefreshStatus: "Failed", LastSyncDate: "a", RefreshFailureReason: "StorageLimitExceededException: Storage_Limit_Exceeded" } as never]),
    request: async () => [{ isSuccess: true }] } as unknown as SalesforceClient;
  const r = await refreshAndWait(client, lookup, 5000, 1);
  assert.equal(r.refreshed, false);
  assert.match(r.warning ?? "", /out of data storage/);
});
test("refresh: a finish stamped only on LastIncrementalSyncDate counts", async () => {
  const client = { ...tableMock([{ RefreshStatus: "Completed", LastSyncDate: "2026-12-08T09:45", LastIncrementalSyncDate: "2026-12-08T10:00" } as never, { RefreshStatus: "Completed", LastSyncDate: "2026-12-08T09:45", LastIncrementalSyncDate: "2026-12-08T10:38" } as never]),
    request: async () => [{ isSuccess: true }] } as unknown as SalesforceClient;
  assert.deepEqual(await refreshAndWait(client, lookup, 5000, 1), { refreshed: true, warning: null });
});
