/**
 * Reusable Formula Based Pricing Procedure design. Run: `npx tsx --test lib/pricing-rules/formula-pricing/design.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readReference, renderProcedure, outline } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { FORMULA_API_NAME, FORMULA_LABEL, designFormulaProcedure, ruleGroupName, validateRules, type FormulaRule } from "./design";

const p = (name: string, value: string, type = "Parameter") => `<parameters><input>true</input><name>${name}</name><output>false</output><type>${type}</type><value>${value}</value></parameters>`;
const el = (action: string, params: string, label: string) => `<steps><actionType>${action}</actionType><customElement>${params}</customElement><label>${label}</label><name>Ref${label.replace(/\W/g, "")}</name><stepType>BusinessKnowledgeModel</stepType></steps>`;
const REF = readReference(`<ExpressionSetDefinition><versions>
${el("PricingSettings", p("LineItemId", "LineItem"), "Pricing Setting")}
${el("ListPrice", p("Pricebook2Id", "PriceBooks") + p("ListPriceField", "X"), "Price Book Entries")}
${el("Proration", p("EffectiveFrom", "EffectiveFrom"), "Proration")}
${el("SubscriptionPricing", p("ProrationMultiplier", "PricingTermCount"), "Subscription Pricing")}
<variables><dataType>Text</dataType><name>Constant_UnitPrice_Price_Book_Entry_Decision_Table_v2_LP</name><type>Constant</type><value>UnitPrice</value></variables>
</versions></ExpressionSetDefinition>`);

const LAPTOP = { id: "01tQy00000YeAAAIAN", name: "Gaming Laptop" };
const MOUSE = { id: "01tQy00000YeBBBIAN", name: "Mouse" };
const rules: FormulaRule[] = [
  { id: "a", name: "GST inclusive", formula: "List Price * 1.18", products: [] },
  { id: "b", name: "Bulk laptops", formula: "IF(Quantity >= 10, Net Unit Price * 0.9, Net Unit Price)", products: [LAPTOP, MOUSE] },
];
const G1 = ruleGroupName(rules[0]), G2 = ruleGroupName(rules[1]);

test("formula groups between list price and totals; all-products rule has no product filter", () => {
  const d = designFormulaProcedure(REF, rules);
  assert.deepEqual(d.errors, []);
  const names = d.steps.map(s => s.name);
  assert.ok(names.indexOf("ListLineAmount") < names.indexOf(G1));
  assert.ok(names.indexOf(`${G2}Price`) < names.indexOf("QuoteTotal"));
  const f1 = d.steps.find(s => s.name === `${G1}Filter`)!;
  assert.deepEqual(f1.criteria!.map(c => c.field), ["ItemPricingSource"]);
  const el1 = d.steps.find(s => s.name === `${G1}Price`)!;
  assert.equal(el1.actionType, "FormulaBasedPricing");
  assert.equal(el1.params!.find(x => x.name === "Calculation Formula")!.value, "ListPrice * 1.18");
  assert.equal(el1.params!.find(x => x.name === "Output Variable")!.value, "NetUnitPrice");
});

test("product-limited rule: OR over its products, AND not last-transaction", () => {
  const d = designFormulaProcedure(REF, rules);
  const f = d.steps.find(s => s.name === `${G2}Filter`)!;
  assert.equal(f.conditionLogic, "(1 OR 2) AND 3");
  assert.deepEqual(f.criteria!.map(c => c.value), [`'${LAPTOP.id}'`, `'${MOUSE.id}'`, "'LastTransaction'"]);
  const xml = renderProcedure({ apiName: FORMULA_API_NAME, label: FORMULA_LABEL, versionNumber: 1, design: d, description: "x", startDate: "2026-12-02T00:00:00.000Z", contextDefinition: "C", usageSubtype: "U", processType: "DefaultPricing" });
  assert.match(xml, /<conditionLogic>\(1 OR 2\) AND 3<\/conditionLogic>/);
  assert.match(xml, /<conditionLogic>1<\/conditionLogic>/);
  assert.match(xml, /IF\(LineItemQuantity &gt;= 10, NetUnitPrice \* 0\.9, NetUnitPrice\)/);
  assert.match(outline(d).find(o => o.label === "2 Products")!.element, / OR /);
});

test("validation in plain words", () => {
  assert.match(validateRules([]).join(" "), /at least one/);
  assert.match(validateRules([{ id: "x", name: "", formula: "List Price", products: [] }]).join(" "), /needs a name/);
  assert.match(validateRules([{ id: "x", name: "Bad", formula: "List Price * Weight", products: [] }]).join(" "), /Bad: "Weight"/);
  assert.match(validateRules([{ id: "x", name: "Bad", formula: "List Price", products: [{ id: "abc", name: "x" }] }]).join(" "), /valid Salesforce product/);
});

test("the 20-formula limit counts only switched-on formulas; switched-off ones can stay in the list", () => {
  const mk = (i: number, enabled = true): FormulaRule => ({ id: `r${i}`, name: `Rule ${i}`, formula: `List Price * ${1 + i / 100}`, products: [{ id: "01tQy00000YeAAAIAN", name: "Gaming Laptop" }], enabled });
  const twentyOnPlusOneOff = [...Array.from({ length: 20 }, (_, i) => mk(i + 1)), mk(99, false)];
  assert.ok(!validateRules(twentyOnPlusOneOff).some(e => /switched on|in the list/.test(e)), validateRules(twentyOnPlusOneOff).join(" "));
  const twentyOneOn = Array.from({ length: 21 }, (_, i) => mk(i + 1));
  assert.ok(validateRules(twentyOneOn).some(e => /Up to 20 formulas can be switched on \(21 are\)/.test(e)));
});
