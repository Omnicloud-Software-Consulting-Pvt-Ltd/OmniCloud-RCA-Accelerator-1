import test from "node:test";
import assert from "node:assert/strict";
import { buildCombinedProcedure, readSteps, verifyCombined } from "./combined";
import { ruleGroupName, type FormulaRule } from "./design";

const el = (name: string, seq: number, action: string, parent?: string, extra = "") =>
  `<steps><actionType>${action}</actionType><customElement><parameters><input>true</input><name>X</name><output>false</output><type>Literal</type><value>1</value></parameters></customElement>${extra}<label>${name}</label><name>${name}</name>${parent ? `<parentStep>${parent}</parentStep>` : ""}<sequenceNumber>${seq}</sequenceNumber><stepType>BusinessKnowledgeModel</stepType></steps>`;
const group = (name: string, seq: number) => `<steps><label>${name}</label><name>${name}</name><sequenceNumber>${seq}</sequenceNumber><stepType>ListGroup</stepType></steps>`;
const filter = (name: string, parent: string) => `<steps><advancedCondition><conditionLogic>1</conditionLogic><criteria><operator>Equals</operator><sequenceNumber>1</sequenceNumber><sourceFieldName>SellingModelType</sourceFieldName><value>&apos;TermDefined&apos;</value><valueType>Literal</valueType></criteria></advancedCondition><label>${name}</label><name>${name}</name><parentStep>${parent}</parentStep><sequenceNumber>1</sequenceNumber><stepType>AdvancedListFilter</stepType></steps>`;

const DEFAULT = `<?xml version="1.0" encoding="UTF-8"?>
<ExpressionSetDefinition xmlns="http://soap.sforce.com/2006/04/metadata">
    <contextDefinitions>SomeContext</contextDefinitions>
    <label>Org Default</label>
    <processType>DefaultPricing</processType>
    <versions>
        <decimalScale>2</decimalScale>
        <expressionSetDefinition>Org_Default</expressionSetDefinition>
        <fullName>Org_Default_V3</fullName>
        <label>Org Default V3</label>
        <rank>3</rank>
        <startDate>2024-01-01T00:00:00.000Z</startDate>
        <status>Active</status>
        ${el("Settings", 1, "PricingSettings")}
        ${el("PriceBook", 2, "ListPrice")}
        ${group("Vol", 3)}
        ${filter("VolFilter", "Vol")}
        ${el("VolEl", 2, "VolumeDiscount", "Vol")}
        ${group("Manual", 4)}
        ${el("ManualEl", 1, "ManualDiscount", "Manual")}
        ${group("Last", 5)}
        ${el("LastEl", 1, "FormulaBasedPricing", "Last")}
        ${group("Subs", 6)}
        ${filter("SubsFilter", "Subs")}
        ${el("SubsEl", 2, "SubscriptionPricing", "Subs")}
        ${el("Totals", 7, "GroupingAndAggregatePricing")}
        <variables><name>K</name><type>Constant</type><value>v</value></variables>
        <versionNumber>3</versionNumber>
    </versions>
</ExpressionSetDefinition>
`;

const rules: FormulaRule[] = [
  { id: "a", name: "Tablet markup", formula: "List Price * 1.1", products: [{ id: "01t000000000001AAA", name: "Tablet" }] },
  { id: "b", name: "Bulk", formula: "IF(Quantity >= 5, Net Unit Price * 0.9, Net Unit Price)", products: [] },
];
const A = ruleGroupName(rules[0]), B = ruleGroupName(rules[1]);
const input = { defaultXml: DEFAULT, rules, apiName: "Combined_X", label: "Combined X", versionNumber: 1, startDate: "2026-12-10T00:00:00.000Z", description: "test" };

test("formulas go after the last adjustment step and before the next group; later top-level steps move up", () => {
  const r = buildCombinedProcedure(input);
  assert.deepEqual(r.errors, []);
  assert.equal(r.insertAfter?.sequence, 4);
  const top = readSteps(r.xml).filter(s => !s.parent).sort((a, b) => a.sequence - b.sequence).map(s => `${s.sequence}:${s.name}`);
  assert.deepEqual(top, ["1:Settings", "2:PriceBook", "3:Vol", "4:Manual", `5:${A}`, `6:${B}`, "7:Last", "8:Subs", "9:Totals"]);
  assert.equal(r.copiedSteps, 13);
  assert.equal(r.addedSteps.length, 8);
  assert.deepEqual(r.tagsUsed, ["ItemNetTotalPrice", "ItemPricingSource", "LineItemQuantity", "ListPrice", "NetUnitPrice", "Product"]);
});

