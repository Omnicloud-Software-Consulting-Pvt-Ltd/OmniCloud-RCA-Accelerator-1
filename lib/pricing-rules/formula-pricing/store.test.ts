/**
 * 13. Formula storage is per org: each org's file is in that org, and data written for ANOTHER org (e.g. copied into a
 * sandbox by a refresh) is never loaded or deployed. Uses an in-memory stand-in for the Salesforce Files API.
 * Run: npx tsx --test lib/pricing-rules/formula-pricing/store.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { FormulaStore } from "./server/store";

/** A tiny org: ContentVersion rows keyed by document, enough for OrgJsonFile. */
function fakeOrg(orgId: string) {
  const versions: { Id: string; ContentDocumentId: string; Title: string; data: string; VersionNumber: number }[] = [];
  let n = 0;
  const client = {
    async query(soql: string) {
      if (/FROM Organization/.test(soql)) return { records: [{ Id: orgId }] };
      if (/FROM ContentDocumentLink/.test(soql)) return { records: [] };
      if (/SELECT ContentDocumentId FROM ContentVersion WHERE Id =/.test(soql)) { const id = /Id = '([^']+)'/.exec(soql)![1]; return { records: versions.filter(v => v.Id === id).map(v => ({ ContentDocumentId: v.ContentDocumentId })) }; }
      if (/FROM ContentVersion/.test(soql)) {
        const title = /Title = '([^']+)'/.exec(soql)![1].replace(/\\'/g, "'");
        const docs = [...new Set(versions.filter(v => v.Title === title).map(v => v.ContentDocumentId))];
        const latest = docs.map(d => versions.filter(v => v.ContentDocumentId === d).at(-1)!);
        return { records: latest.slice(0, 1).map(v => ({ Id: v.Id, ContentDocumentId: v.ContentDocumentId, VersionNumber: v.VersionNumber })) };
      }
      throw new Error(`unexpected query ${soql}`);
    },
    async getBinary(path: string) { const id = /ContentVersion\/([^/]+)\//.exec(path)![1]; return { buffer: Buffer.from(versions.find(v => v.Id === id)!.data, "utf8") }; },
    async createRecord(obj: string, body: Record<string, unknown>) {
      if (obj === "ContentDocumentLink") return { id: "06A" + ++n };
      const doc = (body.ContentDocumentId as string) ?? `069${++n}`;
      const id = `068${++n}`;
      versions.push({ Id: id, ContentDocumentId: doc, Title: String(body.Title), data: Buffer.from(String(body.VersionData), "base64").toString("utf8"), VersionNumber: versions.filter(v => v.ContentDocumentId === doc).length + 1 });
      return { id };
    },
  } as unknown as SalesforceClient;
  return { client, versions };
}

const rule = { id: "r1", name: "Markup", formula: "List Price * 1.1", products: [] };

test("each org reads only its own formulas", async () => {
  const store = new FormulaStore();
  const a = fakeOrg("00DAAAAAAAAAAAAAAA"), b = fakeOrg("00DBBBBBBBBBBBBBBB");
  await store.update({ client: a.client, orgId: "00DAAAAAAAAAAAAAAA" }, d => { d.rules = [rule]; });
  assert.deepEqual((await store.load({ client: a.client, orgId: "00DAAAAAAAAAAAAAAA" })).rules.map(r => r.id), ["r1"]);
  assert.deepEqual((await store.load({ client: b.client, orgId: "00DBBBBBBBBBBBBBBB" })).rules, []);
  // 15- and 18-character forms of the same org Id are the same org.
  assert.equal((await store.load({ client: a.client, orgId: "00DAAAAAAAAAAAA" })).rules.length, 1);
});

test("data copied from another org (sandbox refresh) is ignored, flagged, and replaced on the first save", async () => {
  const store = new FormulaStore();
  const prod = fakeOrg("00DPRODPRODPRODPRO");
  await store.update({ client: prod.client, orgId: "00DPRODPRODPRODPRO" }, d => { d.rules = [rule]; d.combined = []; });
  // The sandbox has the same file (copied), but a different org Id.
  const sandbox = { client: prod.client, orgId: "00DSANDSANDSANDSAN" };
  const seen = await store.load(sandbox);
  assert.deepEqual(seen.rules, []);
  assert.equal(seen.foreignOrgId, "00DPRODPRODPRODPRO");
  await store.update(sandbox, d => { d.rules = [{ ...rule, id: "s1" }]; });
  const after = await store.load(sandbox);
  assert.deepEqual(after.rules.map(r => r.id), ["s1"]);
  assert.equal(after.orgId, "00DSANDSANDSANDSAN");
  assert.equal(after.foreignOrgId, undefined);
});
