/** MOCKED (no Salesforce): bundle-structure discovery must never pick a pricing object when a describe fails transiently. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBundleObjectDiscovery } from "./relationshipFields";
import type { SalesforceClient } from "@/lib/salesforce/client";

const ref = (name: string, to: string) => ({ name, type: "reference", referenceTo: [to], label: name, nillable: true, createable: true, updateable: true });
const OBJECTS: Record<string, unknown[]> = {
  ProductRelatedComponent: [ref("ParentProductId", "Product2"), ref("ChildProductId", "Product2"), ref("ProductComponentGroupId", "ProductComponentGroup"), { name: "Quantity", type: "double", label: "Quantity" }],
  BundleBasedAdjustment: [ref("ParentProductId", "Product2"), ref("ProductId", "Product2")],
  ProductComponentGroup: [ref("ParentProductId", "Product2"), { name: "Name", type: "string", label: "Name" }],
};

function fakeClient(scope: string, failures: Record<string, number>): SalesforceClient {
  const left = { ...failures };
  return {
    cacheScope: scope, apiVersion: "v66.0",
    describeObject: async (name: string) => {
      if (name === "Product2") return { name, fields: [], childRelationships: [
        { childSObject: "BundleBasedAdjustment", field: "ParentProductId" }, { childSObject: "BundleBasedAdjustment", field: "ProductId" },
        { childSObject: "ProductRelatedComponent", field: "ParentProductId" }, { childSObject: "ProductRelatedComponent", field: "ChildProductId" },
        { childSObject: "ProductComponentGroup", field: "ParentProductId" },
      ] };
      if ((left[name] ?? 0) > 0) { left[name]--; throw new Error("fetch failed"); }
      return { name, fields: OBJECTS[name] ?? [], childRelationships: [] };
    },
    query: async () => ({ records: [], totalSize: 0, done: true }),
  } as unknown as SalesforceClient;
}

test("a transient describe failure of ProductRelatedComponent is retried, never replaced by BundleBasedAdjustment", async () => {
  const d = await resolveBundleObjectDiscovery(fakeClient("t-retry", { ProductRelatedComponent: 1 }));
  assert.equal(d.relationshipObject, "ProductRelatedComponent");
  assert.equal(d.groupObject, "ProductComponentGroup");
});

test("if ProductRelatedComponent still can't be read, discovery fails clearly instead of using another object", async () => {
  await assert.rejects(resolveBundleObjectDiscovery(fakeClient("t-fail", { ProductRelatedComponent: 5 })), /ProductRelatedComponent/);
});
