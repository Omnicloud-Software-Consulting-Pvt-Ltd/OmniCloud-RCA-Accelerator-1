import test from "node:test";
import assert from "node:assert/strict";
import { readSteps } from "@/lib/pricing-rules/formula-pricing/combined";
import { buildUnifiedProcedure, defaultTechniques, scheduleRefs, verifyUnified, UNIFIED_MARKER } from "./build";
import { REP_DISCOUNT_NOTE, describeAttributeRule, operationFormula, overwriteWarnings, quantityText, readRequirement, unifiedApiName, withRepDiscounts, type Requirement, type ResolvedScope } from "./model";
import { extractJson, userMessage } from "./ai";

/* ── A synthetic org default procedure (structure of a real RCA default: one container per technique) ── */
const el = (name: string, seq: number, action: string, parent?: string, pas?: string) =>
  `<steps><actionType>${action}</actionType><customElement>${pas ? `<parameters><input>true</input><name>PriceAdjustmentScheduleId</name><output>false</output><type>Parameter</type><value>${pas}</value></parameters>` : ""}<parameters><input>true</input><name>X</name><output>false</output><type>Literal</type><value>1</value></parameters></customElement><label>${name}</label><name>${name}</name>${parent ? `<parentStep>${parent}</parentStep>` : ""}<sequenceNumber>${seq}</sequenceNumber><stepType>BusinessKnowledgeModel</stepType></steps>`;
const group = (name: string, seq: number) => `<steps><label>${name} Label</label><name>${name}</name><sequenceNumber>${seq}</sequenceNumber><stepType>ListGroup</stepType></steps>`;
const filter = (name: string, parent: string, field = "SellingModelType", value = "&apos;TermDefined&apos;") => `<steps><advancedCondition><conditionLogic>1</conditionLogic><criteria><operator>Equals</operator><sequenceNumber>1</sequenceNumber><sourceFieldName>${field}</sourceFieldName><value>${value}</value><valueType>Literal</valueType></criteria></advancedCondition><label>${name}</label><name>${name}</name><parentStep>${parent}</parentStep><sequenceNumber>1</sequenceNumber><stepType>AdvancedListFilter</stepType></steps>`;
const constant = (name: string, value: string) => `<variables><collection>false</collection><dataType>Text</dataType><name>${name}</name><type>Constant</type><value>${value}</value></variables>`;

function defaultXml(include = { tier: true, volume: true, attribute: true, bundle: true, manual: true }) {
  let seq = 0;
  const top: string[] = [el("Settings", ++seq, "PricingSettings"), el("PriceBook", ++seq, "ListPrice")];
  const tech = (on: boolean, g: string, action: string, pas?: string) => { if (!on) return; top.push(group(g, ++seq), filter(`${g}F`, g, "ItemPricingSource", "&apos;LastTransaction&apos;"), el(`${g}El`, 2, action, g, pas)); };
  tech(include.attribute, "Attr", "AttributeDiscount", "AttributePASIdConstant");
  tech(include.bundle, "Bundle", "BundleDiscount", "BundlePASIdConstant");
  tech(include.volume, "Vol", "VolumeDiscount", "VolumePASIdConstant");
  tech(include.tier, "Tier", "VolumeTierDiscount", "TierPASIdConstant");
  if (include.manual) top.push(group("Manual", ++seq), filter("ManualF", "Manual"), el("ManualPct", 2, "ManualDiscount", "Manual"), el("ManualAmt", 3, "ManualDiscount", "Manual"));
  top.push(group("Subs", ++seq), filter("SubsF", "Subs"), el("SubsEl", 2, "SubscriptionPricing", "Subs"), el("Totals", ++seq, "GroupingAndAggregatePricing"));
  return `<?xml version="1.0" encoding="UTF-8"?>
<ExpressionSetDefinition xmlns="http://soap.sforce.com/2006/04/metadata">
    <contextDefinitions>OrgContext</contextDefinitions>
    <description>Default</description>
    <label>Org Default</label>
    <processType>DefaultPricing</processType>
    <versions>
        <decimalScale>2</decimalScale>
        <description>Default</description>
        <expressionSetDefinition>Org_Default</expressionSetDefinition>
        <fullName>Org_Default_V2</fullName>
        <label>Org Default V2</label>
        <rank>2</rank>
        <startDate>2024-01-01T00:00:00.000Z</startDate>
        <status>Active</status>
        ${top.join("\n        ")}
        ${constant("TierPASIdConstant", "84X000000000001AAA")}${constant("VolumePASIdConstant", "84X000000000002AAA")}${constant("AttributePASIdConstant", "84X000000000003AAA")}${constant("BundlePASIdConstant", "84X000000000004AAA")}
        <versionNumber>2</versionNumber>
    </versions>
</ExpressionSetDefinition>
`;
}
const DEFAULT = defaultXml();

