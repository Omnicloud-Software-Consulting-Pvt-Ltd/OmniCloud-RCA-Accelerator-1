import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROCEDURE_ERROR, activateRecipeTables, explainSaveError, pricingSetupHealth, type PricingSetupApi } from "./pricingSetupHealth";

type Row = Record<string, unknown>;
function fakeOrg(opts: { tableStatus?: Record<string, string>; procedureExists?: boolean; activeVersions?: number; recipes?: number }) {
  const status = { ...(opts.tableStatus ?? {}) };
  const updates: string[] = [];
  const api: PricingSetupApi = {
    query: async <T,>(soql: string) => {
      let rows: Row[] = [];
      if (/FROM PricingRecipe /.test(soql)) rows = Array.from({ length: opts.recipes ?? 1 }, (_, i) => ({ Id: `12G00000000000${i}AAA`, DeveloperName: `Recipe${i}`, DefaultPricingProcedureId: "9QA000000000001AAA" }));
      else if (/FROM ExpressionSet WHERE/.test(soql)) rows = opts.procedureExists === false ? [] : [{ Id: "9QL000000000001AAA", ApiName: "Default_Proc" }];
      else if (/FROM ExpressionSetVersion/.test(soql)) rows = Array.from({ length: opts.activeVersions ?? 1 }, () => ({ Id: "9QM000000000001AAA" }));
      else if (/FROM PricingRecipeTableMapping/.test(soql)) rows = Object.keys(status).map((id, i) => ({ PricingComponentType: i === 0 ? "AssetDiscovery" : "ListPrice", LookupTableId: id }));
      else if (/FROM DecisionTable/.test(soql)) rows = Object.entries(status).map(([Id, Status]) => ({ Id, DeveloperName: `DT_${Id.slice(-4)}`, MasterLabel: null, Status }));
      return rows as T[];
    },
    update: async (_o, id, fields) => { updates.push(id); status[id] = String(fields.Status); },
  };
  return { api, updates };
}

test("Salesforce's generic recipe error is recognised", () => {
  assert.ok(DEFAULT_PROCEDURE_ERROR.test("There was an error retrieving the default pricing procedure. Ask your Salesforce admin for help."));
});

test("an inactive decision table mapped by the active recipe is reported with its pricing component", async () => {
  const { api } = fakeOrg({ tableStatus: { "0lD000000000001AAA": "Inactive", "0lD000000000002AAA": "Active" } });
  const h = await pricingSetupHealth(api);
  assert.equal(h.ok, false);
  assert.deepEqual(h.inactiveTables.map(t => [t.id, t.components]), [["0lD000000000001AAA", ["AssetDiscovery"]]]);
  assert.match(h.problems.join(" "), /AssetDiscovery.*Inactive/);
});

test("a healthy recipe has no problems", async () => {
  const { api } = fakeOrg({ tableStatus: { "0lD000000000001AAA": "Active" } });
  assert.deepEqual((await pricingSetupHealth(api)).problems, []);
});

test("a deleted or inactive default procedure is reported", async () => {
  assert.match((await pricingSetupHealth(fakeOrg({ procedureExists: false }).api)).problems.join(" "), /no longer exists/);
  assert.match((await pricingSetupHealth(fakeOrg({ activeVersions: 0 }).api)).problems.join(" "), /no active version/);
});

test("activation needs confirmation and only touches the recipe's inactive tables", async () => {
  const { api, updates } = fakeOrg({ tableStatus: { "0lD000000000001AAA": "Inactive", "0lD000000000002AAA": "Active" } });
  await assert.rejects(activateRecipeTables(api, false), /Confirm/);
  const r = await activateRecipeTables(api, true);
  assert.deepEqual(updates, ["0lD000000000001AAA"]);
  assert.equal(r.after.ok, true);
});

test("the Salesforce default-procedure error with a healthy recipe points to the Setup selection, naming the org's own default", async () => {
  const { api } = fakeOrg({ tableStatus: { "0lD000000000001AAA": "Active" } });
  const h = explainSaveError(await pricingSetupHealth(api), "Place Sales Transaction (Force) failed: There was an error retrieving the default pricing procedure. Ask your Salesforce admin for help.");
  assert.equal(h.ok, false);
  assert.equal(h.setupSelectionMissing, true);
  assert.match(h.problems.join(" "), /Set Up Salesforce Pricing.*Default_Proc/);
});

test("other save errors, or a recipe that already has a readable problem, are left as they are", async () => {
  const healthy = await pricingSetupHealth(fakeOrg({ tableStatus: { "0lD000000000001AAA": "Active" } }).api);
  assert.equal(explainSaveError(healthy, "Some other error").ok, true);
  const broken = await pricingSetupHealth(fakeOrg({ tableStatus: { "0lD000000000001AAA": "Inactive" } }).api);
  assert.equal(explainSaveError(broken, "There was an error retrieving the default pricing procedure.").setupSelectionMissing, undefined);
});
