import { test } from "node:test";
import assert from "node:assert/strict";
import { adjustmentEffectiveFrom } from "./nativePublish";

test("new attribute adjustment rows start at the beginning of the previous UTC day (orders are priced as of their date, i.e. midnight)", () => {
  assert.equal(adjustmentEffectiveFrom(new Date("2026-12-23T08:50:03Z")), "2026-12-22T00:00:00.000Z");
  assert.equal(adjustmentEffectiveFrom(new Date("2026-01-01T00:00:01Z")), "2025-12-31T00:00:00.000Z");
  // An order dated today (midnight) is on or after the row's start in every time zone.
  assert.ok(Date.parse(adjustmentEffectiveFrom(new Date("2026-12-23T23:59:59Z"))) <= Date.parse("2026-12-23T00:00:00Z"));
});