const P1 = { id: "01t000000000001AAA", name: "Setup Service" }, P2 = { id: "01t000000000002AAA", name: "Install Service" }, P3 = { id: "01t000000000003AAA", name: "Laptop" };
const scope = (s: Partial<ResolvedScope> = {}): ResolvedScope => ({ products: [], excludedProducts: [], sources: [], sellingModelTypes: [], quantity: null, problems: [], ...s });
const native = (technique: string, id = `n-${technique}`) => ({ id, type: "native", technique, description: "" });
const custom = (id: string, op: Record<string, unknown>, sc: Record<string, unknown> = {}) => ({ id, type: "custom", name: id, description: `${id} op`, op, scope: { productNames: [], excludeProductNames: [], productFields: [], sellingModelTypes: [], quantity: null, ...sc } });

function build(raw: Record<string, unknown>, scopes: Record<string, ResolvedScope> = {}, xml = DEFAULT) {
  const { requirement, problems } = readRequirement({ procedureName: "Test Proc", summary: "s", questions: [], notes: [], ...raw });
  assert.deepEqual(problems, []);
  const r = buildUnifiedProcedure({ defaultXml: xml, requirement, scopes, apiName: "Test_Proc", label: "Test Proc", description: "s", startDate: "2026-12-15T00:00:00.000Z" });
  return { r, requirement };
}
const tops = (xml: string) => readSteps(xml).filter(s => !s.parent).sort((a, b) => a.sequence - b.sequence).map(s => s.name);
const oneProcedure = (xml: string) => assert.equal((xml.match(/<versions>/g) ?? []).length, 1);
const verifies = (xml: string, r: ReturnType<typeof buildUnifiedProcedure>) => assert.deepEqual(verifyUnified(DEFAULT, xml, r), { ok: true, problems: [] });

/* ── 12 scenarios ── */

test("1. tier only: one procedure keeps the tier step, leaves the other techniques out", () => {
  const { r } = build({ operations: [native("tier")] });
  assert.deepEqual(r.errors, []);
  oneProcedure(r.xml);
  assert.deepEqual(tops(r.xml), ["Settings", "PriceBook", "Tier", "Subs", "Totals"]);
  assert.deepEqual(r.removed.map(x => x.technique).sort(), ["attribute", "bundle", "manualDiscount", "volume"]);
  verifies(r.xml, r);
});

test("2. volume only", () => {
  const { r } = build({ operations: [native("volume")] });
  assert.deepEqual(tops(r.xml), ["Settings", "PriceBook", "Vol", "Subs", "Totals"]);
  verifies(r.xml, r);
});

test("3. attribute only", () => {
  const { r } = build({ operations: [native("attribute")] });
  assert.deepEqual(tops(r.xml), ["Settings", "PriceBook", "Attr", "Subs", "Totals"]);
});

test("4. bundle only", () => {
  const { r } = build({ operations: [native("bundle")] });
  assert.deepEqual(tops(r.xml), ["Settings", "PriceBook", "Bundle", "Subs", "Totals"]);
});

test("5. formula only, every product: group after list price, before subscription", () => {
  const { r } = build({ operations: [custom("markup", { kind: "formula", formula: "List Price * 1.18" })] }, { markup: scope() });
  assert.deepEqual(r.errors, []);
  const t = tops(r.xml);
  assert.equal(t.length, 5);
  assert.deepEqual([t[0], t[1], t[3], t[4]], ["Settings", "PriceBook", "Subs", "Totals"]);
  assert.match(r.xml, /<value>IF\(NetUnitPrice == 0, 0, ListPrice \* 1\.18\)<\/value>/);
  assert.match(r.xml, /<label>All Products<\/label>/);
  verifies(r.xml, r);
});

