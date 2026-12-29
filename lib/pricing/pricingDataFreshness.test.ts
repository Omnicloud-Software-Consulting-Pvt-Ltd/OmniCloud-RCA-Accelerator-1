import { test } from "node:test";
import assert from "node:assert/strict";
import { STALE_PRICING_MESSAGE, describeRefresh, refreshPricingTables, stalePricingDataFor, tablesOlderThan, type PricingDataApi, type PricingTable } from "./pricingDataFreshness";

const table = (apiName: string, lastRefreshed: string | null): PricingTable => ({ id: `0lD${apiName}`, apiName, label: null, lastRefreshed, refreshStatus: "Completed" });

test("Salesforce's stale-pricing message is recognised (HTML-escaped as Connect returns it)", () => {
  assert.ok(STALE_PRICING_MESSAGE.test("Something went wrong while validating the configured bundle. : We couldn&#39;t retrieve the product and price information. Ensure that the Product Discovery is set up correctly, or refresh the Decision Tables and try again."));
  assert.ok(!STALE_PRICING_MESSAGE.test("INVALID_OPERATION: prices aren't updated. Click Reprice All"));
});

test("tables refreshed before the price changed are stale; Salesforce's +0000 dates compare correctly", () => {
  const ts = [table("PBE", "2026-11-18T10:42:31.000+0000"), table("PBE_v2", "2026-11-19T06:00:00.000+0000"), table("Never", null)];
  assert.deepEqual(tablesOlderThan(ts, "2026-11-19T05:36:10.000+0000").map(t => t.apiName), ["PBE", "Never"]);
});

function fakeOrg(opts: { entryModified?: string; failRefresh?: boolean; completesAfterPolls?: number }) {
  const tables = [{ Id: "0lD1", DeveloperName: "Price_Book_Entry_Decision_Table", LastSyncDate: "2026-11-18T10:42:31.000+0000", RefreshStatus: "Completed" }];
  const calls: { path: string; body: unknown }[] = [];
  let polls = 0, refreshed = false;
  const api: PricingDataApi = {
    async query<T>(soql: string) {
      if (/FROM PricebookEntry/.test(soql)) return (opts.entryModified ? [{ Id: "01u1", LastModifiedDate: opts.entryModified, Product2: { Name: "Router" } }] : []) as T[];
      if (refreshed && ++polls >= (opts.completesAfterPolls ?? 1)) { tables[0].LastSyncDate = "2026-11-19T06:01:00.000+0000"; tables[0].RefreshStatus = "Completed"; }
      else if (refreshed) tables[0].RefreshStatus = "Queued";
      return tables.map(t => ({ ...t })) as T[];
    },
    async call(_m, path, body) {
      calls.push({ path, body });
      if (opts.failRefresh) return { status: 400, body: [{ errorCode: "UNKNOWN_EXCEPTION", message: "boom" }] };
      refreshed = true;
      return { status: 200, body: [{ isSuccess: true }] };
    },
  };
  return { api, calls };
}

test("a price newer than the table's refresh is reported stale, and the refresh is a full one confirmed by a newer Completed date", async () => {
  const org = fakeOrg({ entryModified: "2026-11-19T05:36:10.000+0000", completesAfterPolls: 2 });
  const stale = await stalePricingDataFor(org.api, ["01thg0000031CobAAE"]);
  assert.equal(stale.tables.length, 1);
  assert.equal(stale.newestEntry?.product, "Router");
  const r = await refreshPricingTables(org.api, stale.tables, { sleep: async () => {}, waitMs: 60_000 });
  assert.deepEqual(r, { refreshed: ["Price_Book_Entry_Decision_Table"], failed: [], pending: [] });
  assert.deepEqual(org.calls[0], { path: "/actions/standard/refreshDecisionTable", body: { inputs: [{ DecisionTableApiName: "Price_Book_Entry_Decision_Table", isDecisionTableIncremental: false }] } });
});

test("a current table, no price, or an invalid Id means nothing to refresh", async () => {
  assert.equal((await stalePricingDataFor(fakeOrg({ entryModified: "2026-11-01T00:00:00.000+0000" }).api, ["01thg0000031CobAAE"])).tables.length, 0);
  assert.equal((await stalePricingDataFor(fakeOrg({}).api, ["01thg0000031CobAAE"])).tables.length, 0);
  assert.equal((await stalePricingDataFor(fakeOrg({ entryModified: "2026-11-19T05:00:00.000+0000" }).api, ["x' OR Id != '"])).tables.length, 0);
});

test("Salesforce's refusal is reported, never treated as refreshed; a slow refresh is reported as still pending", async () => {
  const failed = await refreshPricingTables(fakeOrg({ failRefresh: true }).api, [table("Price_Book_Entry_Decision_Table", "2026-11-18T10:42:31.000+0000")], { sleep: async () => {} });
  assert.deepEqual(failed.refreshed, []);
  assert.match(describeRefresh(failed), /couldn't refresh Price_Book_Entry_Decision_Table \(boom\)/);
  let t = 0;
  const slow = await refreshPricingTables(fakeOrg({ completesAfterPolls: 99 }).api, [table("Price_Book_Entry_Decision_Table", "2026-11-18T10:42:31.000+0000")], { sleep: async () => { t += 3000; }, waitMs: 9000, now: () => t });
  assert.deepEqual(slow.pending, ["Price_Book_Entry_Decision_Table"]);
  assert.match(describeRefresh(slow), /still refreshing/);
});
