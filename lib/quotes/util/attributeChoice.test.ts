import { test } from "node:test";
import assert from "node:assert/strict";
import { hasChoosableAttributes } from "./attributeChoice";
import type { ProductAttribute } from "@/lib/quotes/types";

const attr = (o: Partial<ProductAttribute>): ProductAttribute => ({ id: "x", attributeId: "a", name: "A", category: null, dataType: "Picklist", required: false, defaultValue: null, priceImpacting: false, sequence: 1, options: null, ...o } as ProductAttribute);

test("an optional picklist with a default still opens the configurator (DRO T Kiosk Size, p15 quote 00000051)", () => {
  assert.equal(hasChoosableAttributes([attr({ defaultValue: "Standard", options: ["Compact", "Standard", "Deluxe"].map(v => ({ value: v, label: v })) })]), true);
});

test("no attributes, text attributes or a single-value picklist add the line directly", () => {
  assert.equal(hasChoosableAttributes([]), false);
  assert.equal(hasChoosableAttributes(undefined), false);
  assert.equal(hasChoosableAttributes([attr({ dataType: "Text" as ProductAttribute["dataType"], options: null })]), false);
  assert.equal(hasChoosableAttributes([attr({ options: [{ value: "Only", label: "Only" }] })]), false);
});