test("6. manual discount only keeps both manual elements", () => {
  const { r } = build({ operations: [native("manualDiscount")] });
  assert.deepEqual(tops(r.xml), ["Settings", "PriceBook", "Manual", "Subs", "Totals"]);
  assert.ok(r.keptSteps.includes("ManualPct") && r.keptSteps.includes("ManualAmt"));
});

test("7. tier + 10% off for service products: discount filtered to the resolved products, after the tier step", () => {
  const { r } = build({ operations: [native("tier"), custom("svc", { kind: "percentDiscount", percent: 10, basis: "NetUnitPrice" }, { productFields: [{ field: "Family", value: "Service" }] })] }, { svc: scope({ products: [P1, P2] }) });
  assert.deepEqual(r.errors, []);
  const t = tops(r.xml);
  assert.equal(t.indexOf("Tier") + 1, t.findIndex(n => n.startsWith("Unified_01")));
  assert.match(r.xml, /<conditionLogic>\(1 OR 2\) AND 3<\/conditionLogic>/);
  assert.match(r.xml, /&apos;01t000000000001AAA&apos;/);
  assert.match(r.xml, /<value>IF\(NetUnitPrice == 0, 0, NetUnitPrice \* 0\.9\)<\/value>/);
  verifies(r.xml, r);
});

test("8. volume + attribute + quantity-conditioned formula", () => {
  const { r } = build({ operations: [native("volume"), native("attribute"), custom("bulk", { kind: "amountDiscount", amount: 5, basis: "ListPrice" }, { productNames: ["Laptop"], quantity: { operator: ">=", value: 10 } })] }, { bulk: scope({ products: [P3], quantity: { operator: ">=", value: 10 } }) });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(tops(r.xml).filter(n => !n.startsWith("Unified")), ["Settings", "PriceBook", "Attr", "Vol", "Subs", "Totals"]);
  assert.match(r.xml, /IF\(NetUnitPrice == 0, 0, IF\(LineItemQuantity &gt;= 10, MAX\(ListPrice - 5, 0\), NetUnitPrice\)\)/);
});

test("9. bundle + discount on one-time lines only (selling model filter)", () => {
  const { r } = build({ operations: [native("bundle"), custom("ot", { kind: "percentDiscount", percent: 5, basis: "NetUnitPrice" }, { sellingModelTypes: ["OneTime"] })] }, { ot: scope({ sellingModelTypes: ["OneTime"] }) });
  assert.deepEqual(r.errors, []);
  assert.match(r.xml, /<sourceFieldName>SellingModelType<\/sourceFieldName><value>&apos;OneTime&apos;<\/value>/);
  assert.match(r.xml, /<conditionLogic>1 AND 2<\/conditionLogic>/);
});

test("10. every technique + several custom operations: one procedure, custom groups in the requirement's order, numbered 1..n", () => {
  const ops = [native("attribute"), native("bundle"), native("volume"), native("tier"), native("manualDiscount"),
    custom("first", { kind: "percentDiscount", percent: 10, basis: "NetUnitPrice" }), custom("second", { kind: "formula", formula: "MAX(Net Unit Price, Unit Cost * 1.1)" })];
  const { r } = build({ operations: ops }, { first: scope(), second: scope() });
  assert.deepEqual(r.errors, []);
  oneProcedure(r.xml);
  assert.deepEqual(r.removed, []);
  const t = tops(r.xml);
  assert.deepEqual(t, ["Settings", "PriceBook", "Attr", "Bundle", "Vol", "Tier", "Manual", "Unified_01_first", "Unified_02_second", "Subs", "Totals"]);
  assert.deepEqual(readSteps(r.xml).filter(s => !s.parent).map(s => s.sequence).sort((a, b) => a - b), t.map((_, i) => i + 1));
  assert.match(r.xml, /<fullName>Test_Proc_V1<\/fullName>/);
  assert.match(r.xml, /<status>Draft<\/status>/);
  assert.ok(r.xml.includes(UNIFIED_MARKER));
  assert.match(r.xml, /<contextDefinitions>OrgContext<\/contextDefinitions>/);
  verifies(r.xml, r);
});

