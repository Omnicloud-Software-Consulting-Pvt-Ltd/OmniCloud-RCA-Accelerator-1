/**
 * Products, quantities, discounts and attribute values from a seller's description, grounded in the catalog.
 * Run: `npx tsx --test lib/quotes/ai/promptLineItems.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { attributeHintsFromText, findProductsInPrompt } from "./promptLineItems";
import type { CatalogProduct, ProductAttribute } from "@/lib/quotes/types";

const prod = (id: string, name: string, listPrice = 100): CatalogProduct => ({ id, name, productCode: null, description: null, family: null, pricebookEntryId: `pbe${id}`, listPrice, isBundleCandidate: false });
const CATALOG = [prod("01t1", "Laptop", 1049), prod("01t1", "Laptop", 1049), prod("01t2", "Monitor", 144.99), prod("01t3", "Laptop Bag", 20)];
const attr = (attributeId: string, name: string, values: string[]): ProductAttribute => ({ id: `pad${attributeId}`, attributeId, name, category: null, dataType: "Picklist", required: false, defaultValue: null, priceImpacting: true, sequence: 1, options: values.map(v => ({ value: v, label: v })) });
const LAPTOP = [attr("0tj1", "Storage", ["SSD Hard Drive 256GB", "SSD Hard Drive 512GB", "SSD Hard Drive 1TB"]), attr("0tj2", "Memory", ["RAM 8GB", "RAM 16GB", "RAM 128GB"]), attr("0tj3", "Warranty", ["Yes", "No"])];

test("finds catalog products in the prompt with quantity and discount; longer names win; duplicates merge", () => {
  const items = findProductsInPrompt("Add 2 Laptops with 16 GB RAM and 512 GB storage, a Laptop Bag, and 1 Monitor 4K at 5% discount", CATALOG);
  assert.deepEqual(items.map(i => [i.product.name, i.quantity, i.discountPercent]), [["Laptop", 2, 0], ["Laptop Bag", 1, 0], ["Monitor", 1, 5]]);
  assert.match(items[0].text, /16 GB RAM and 512 GB/);
  assert.deepEqual(findProductsInPrompt("two laptop, then 3 x laptop", CATALOG).map(i => i.quantity), [5]);
  assert.deepEqual(findProductsInPrompt("Add a Tablet", CATALOG), [], "products are never invented");
});

test("attribute values come only from the product's real options", () => {
  const h = attributeHintsFromText("Laptops with 16 GB RAM and 512 GB storage, no discount", LAPTOP);
  assert.deepEqual(h.values, { "0tj2": "RAM 16GB", "0tj1": "SSD Hard Drive 512GB" });
  assert.equal((h.values as Record<string, string>)["0tj3"], undefined, "'no discount' doesn't pick Warranty = No");
  assert.deepEqual(attributeHintsFromText("Laptop RAM 8GB", LAPTOP).values, { "0tj2": "RAM 8GB" });
  assert.deepEqual(attributeHintsFromText("Laptop with 8 GB", LAPTOP).values, { "0tj2": "RAM 8GB" }, "8 GB never matches 128GB");
  assert.deepEqual(attributeHintsFromText("Laptop with 2 TB", LAPTOP).values, {});
});

test("a size at the start of an option matches too ('4K' → '4k Built-in Display')", () => {
  const MONITOR = [attr("0tj4", "Display", ["1080p Built-in Display", "2k Built-in Display", "4k Built-in Display"]), attr("0tj5", "Screen Size", ["13 Inch", "15 Inch", "24 Inch", "27 Inch"])];
  assert.deepEqual(attributeHintsFromText("1 Monitor with 4K display and 27 inch screen", MONITOR).values, { "0tj4": "4k Built-in Display", "0tj5": "27 Inch" });
  assert.deepEqual(attributeHintsFromText("Monitor 1080p, 13 inches", MONITOR).values, { "0tj4": "1080p Built-in Display", "0tj5": "13 Inch" });
});
