import { test } from "node:test";
import assert from "node:assert/strict";
import { pickDefaultEntry } from "./priceEntries";
import { dedupeCatalogRows } from "./search";

const e = (id: string, price: number, psm: string | null) => ({ pricebookEntryId: id, productId: "01tAPI000000001", listPrice: price, sellingModelId: psm });

test("the default price is the entry of the product's default selling model (p16 API Access Premium: ₹75 Monthly, not ₹70 Yearly)", () => {
  const monthly = e("01uB", 75, "0jPMONTHLY00001"), yearly = e("01uA", 70, "0jPYEARLY000001");
  assert.equal(pickDefaultEntry([yearly, monthly], new Set(["0jPMONTHLY00001"]))?.listPrice, 75);
  // No default flag: the entry without a selling model, else the first by Id — never a random one.
  assert.equal(pickDefaultEntry([yearly, monthly], new Set())?.pricebookEntryId, "01uA");
  assert.equal(pickDefaultEntry([yearly, e("01uC", 80, null)], new Set())?.listPrice, 80);
  assert.equal(pickDefaultEntry([yearly], new Set(["0jPMONTHLY00001"]))?.listPrice, 70, "a single entry is the default");
  assert.equal(pickDefaultEntry([], new Set()), null);
});

test("search shows each product once, at its default price, and says how many prices it has", () => {
  const rows = [
    { productId: "01tAPI000000001", name: "API Access Premium", pricebookEntryId: "01uA", listPrice: 70, sellingModelId: "0jPYEARLY000001" },
    { productId: "01tAPI000000001", name: "API Access Premium", pricebookEntryId: "01uB", listPrice: 75, sellingModelId: "0jPMONTHLY00001" },
    { productId: "01tAV0000000001", name: "Antivirus", pricebookEntryId: "01uC", listPrice: 99.99, sellingModelId: null },
  ];
  const out = dedupeCatalogRows(rows, new Map([["01tAPI000000001", new Set(["0jPMONTHLY00001"])]]));
  assert.deepEqual(out.map(r => [r.name, r.listPrice, r.priceEntryCount]), [["API Access Premium", 75, 2], ["Antivirus", 99.99, 1]]);
});
