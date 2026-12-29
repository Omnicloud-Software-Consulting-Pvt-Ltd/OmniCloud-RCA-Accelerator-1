import { test } from "node:test";
import assert from "node:assert/strict";
import { routedProcedures, routesOrdersTo, type OrderRoutingStatus } from "./orderRouting";
import { permissionSetXml, customFieldXml } from "../selector";
import type { PlanState } from "./quoteRouting";

const plan = (opts: { procedure: string; blank?: boolean }[]): PlanState => ({
  definitionId: "1FN", developerName: "OmniCloud_Order_Pricing_Plan", ours: true, otherQuotePlans: [],
  version: { id: "1Cv", active: true, contextDefinition: "Ctx", readMapping: "OrderEntitiesMapping" }, section: { id: "s", resolution: "RuleBased" },
  options: opts.map((o, i) => ({ id: `o${i}`, priority: i + 1, procedure: o.procedure, criteriaLogic: "1", criteria: [{ sequence: 1, operator: o.blank ? "IsNull" : "Equals", field: "F", value: o.blank ? null : o.procedure }] })),
});

test("routed procedures exclude the catch-all (blank) option", () => {
  assert.deepEqual(routedProcedures(plan([{ procedure: "A" }, { procedure: "B" }, { procedure: "Default", blank: true }])), ["A", "B"]);
});

test("orders are routed only when field, context mapping and plan option all exist", () => {
  const ok: OrderRoutingStatus = { fieldExists: true, context: { onNode: true, mapped: ["OrderEntitiesMapping"], unmapped: [] }, plan: plan([{ procedure: "A" }]), routed: ["A"] };
  assert.equal(routesOrdersTo(ok, "A"), true);
  assert.equal(routesOrdersTo(ok, "B"), false);
  assert.equal(routesOrdersTo({ ...ok, fieldExists: false }, "A"), false);
  assert.equal(routesOrdersTo({ ...ok, context: { onNode: true, mapped: ["OrderEntitiesMapping"], unmapped: ["OrderToContractSlsTrxnMapping"] } }, "A"), false);
});

test("the permission set keeps the Quote field when the Order field is added; quote field text is unchanged", () => {
  const xml = permissionSetXml(["Quote", "Order"]);
  assert.match(xml, /<field>Quote\.OmniCloud_Pricing_Procedure__c<\/field>/);
  assert.match(xml, /<field>Order\.OmniCloud_Pricing_Procedure__c<\/field>/);
  assert.match(customFieldXml(), /price this quote with/);
  assert.match(customFieldXml("order"), /price this order with/);
});
