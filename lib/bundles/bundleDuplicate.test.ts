/**
 * Bundle duplicate rule: only the SAME complete name AND the SAME Product Code is a duplicate. "Laptop Bundle 1" is a different
 * bundle from "Laptop Bundle" and is never blocked or flagged. Run: `npx tsx --test lib/bundles/bundleDuplicate.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { bundleCodeFromName, effectiveBundleCode, isSameBundle } from "./bundleCode";
import { checkBundleDuplicate } from "./server/duplicateCheck";

test("codes derived from names: a different name is a different code", () => {
  assert.equal(bundleCodeFromName("Laptop Bundle"), "LAPTOP-BUNDLE");
  assert.equal(bundleCodeFromName("Laptop Bundle 1"), "LAPTOP-BUNDLE-1");
  assert.equal(effectiveBundleCode("Laptop Bundle", " LB-01 "), "LB-01");
});

test("isSameBundle: same name AND same code only", () => {
  const existing = { Name: "Laptop Bundle", ProductCode: "LAPTOP-BUNDLE" };
  assert.equal(isSameBundle(existing, "Laptop Bundle"), true, "same name, same derived code");
  assert.equal(isSameBundle(existing, "  laptop   bundle "), true, "case and spacing ignored");
  assert.equal(isSameBundle(existing, "Laptop Bundle 1"), false, "different name");
  assert.equal(isSameBundle(existing, "Laptop"), false, "a prefix is not the same name");
  assert.equal(isSameBundle(existing, "Laptop Bundle", "LB-NEW"), false, "same name, different code");
  assert.equal(isSameBundle({ Name: "Laptop Bundle 1", ProductCode: "LAPTOP-BUNDLE" }, "Laptop Bundle"), false, "same code, different name");
  assert.equal(isSameBundle({ Name: "Laptop Bundle", ProductCode: null }, "Laptop Bundle"), true, "no code on the existing record: the name decides");
});

const ROWS = [
  { Id: "01t000000000001AAA", Name: "Laptop Bundle", ProductCode: "LAPTOP-BUNDLE", Type: "Bundle", IsActive: true, LastModifiedDate: "2026-12-01T00:00:00Z", Description: null },
  { Id: "01t000000000002AAA", Name: "Laptop Bundle Pro", ProductCode: "LAPTOP-BUNDLE-PRO", Type: "Bundle", IsActive: true, LastModifiedDate: "2026-12-01T00:00:00Z", Description: null },
];
const client = {
  instanceUrl: "https://example.my.salesforce.com",
  query: async (soql: string) => {
    const exact = soql.match(/Name = '([^']+)'/)?.[1]?.toLowerCase();
    const like = soql.match(/Name LIKE '%([^%]+)%'/)?.[1]?.toLowerCase();
    const records = exact ? ROWS.filter(r => r.Name.toLowerCase() === exact) : like ? ROWS.filter(r => r.Name.toLowerCase().includes(like)) : /FROM ProductRelatedComponent|FROM /.test(soql) ? [] : [];
    return { records, totalSize: records.length, done: true };
  },
} as unknown as SalesforceClient;

test("checkBundleDuplicate: 'Laptop Bundle 1' is allowed with no pop-up; 'Laptop Bundle' is a duplicate", async () => {
  const fresh = await checkBundleDuplicate(client, { name: "Laptop Bundle 1" });
  assert.deepEqual(fresh, { isDuplicate: false, similarRecords: [] }, "similar names never open the dialog");

  const dup = await checkBundleDuplicate(client, { name: "Laptop Bundle" });
  assert.equal(dup.isDuplicate, true);
  if (dup.isDuplicate) {
    assert.equal(dup.recordId, "01t000000000001AAA");
    assert.equal(dup.recordCode, "LAPTOP-BUNDLE");
  }

  const otherCode = await checkBundleDuplicate(client, { name: "Laptop Bundle", code: "LB-2027" });
  assert.equal(otherCode.isDuplicate, false, "same name with a different Product Code is a different bundle");

  const codeOnly = await checkBundleDuplicate(client, { name: "Gaming Bundle", code: "LAPTOP-BUNDLE" });
  assert.equal(codeOnly.isDuplicate, false, "a matching code under a different name is not a duplicate");
});
