import { test } from "node:test";
import assert from "node:assert/strict";
import { touchesProductIndex } from "./productIndex";

const base = "https://x.my.salesforce.com/services/data/v62.0";

test("product index: catalog writes schedule a rebuild (Browse Catalogs reads the index, not live records)", () => {
  assert.equal(touchesProductIndex("POST", `${base}/sobjects/Product2`, "{}"), true);
  assert.equal(touchesProductIndex("PATCH", `${base}/sobjects/ProductCategoryProduct/0ZH1`, "{}"), true);
  assert.equal(touchesProductIndex("DELETE", `${base}/sobjects/ProductRelatedComponent/0dS1`, undefined), true);
  assert.equal(touchesProductIndex("POST", `${base}/composite/sobjects`, JSON.stringify({ records: [{ attributes: { type: "PricebookEntry" } }] })), true);
  assert.equal(touchesProductIndex("POST", `${base}/composite`, JSON.stringify({ compositeRequest: [{ url: "/services/data/v62.0/sobjects/AttributePicklistValue" }] })), true);
});

test("product index: reads, unrelated writes and the index API itself don't", () => {
  assert.equal(touchesProductIndex("GET", `${base}/sobjects/Product2/01t1`, undefined), false);
  assert.equal(touchesProductIndex("POST", `${base}/sobjects/QuoteLineItem`, JSON.stringify({ Product2Id: "01t1", PricebookEntryId: "01u1" })), false);
  assert.equal(touchesProductIndex("POST", `${base}/connect/pcm/index/deploy`, JSON.stringify({ buildType: "INCREMENTAL" })), false);
  assert.equal(touchesProductIndex("PATCH", `${base}/sobjects/Quote/0Q01`, JSON.stringify({ Name: "Product2 rollout" })), true); // whole-word name in data: harmless extra rebuild
  assert.equal(touchesProductIndex("POST", `${base}/sobjects/Account`, JSON.stringify({ Name: "Acme" })), false);
});
