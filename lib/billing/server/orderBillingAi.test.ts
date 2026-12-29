/**
 * Order billing AI: an address the user TYPES in the prompt must be offered as a change even when the order already has a
 * (wrong) address — 2026-12-09 p18 order 00000122 carried Jalisco, MX while the tax rate was Canada/Ontario, and the prompt
 * "set the address to … Toronto, Ontario … Canada" answered "Billing details are already complete".
 *
 * Run: `npx tsx --test lib/billing/server/orderBillingAi.test.ts`
 */
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOrderBillingPrompt, typedAddress } from "./orderBillingAi";
import type { OrderBillingState } from "./orderBilling";

const MX = { street: "Avenida Paseo de la Reforma 250", city: "Jalisco", state: "Jalisco", postalCode: "00504", country: "MX" };
const ON = { street: "100 King Street West", city: "Toronto", state: "Ontario", postalCode: "M5X 1A9", country: "Canada" };

const state = (o: { activated?: boolean } = {}) => ({
  order: { number: "00000122", status: o.activated ? "Activated" : "Draft", activated: !!o.activated, account: { name: "Any Partner Inc" }, billingAddress: MX, shippingAddress: MX, billToContact: { id: "003000000000001", name: "Peter Partner Sales Rep" } },
  items: [], accountContacts: [{ id: "003000000000001", name: "Peter Partner Sales Rep" }], addressSuggestions: [], schedules: [], invoices: [],
  readiness: { ready: false, blockers: [], checks: ["billTo", "billingAddress", "shippingAddress"].map(id => ({ id, label: id, status: "passed" })) },
  scheduleCreation: { available: false, reason: "" },
}) as unknown as OrderBillingState;

const ai = (out: Record<string, unknown>) => async () => out;

test("typed address replaces a complete but different order address", async () => {
  const r = await analyzeOrderBillingPrompt(state(), ai({ actions: ["billing-details"], billingAddress: ON, shippingAddress: ON }), "x");
  const step = r.steps.find(s => s.action === "billing-details")!;
  assert.equal(step.available, true);
  assert.deepEqual(step.billingAddress, ON);
  assert.deepEqual(step.shippingAddress, ON);
});

test("typed address identical to the current one stays unavailable", async () => {
  const r = await analyzeOrderBillingPrompt(state(), ai({ actions: [], billingAddress: MX, shippingAddress: MX }), "x");
  assert.equal(r.steps.find(s => s.action === "billing-details")!.available, false);
});

test("activated order: address change is not offered", async () => {
  const r = await analyzeOrderBillingPrompt(state({ activated: true }), ai({ actions: ["billing-details"], billingAddress: ON }), "x");
  assert.equal(r.steps.find(s => s.action === "billing-details")!.available, false);
});

test("typedAddress needs street, city and country; ignores non-strings", () => {
  assert.equal(typedAddress({ city: "Toronto", country: "Canada" }), null);
  assert.equal(typedAddress("100 King"), null);
  assert.deepEqual(typedAddress({ ...ON, postalCode: 5 }), { ...ON, postalCode: null });
});