test("11. a requested technique the default doesn't have is reported missing, nothing built", () => {
  const xml = defaultXml({ tier: true, volume: true, attribute: true, bundle: false, manual: true });
  const { r } = build({ operations: [native("tier"), native("bundle")] }, {}, xml);
  assert.deepEqual(r.missing, ["bundle"]);
  assert.equal(r.xml, "");
  assert.match(r.errors[0], /Bundle-based pricing isn't in this org's default/);
});

test("12. ambiguous requirement: questions are kept; invalid operations are rejected, not faked", () => {
  const { requirement, problems } = readRequirement({
    procedureName: "X", questions: ["Which products are services?"],
    operations: [native("loyalty"), custom("bad", { kind: "percentDiscount", percent: 150 }), custom("ok", { kind: "formula", formula: "List Price" })],
  });
  assert.deepEqual(requirement.questions, ["Which products are services?"]);
  assert.equal(requirement.operations.length, 1);
  assert.equal(problems.length, 2);
  const r = buildUnifiedProcedure({ defaultXml: DEFAULT, requirement, scopes: { ok: scope({ problems: ["No active product is called \"Foo\"."] }) }, apiName: "X", label: "X", description: "", startDate: "2026-12-15T00:00:00.000Z" });
  assert.equal(r.xml, "");
  assert.match(r.errors[0], /Foo/);
});

/* ── helpers ── */

