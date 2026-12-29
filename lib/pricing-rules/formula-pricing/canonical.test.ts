/**
 * One canonical combined procedure per org; create / edit / delete of formulas = a new version of THAT procedure with
 * exactly the current formula groups (no duplicates, default steps intact). Pure tests (no Salesforce).
 * Run: npx tsx --test lib/pricing-rules/formula-pricing/canonical.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildCombinedProcedure, readSteps, verifyCombined } from "./combined";
import { idHash, ruleGroupName, ruleMarker, validateRules, type FormulaRule } from "./design";
import { chooseCanonical } from "./server/combinedProcedure";
import { readRules } from "./server/formulaProcedure";

const el = (name: string, seq: number, action: string, parent?: string) =>
  `<steps><actionType>${action}</actionType><customElement><parameters><input>true</input><name>X</name><output>false</output><type>Literal</type><value>1</value></parameters></customElement><label>${name}</label><name>${name}</name>${parent ? `<parentStep>${parent}</parentStep>` : ""}<sequenceNumber>${seq}</sequenceNumber><stepType>BusinessKnowledgeModel</stepType></steps>`;
const group = (name: string, seq: number) => `<steps><label>${name}</label><name>${name}</name><sequenceNumber>${seq}</sequenceNumber><stepType>ListGroup</stepType></steps>`;
const DEFAULT = `<?xml version="1.0" encoding="UTF-8"?>
<ExpressionSetDefinition xmlns="http://soap.sforce.com/2006/04/metadata">
    <contextDefinitions>Ctx</contextDefinitions>
    <description>Org default</description>
    <label>Org Default</label>
    <versions>
        <expressionSetDefinition>Org_Default</expressionSetDefinition>
        <fullName>Org_Default_V2</fullName>
        <label>Org Default V2</label>
        <rank>2</rank>
        <startDate>2024-01-01T00:00:00.000Z</startDate>
        <status>Active</status>
        ${el("PriceBook", 1, "ListPrice")}
        ${group("Manual", 2)}
        ${el("ManualEl", 1, "ManualDiscount", "Manual")}
        ${group("Subs", 3)}
        ${el("SubsEl", 1, "SubscriptionPricing", "Subs")}
        ${el("Totals", 4, "GroupingAndAggregatePricing")}
        <versionNumber>2</versionNumber>
    </versions>
</ExpressionSetDefinition>
`;
const P1 = { id: "01t000000000001AAA", name: "Laptop" };
const P2 = { id: "01t000000000002AAA", name: "Mouse" };
const A: FormulaRule = { id: "rule-a", name: "Laptop markup", formula: "List Price * 1.1", products: [P1] };
const B: FormulaRule = { id: "rule-b", name: "Bulk", formula: "IF(Quantity >= 5, Net Unit Price * 0.9, Net Unit Price)", products: [] };
const C: FormulaRule = { id: "rule-c", name: "Mouse cap", formula: "MIN(List Price * 1.2, 1100)", products: [P2] };
const build = (rules: FormulaRule[], v: number) => buildCombinedProcedure({ defaultXml: DEFAULT, rules, apiName: "Canon", label: "Canon", versionNumber: v, startDate: "2026-12-11T00:00:00.000Z", description: "x", status: "Draft" });
const groupsOf = (xml: string) => readSteps(xml).filter(s => !s.parent && /_[0-9a-z]{7}$/.test(s.name)).map(s => s.name);
const raw = (xml: string, name: string) => readSteps(xml).filter(s => s.name === name || s.parent === name).map(s => s.raw.replace(/<sequenceNumber>\d+<\/sequenceNumber>/, "")).join("");

test("1+4. creating formulas: one group per enabled formula, all in the same procedure, default steps intact", () => {
  const v1 = build([A], 1);
  assert.deepEqual(groupsOf(v1.xml), [ruleGroupName(A)]);
  const v2 = build([A, B, C], 2);
  assert.deepEqual(groupsOf(v2.xml), [A, B, C].map(ruleGroupName));
  assert.deepEqual(verifyCombined(DEFAULT, v2.xml, v2.addedSteps.map(s => s.name)).problems, []);
  assert.match(v2.xml, /<expressionSetDefinition>Canon<\/expressionSetDefinition>/);
  assert.match(v2.xml, /<status>Draft<\/status>/); // deployed inactive, activated only after verification
  assert.match(raw(v2.xml, ruleGroupName(A)), new RegExp(ruleMarker(A.id).replace(/[[\]]/g, "\\$&")));
});

test("2+5. editing a formula updates ITS group only (same group name), no copy is appended", () => {
  const before = build([A, B, C], 2);
  const edited = { ...A, name: "Laptop markup (renamed)", formula: "List Price * 1.15" };
  const after = build([edited, B, C], 3);
  assert.equal(groupsOf(after.xml).length, 3);
  assert.equal(ruleGroupName(edited).split("_").pop(), ruleGroupName(A).split("_").pop()); // stable id → same hash
  assert.match(raw(after.xml, ruleGroupName(edited)), /ListPrice \* 1\.15/);
  assert.doesNotMatch(after.xml, /ListPrice \* 1\.1</);
  // Unaffected groups are byte-for-byte the same (except their top-level position number).
  for (const r of [B, C]) assert.equal(raw(after.xml, ruleGroupName(r)), raw(before.xml, ruleGroupName(r)));
  assert.deepEqual(verifyCombined(DEFAULT, after.xml, after.addedSteps.map(s => s.name)).problems, []);
});

test("3. deleting (or switching off) a formula removes only its steps; the default and other groups stay", () => {
  const before = build([A, B, C], 3);
  for (const rules of [[B, C], [{ ...A, enabled: false }, B, C]]) {
    const after = build(rules, 4);
    assert.deepEqual(groupsOf(after.xml), [B, C].map(ruleGroupName));
    assert.equal(readSteps(after.xml).filter(s => s.name.startsWith(ruleGroupName(A))).length, 0);
    for (const r of [B, C]) assert.equal(raw(after.xml, ruleGroupName(r)), raw(before.xml, ruleGroupName(r)));
    assert.deepEqual(verifyCombined(DEFAULT, after.xml, after.addedSteps.map(s => s.name)).problems, []);
  }
});

test("5+8. rebuilding never duplicates default steps or formula groups", () => {
  const twice = build([A, B], 5);
  const names = readSteps(twice.xml).map(s => s.name);
  assert.equal(new Set(names).size, names.length);
  assert.equal(readSteps(twice.xml).filter(s => s.name === "ManualEl").length, 1);
  // Reordering keeps the same groups, in the new order.
  assert.deepEqual(groupsOf(build([B, A], 6).xml), [B, A].map(ruleGroupName));
});

test("duplicate formulas are refused before anything reaches Salesforce, and caught again in verification", () => {
  const dup = { ...A, id: "rule-a2", name: "Laptop markup again" };
  assert.ok(validateRules([A, dup]).some(e => /#1, #2 .* identical/.test(e)));
  assert.deepEqual(validateRules([A, { ...dup, enabled: false }]), []); // a switched-off copy is fine
  // If a procedure somehow had two groups with the same formula + filter, verification reports it.
  const v = build([A, dup], 7);
  const problems = verifyCombined(DEFAULT, v.xml, v.addedSteps.map(s => s.name)).problems;
  assert.ok(problems.some(p => /duplicate/.test(p)), problems.join("; "));
});

test("12. every group recomputes the line total from its formula price", () => {
  const v = build([A], 8);
  const total = readSteps(v.xml).find(s => s.name === `${ruleGroupName(A)}Total`)!;
  assert.match(total.raw, /<value>NetUnitPrice \* LineItemQuantity<\/value>/);
  assert.match(total.raw, /<value>ItemNetTotalPrice<\/value>/);
  // 11. Formulas run after the last adjustment (manual discount) and before subscription/total steps.
  const top = readSteps(v.xml).filter(s => !s.parent).sort((a, b) => a.sequence - b.sequence).map(s => s.name);
  assert.deepEqual(top, ["PriceBook", "Manual", ruleGroupName(A), "Subs", "Totals"]);
});

test("6. the canonical procedure: plan routing wins, then the app's records, then the marker; others are extras", () => {
  const existing = new Set(["Combo_Old", "Combo_Live", "Combo_Marked"]);
  assert.deepEqual(chooseCanonical({ planRouted: ["Combo_Live"], recorded: ["Combo_Old", "Combo_Live"], marked: ["Combo_Marked"], existing }), { apiName: "Combo_Live", source: "plan", extras: ["Combo_Old", "Combo_Marked"] });
  assert.equal(chooseCanonical({ planRouted: [], recorded: ["Combo_Old"], marked: [], existing }).apiName, "Combo_Old");
  assert.equal(chooseCanonical({ planRouted: [], recorded: [], marked: ["Combo_Marked"], existing }).source, "marker");
  // A recorded name that no longer exists is skipped; nothing at all → null (first activation creates it).
  assert.equal(chooseCanonical({ planRouted: ["Gone"], recorded: ["Gone"], marked: [], existing: new Set() }).apiName, null);
});

test("15. saving keeps each formula's stable id, timestamps and on/off state", () => {
  const prev: FormulaRule[] = [{ ...A, enabled: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" }];
  const now = "2026-12-11T10:00:00.000Z";
  const same = readRules({ rules: [{ ...A }] }, prev, now);
  assert.equal(same[0].id, A.id);
  assert.equal(same[0].updatedAt, "2026-12-01T00:00:00.000Z"); // unchanged → keeps its last-modified date
  const changed = readRules({ rules: [{ ...A, formula: "List Price * 1.2", enabled: false }] }, prev, now);
  assert.equal(changed[0].createdAt, "2026-12-01T00:00:00.000Z");
  assert.equal(changed[0].updatedAt, now);
  assert.equal(changed[0].enabled, false);
  const twice = readRules({ rules: [{ ...A }, { ...A, name: "copy" }] }, prev, now);
  assert.notEqual(twice[0].id, twice[1].id); // a repeated id never makes two rules share one group
  assert.equal(idHash("rule-a"), idHash("rule-a"));
});