test("default steps are unchanged apart from top-level sequence; criteria sequence numbers are untouched", () => {
  const r = buildCombinedProcedure(input);
  const v = verifyCombined(DEFAULT, r.xml, r.addedSteps.map(s => s.name));
  assert.deepEqual(v.problems, []);
  const subsFilter = readSteps(r.xml).find(s => s.name === "SubsFilter")!;
  assert.match(subsFilter.raw, /<criteria><operator>Equals<\/operator><sequenceNumber>1<\/sequenceNumber>/);
});

test("identity fields are the new procedure's, everything else is the default's", () => {
  const { xml } = buildCombinedProcedure(input);
  assert.match(xml, /<label>Combined X<\/label>/);
  assert.match(xml, /<fullName>Combined_X_V1<\/fullName>/);
  assert.match(xml, /<expressionSetDefinition>Combined_X<\/expressionSetDefinition>/);
  assert.match(xml, /<label>Combined X V1<\/label>/);
  assert.match(xml, /<rank>1<\/rank>/);
  assert.match(xml, /<versionNumber>1<\/versionNumber>/);
  assert.match(xml, /<description>test<\/description>/);
  assert.match(xml, /<contextDefinitions>SomeContext<\/contextDefinitions>/);
  assert.match(xml, /<variables><name>K<\/name><type>Constant<\/type><value>v<\/value><\/variables>/);
  assert.doesNotMatch(xml, /Org_Default/);
});

test("formula elements: product filter, NetUnitPrice output, Salesforce tag form", () => {
  const steps = readSteps(buildCombinedProcedure(input).xml);
  const price = steps.find(s => s.name === `${A}Price`)!;
  assert.match(price.raw, /<name>Calculation Formula<\/name><output>false<\/output><type>Formula<\/type><value>ListPrice \* 1.1<\/value>/);
  assert.match(price.raw, /<name>Output Variable<\/name><output>true<\/output><type>Parameter<\/type><value>NetUnitPrice<\/value>/);
  const f = steps.find(s => s.name === `${A}Filter`)!;
  assert.match(f.raw, /<sourceFieldName>Product<\/sourceFieldName><value>&apos;01t000000000001AAA&apos;<\/value>/);
  assert.match(steps.find(s => s.name === `${B}Price`)!.raw, /IF\(LineItemQuantity &gt;= 5, NetUnitPrice \* 0.9, NetUnitPrice\)/);
  // Each group ends by recomputing the line total from the formula price (the default's adjustments wrote it earlier).
  const total = steps.find(s => s.name === `${A}Total`)!;
  assert.equal(total.parent, A);
  assert.equal(total.sequence, 3);
  assert.match(total.raw, /<value>NetUnitPrice \* LineItemQuantity<\/value>/);
  assert.match(total.raw, /<name>Output Variable<\/name><output>true<\/output><type>Parameter<\/type><value>ItemNetTotalPrice<\/value>/);
});

test("a formula group name that clashes with a default step gets a suffix (no duplicate step names)", () => {
  const clash = DEFAULT.replace("<name>Settings</name>", `<name>${A}</name>`).replace("<label>Settings</label>", `<label>${A}</label>`);
  const r = buildCombinedProcedure({ ...input, defaultXml: clash });
  const names = readSteps(r.xml).map(s => s.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes(`${A}_2`));
});

test("refuses unsafe inputs", () => {
  assert.match(buildCombinedProcedure({ ...input, defaultXml: DEFAULT.replace("</versions>", "</versions><versions></versions>") }).errors[0], /more than one version/);
  const noAdj = DEFAULT.replace(/VolumeDiscount|ManualDiscount|ListPrice/g, "FormulaBasedPricing");
  assert.match(buildCombinedProcedure({ ...input, defaultXml: noAdj }).errors[0], /No price-adjustment step/);
  const early = DEFAULT.replace("<sequenceNumber>6</sequenceNumber><stepType>ListGroup", "<sequenceNumber>1</sequenceNumber><stepType>ListGroup");
  assert.match(buildCombinedProcedure({ ...input, defaultXml: early }).errors[0], /runs before the last price adjustment/);
  assert.match(buildCombinedProcedure({ ...input, rules: [{ id: "x", name: "Bad", formula: "Foo * 2", products: [] }] }).errors[0], /no valid formulas/);
});

test("verifyCombined reports a changed or missing default step", () => {
  const r = buildCombinedProcedure(input);
  const changed = r.xml.replace("<name>ManualEl</name>", "<name>ManualElX</name>");
  const v = verifyCombined(DEFAULT, changed, r.addedSteps.map(s => s.name));
  assert.equal(v.ok, false);
  assert.ok(v.problems.some(p => /ManualEl" is missing/.test(p)));
});