test("an invalid formula is reported with its error", () => {
  const { requirement } = readRequirement({ procedureName: "X", operations: [custom("f", { kind: "formula", formula: "Price Of Gold * 2" })] });
  const r = buildUnifiedProcedure({ defaultXml: DEFAULT, requirement, scopes: { f: scope() }, apiName: "X", label: "X", description: "", startDate: "2026-12-15T00:00:00.000Z" });
  assert.equal(r.xml, "");
  assert.match(r.errors[0], /isn't valid/);
});

test("verifyUnified catches missing, extra, duplicate and not-left-out steps", () => {
  const { r } = build({ operations: [native("tier")] });
  assert.equal(verifyUnified(DEFAULT, DEFAULT, r).ok, false);
  const dropped = r.xml.replace(/<steps><actionType>VolumeTierDiscount[\s\S]*?<\/steps>/, "");
  assert.match(verifyUnified(DEFAULT, dropped, r).problems.join(" "), /TierEl/);
});

test("scheduleRefs reads each technique's schedule from the default's constants; defaultTechniques maps steps", () => {
  const refs = scheduleRefs(DEFAULT);
  assert.deepEqual(refs.map(x => `${x.technique}:${x.scheduleId}`).sort(), ["attribute:84X000000000003AAA", "bundle:84X000000000004AAA", "tier:84X000000000001AAA", "volume:84X000000000002AAA"]);
  assert.deepEqual(defaultTechniques(DEFAULT), { tier: ["Tier"], volume: ["Vol"], attribute: ["Attr"], bundle: ["Bundle"], manualDiscount: ["Manual"] });
});

test("operationFormula, api names, AI message and JSON reading", () => {
  assert.equal(operationFormula({ kind: "percentDiscount", percent: 12.5, basis: "ListPrice" }, null), "List Price * 0.875");
  assert.equal(operationFormula({ kind: "amountDiscount", amount: -20, basis: "NetUnitPrice" }, { operator: "<", value: 3 }), "IF(Quantity < 3, Net Unit Price + 20, Net Unit Price)");
  assert.equal(unifiedApiName("Enterprise Q4 – Pricing!"), "Enterprise_Q4_Pricing");
  assert.equal(unifiedApiName("2026 deals"), "P_2026_deals");
  assert.match(userMessage("req", [{ question: "Q?", answer: "A" }]), /Answers to your earlier questions:\n- Q\?\n {2}A/);
  assert.deepEqual(extractJson("Here: {\"a\":1} done"), { a: 1 });
  assert.throws(() => extractJson("no json"));
});

test("requirement without a name or operations is a problem", () => {
  const { problems } = readRequirement({});
  assert.ok(problems.some(p => /name/.test(p)) && problems.some(p => /No pricing operation/.test(p)));
  const req: Requirement = readRequirement({ procedureName: "A", operations: [native("tier"), native("tier")] }).requirement;
  assert.equal(req.operations.length, 1);
});

test("a negative percentage is an uplift: Software term lines priced at net × 1.05", () => {
  const { r } = build({ operations: [custom("up", { kind: "percentDiscount", percent: -5, basis: "NetUnitPrice" }, { sellingModelTypes: ["TermDefined"] })] }, { up: scope({ sellingModelTypes: ["TermDefined"] }) });
  assert.deepEqual(r.errors, []);
  assert.match(r.xml, /<value>IF\(NetUnitPrice == 0, 0, NetUnitPrice \* 1\.05\)<\/value>/);
});

test("exclusion: every product except one = a 'Product not equal' condition AND-ed into the line filter", () => {
  const { r } = build({ operations: [custom("ex", { kind: "percentDiscount", percent: 5, basis: "NetUnitPrice" }, { excludeProductNames: ["Laptop"] })] }, { ex: scope({ excludedProducts: [P3] }) });
  assert.deepEqual(r.errors, []);
  assert.match(r.xml, /<conditionLogic>1 AND 2<\/conditionLogic><criteria><operator>NotEquals<\/operator><sequenceNumber>1<\/sequenceNumber><sourceFieldName>Product<\/sourceFieldName><value>&apos;01t000000000003AAA&apos;/);
});

test("OR inside products, AND across products / selling model / exclusions", () => {
  const { r } = build({ operations: [custom("mix", { kind: "percentDiscount", percent: 5, basis: "NetUnitPrice" }, { sellingModelTypes: ["OneTime", "TermDefined"] })] }, { mix: scope({ products: [P1, P2], sellingModelTypes: ["OneTime", "TermDefined"], excludedProducts: [P3] }) });
  assert.match(r.xml, /<conditionLogic>\(1 OR 2\) AND \(3 OR 4\) AND 5 AND 6<\/conditionLogic>/);
});

test("quantity range (between) is one inclusive condition", () => {
  const ok = readRequirement({ procedureName: "R", operations: [custom("mid", { kind: "amountDiscount", amount: 50, basis: "NetUnitPrice" }, { quantity: { operator: "between", value: 2, to: 5 } })] });
  assert.deepEqual(ok.problems, []);
  const op = ok.requirement.operations[0];
  assert.ok(op.type === "custom");
  assert.deepEqual(op.scope.quantity, { operator: "between", value: 2, to: 5 });
  assert.equal(operationFormula(op.op, op.scope.quantity), "IF(Quantity >= 2, IF(Quantity <= 5, MAX(Net Unit Price - 50, 0), Net Unit Price), Net Unit Price)");
  assert.equal(quantityText(op.scope.quantity), "Quantity 2–5");
  const bad = readRequirement({ procedureName: "R", operations: [custom("x", { kind: "amountDiscount", amount: 5, basis: "NetUnitPrice" }, { quantity: { operator: "between", value: 5, to: 2 } })] });
  assert.ok(bad.problems.some(p => /quantity condition/.test(p)));
});

test("scope conditions it can't use are reported, not dropped", () => {
  const { problems } = readRequirement({
    procedureName: "Term_Rule",
    operations: [custom("op-1", { kind: "percentDiscount", percent: 10, basis: "ListPrice" }, { sellingModelTypes: ["TermDefined", "Monthly"], subscriptionTerm: { operator: ">=", value: 12 } })],
  });
  assert.ok(problems.some(p => p.includes("subscriptionTerm") && p.includes("inside the formula")));
  assert.ok(problems.some(p => p.includes('unknown selling model "Monthly"')));
});

test("formulas that read Unit Cost warn that blank values give no price", () => {
  const { requirement, problems } = readRequirement({ procedureName: "Cost_Plus", operations: [custom("op-1", { kind: "formula", formula: "MAX(Unit Cost * 1.3, List Price * 0.9)" })] });
  assert.deepEqual(problems, []);
  assert.ok(requirement.notes.some(n => n.includes("Unit Cost") && n.includes("NO price")));
});

test("a later list-price rule that replaces an earlier rule's price is reported", () => {
  const { requirement } = readRequirement({ procedureName: "Overlap", operations: [
    custom("op-1", { kind: "percentDiscount", percent: 12, basis: "ListPrice" }, { productNames: ["Mouse"], quantity: { operator: "=", value: 10 } }),
    custom("op-2", { kind: "percentDiscount", percent: 3, basis: "ListPrice" }, { productFields: [{ field: "Family", value: "Hardware" }] }),
    custom("op-3", { kind: "formula", formula: "IF(Quantity = 10, Net Unit Price, List Price * 0.97)" }, { productNames: ["Mouse"] }),
    custom("op-4", { kind: "percentDiscount", percent: 5, basis: "ListPrice" }, { productNames: ["Mouse"], quantity: { operator: "<", value: 10 } }),
  ] });
  const mouse = { id: "01tMOUSE", name: "Mouse" }, desk = { id: "01tDESK", name: "Desktop" };
  const sc = (products: typeof mouse[], quantity: unknown = null): ResolvedScope => ({ products, excludedProducts: [], sources: [], sellingModelTypes: [], quantity: quantity as ResolvedScope["quantity"], problems: [] });
  const w = overwriteWarnings(requirement.operations, { "op-1": sc([mouse], { operator: "=", value: 10 }), "op-2": sc([mouse, desk]), "op-3": sc([mouse]), "op-4": sc([mouse], { operator: "<", value: 10 }) });
  assert.equal(w.filter(x => x.includes('"op-1"')).length, 1, w.join("\n"));
  assert.ok(w[0].includes('"op-2"') && w[0].includes("Mouse at quantity 10") && !w[0].includes("Desktop"));
  assert.ok(!w.some(x => x.startsWith('"op-3"')), "IF guard reading Net Unit Price is not a replacement");
  assert.ok(!w.some(x => x.startsWith('"op-4"') && x.includes('"op-1"')), "quantity < 10 never meets quantity = 10");
});

test("amounts taken off never make a price negative", () => {
  assert.equal(operationFormula({ kind: "amountDiscount", amount: 50, basis: "NetUnitPrice" }, null), "MAX(Net Unit Price - 50, 0)");
  const { requirement } = readRequirement({ procedureName: "N", operations: [custom("raw", { kind: "formula", formula: "Net Unit Price - 50" }), custom("safe", { kind: "formula", formula: "MAX(List Price - 300, 0)" }), custom("charm", { kind: "formula", formula: "ROUND(List Price / 100, 0) * 100 - 1" })] });
  assert.equal(requirement.notes.filter(n => n.includes("NEGATIVE")).length, 2);
  assert.ok(requirement.notes.some(n => n.startsWith('"raw"') && n.includes("NEGATIVE")));
});

test("the round-down idiom isn't reported as a negative price", () => {
  const f = "IF(ROUND(List Price * 0.88 / 5, 0) * 5 > List Price * 0.88, ROUND(List Price * 0.88 / 5, 0) * 5 - 5, ROUND(List Price * 0.88 / 5, 0) * 5)";
  const { requirement } = readRequirement({ procedureName: "R", operations: [custom("down", { kind: "formula", formula: f })] });
  assert.ok(!requirement.notes.some(n => n.includes("NEGATIVE")));
});

/* ── Native first: quantity bands and bundle adjustments carried by native operations ── */

test("native volume bands are read with their products and quantities (no formula)", () => {
  const { requirement, problems } = readRequirement({ procedureName: "Q", operations: [{ id: "op-1", type: "native", technique: "volume", name: "Laptop bands", scope: { productNames: ["Laptop"] },
    bands: [{ from: 21, to: null, kind: "Percentage", value: 30 }, { from: 1, to: 10, kind: "Percentage", value: 20 }] }] });
  assert.deepEqual(problems, []);
  const op = requirement.operations[0];
  assert.ok(op.type === "native" && op.technique === "volume" && op.rows?.bands);
  assert.deepEqual(op.rows!.bands!.map(b => [b.from, b.to, b.value]), [[1, 10, 20], [21, null, 30]], "sorted by quantity");
  assert.deepEqual(op.rows!.scope!.productNames, ["Laptop"]);
});

test("bad bands are reported, never created", () => {
  const read = (bands: unknown[], scope: unknown = { productNames: ["Laptop"] }) => readRequirement({ procedureName: "Q", operations: [{ type: "native", technique: "volume", scope, bands }] }).problems.join(" ");
  assert.match(read([{ from: 1, to: 10, kind: "Percentage", value: 20 }, { from: 5, to: null, kind: "Percentage", value: 30 }]), /overlap/);
  assert.match(read([{ from: 1, to: null, kind: "Percentage", value: 120 }]), /over 100/);
  assert.match(read([{ from: 1, to: null, kind: "Amount", value: -5 }]), /0 or more/);
  assert.match(read([{ from: 1, to: null, kind: "Percentage", value: 10 }], {}), /name the products/);
  assert.match(read([{ from: 1, to: null, kind: "Percentage", value: 10 }], { productNames: ["Laptop"], quantity: { operator: ">=", value: 5 } }), /bands are the quantity condition/);
});

test("several native operations of one technique with their own rows are all kept; plain duplicates are merged", () => {
  const { requirement } = readRequirement({ procedureName: "Q", operations: [
    { type: "native", technique: "volume", scope: { productNames: ["Laptop"] }, bands: [{ from: 5, to: null, kind: "Percentage", value: 10 }] },
    { type: "native", technique: "volume", scope: { productNames: ["Mouse"] }, bands: [{ from: 10, to: null, kind: "Override", value: 5 }] },
    { type: "native", technique: "manualDiscount" }, { type: "native", technique: "manualDiscount" },
  ] });
  assert.equal(requirement.operations.length, 3);
});

test("a whole-bundle price keeps the volume step (Salesforce stores it as a volume band)", () => {
  const { requirement, problems } = readRequirement({ procedureName: "B", operations: [{ type: "native", technique: "bundle",
    bundle: { bundleName: "Desk Kit", components: [{ productName: "Mouse", kind: "Percentage", value: 10 }], whole: { kind: "Amount", value: 100 } } }] });
  assert.deepEqual(problems, []);
  assert.deepEqual(requirement.operations.map(o => o.type === "native" ? o.technique : o.type), ["bundle", "volume"]);
  const b = requirement.operations[0];
  assert.ok(b.type === "native" && b.rows?.bundle?.components[0].parentName === null && b.rows.bundle.whole?.value === 100);
});

test("a later List Price formula warns that it replaces the native band price", () => {
  const { requirement } = readRequirement({ procedureName: "Q", operations: [
    { id: "op-1", type: "native", technique: "volume", name: "Laptop bands", scope: { productNames: ["Laptop"] }, bands: [{ from: 10, to: null, kind: "Percentage", value: 15 }] },
    { id: "op-2", type: "custom", name: "Laptop fixed", op: { kind: "formula", formula: "List Price * 0.9" }, scope: { productNames: ["Laptop"] } },
    { id: "op-3", type: "custom", name: "Round", op: { kind: "formula", formula: "ROUND(Net Unit Price / 10, 0) * 10" }, scope: { productNames: ["Laptop"] } },
  ] });
  const laptop = { id: "01t000000000001AAA", name: "Laptop" };
  const sc = (): ResolvedScope => ({ products: [laptop], excludedProducts: [], sources: [], sellingModelTypes: [], quantity: null, problems: [] });
  const w = overwriteWarnings(requirement.operations, { "op-1": sc(), "op-2": sc(), "op-3": sc() });
  assert.equal(w.length, 1, w.join("\n"));
  assert.ok(w[0].startsWith('"Laptop fixed"') && w[0].includes('"Laptop bands"') && w[0].includes("quantity 10 or more"));
});

test("a reviewed requirement sent back for Create keeps its native rows", () => {
  const first = readRequirement({ procedureName: "Q", operations: [
    { id: "op-1", type: "native", technique: "volume", scope: { productNames: ["Mouse"] }, bands: [{ from: 1, to: 10, kind: "Percentage", value: 10 }] },
    { id: "op-2", type: "native", technique: "bundle", bundle: { bundleName: "Desk Kit", components: [{ productName: "Mouse", kind: "Amount", value: 2 }], whole: null } },
  ] }).requirement;
  const again = readRequirement(JSON.parse(JSON.stringify(first)));
  assert.deepEqual(again.problems, []);
  assert.deepEqual(again.requirement.operations, first.operations);
});

/* ── Rep discounts kept, empty bundle operations dropped ── */
const fixed = (ops: unknown[], extra: Record<string, unknown> = {}) => readRequirement({ procedureName: "P", operations: ops, ...extra });
const fx = { id: "op-1", type: "custom", name: "Round", description: "", op: { kind: "formula", formula: "ROUND(Net Unit Price / 500, 0) * 500" }, scope: { productNames: ["A"] } };

test("rep discount: kept when the AI leaves it out and the default procedure has the step", () => {
  const r = withRepDiscounts(fixed([fx]).requirement, true);
  assert.equal(r.operations[0].type === "native" && r.operations[0].technique, "manualDiscount");
  assert.equal(r.operations.length, 2);
  assert.ok(r.notes.includes(REP_DISCOUNT_NOTE));
});

test("rep discount: not added when the user said reps can't discount, when already there, or when the default has no step", () => {
  assert.equal(withRepDiscounts(fixed([fx], { repDiscounts: false }).requirement, true).operations.length, 1);
  assert.equal(withRepDiscounts(fixed([fx]).requirement, false).operations.length, 1);
  const already = fixed([{ id: "op-m", type: "native", technique: "manualDiscount", description: "" }, fx]).requirement;
  assert.equal(withRepDiscounts(already, true).operations.length, 2);
});

test("bundle with no adjustment is dropped with a note instead of blocking Create", () => {
  const { requirement, problems } = fixed([{ id: "op-1", type: "native", technique: "bundle", description: "", bundle: { bundleName: "Kit", components: [], whole: null } }, fx]);
  assert.deepEqual(problems, []);
  assert.equal(requirement.operations.length, 1);
  assert.ok(requirement.notes.some(n => n.startsWith("Kit: no bundle adjustment")));
});

test("attribute prices from the requirement are kept as the product's attribute rules", () => {
  const { requirement, problems } = readRequirement({ procedureName: "X", operations: [
    { id: "a1", type: "native", technique: "attribute", attribute: { productName: "Chair", rules: [
      { attribute: "Color", option: "Grey", direction: "charge", method: "amount", value: 30 },
      { conditions: [{ attribute: "Color", option: "Black" }, { attribute: "Armrest", option: "Fixed" }], direction: "discount", method: "percent", value: 10 },
    ] } },
    { id: "a2", type: "native", technique: "attribute", attribute: { productName: "Desk", rules: [{ attribute: "Finish", option: "Oak", method: "percent", value: 150 }] } },
  ] });
  const op = requirement.operations[0] as Extract<(typeof requirement.operations)[number], { type: "native" }>;
  assert.equal(op.rows?.attribute?.productName, "Chair");
  assert.deepEqual(op.rows?.attribute?.rules.map(describeAttributeRule), ["Color = Grey: +30", "Color = Black and Armrest = Fixed: 10% off"]);
  assert.equal(requirement.operations.length, 1);
  assert.ok(problems.some(p => p.includes("Desk")));
});

test("several bundles packed into one bundle operation are split, one operation per bundle", () => {
  const { requirement, problems } = readRequirement({
    procedureName: "P", summary: "s", questions: [], notes: [],
    operations: [{ id: "op-5", type: "native", technique: "bundle", description: "",
      bundle: { bundleName: "Kit A", components: [{ productName: "Hub", kind: "Percentage", value: 10 }], whole: null,
        additionalBundles: [
          { bundleName: "Kit B", components: [{ productName: "Lock", kind: "Amount", value: 300 }, { productName: "Battery", kind: "Override", value: 500 }], whole: null },
          { bundleName: "Kit C", components: [{ productName: "Display", kind: "Percentage", value: 5 }], whole: null },
        ] } }],
  });
  assert.deepEqual(problems, []);
  const bundles = requirement.operations.map(o => (o.type === "native" ? o.rows?.bundle?.bundleName : null));
  assert.deepEqual(bundles, ["Kit A", "Kit B", "Kit C"]);
  assert.deepEqual(requirement.operations.map(o => o.id), ["op-5", "op-5-2", "op-5-3"]);
  const b = requirement.operations[1];
  assert.equal(b.type === "native" ? b.rows?.bundle?.components.length : 0, 2);
});

test("a single bundle operation is left as it is", () => {
  const { requirement } = readRequirement({ procedureName: "P", summary: "s", questions: [], notes: [],
    operations: [{ id: "op-1", type: "native", technique: "bundle", description: "", bundle: { bundleName: "Kit A", components: [{ productName: "Hub", kind: "Percentage", value: 10 }], whole: null } }] });
  assert.equal(requirement.operations.length, 1);
});
