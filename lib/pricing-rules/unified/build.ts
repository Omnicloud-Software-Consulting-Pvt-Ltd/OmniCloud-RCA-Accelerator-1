/**
 * Unified procedure builder: Requirement (+ the org's default pricing procedure XML + resolved scopes) → ONE procedure XML
 * and a plain preview of it. Pure (XML in, XML out), so it is unit-tested.
 *
 *  - The org's CURRENT default procedure is the base, step for step. Which steps implement which native technique is read
 *    from each step's element type (never from step names), so any org's default works.
 *  - Native techniques the requirement doesn't ask for: the top-level steps that only hold that technique's elements are
 *    left out (with everything under them). Everything else of the default (list price, derived/contract pricing,
 *    subscription, proration, totals) is kept unchanged.
 *  - A requested native technique the default doesn't contain is reported as missing — never invented.
 *  - Custom operations become one group each (container → line filter → Formula Based Pricing → line total), in the
 *    requirement's order, right before the first subscription/proration/total step (after every step that sets the unit price).
 *  - Top-level steps are renumbered 1..n; nested steps keep their numbers.
 */
import { renderStep, type DesignStep, type Param } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { ADJUSTMENT_ELEMENTS, DOWNSTREAM_ELEMENTS, readSteps, type StepInfo } from "@/lib/pricing-rules/formula-pricing/combined";
import { parseFormula } from "@/lib/pricing-rules/formula-pricing/formula";
import { NATIVE_KEYS, NATIVE_TECHNIQUES, operationFormula, type NativeTechnique, type Operation, type Requirement, type ResolvedScope } from "./model";

/** Marker at the start of every unified procedure's description (how the app recognises the procedures it generated). */
export const UNIFIED_MARKER = "[OmniCloud unified pricing]";

const NESTED = /<(customElement|advancedCondition|assignment)>[\s\S]*?<\/\1>/g;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const lit = (name: string, value: string): Param => ({ name, value, type: "Literal", input: true, output: false });

/** Replaces the step's OWN sequenceNumber (not the ones inside its criteria). */
function withSequence(raw: string, sequence: number): string {
  const kept: string[] = [];
  const masked = raw.replace(NESTED, m => { kept.push(m); return `\u0000${kept.length - 1}\u0000`; });
  return masked.replace(/<sequenceNumber>\d+<\/sequenceNumber>/, `<sequenceNumber>${sequence}</sequenceNumber>`).replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}

function topOf(steps: StepInfo[]) {
  const parentOf = new Map(steps.map(s => [s.name, s.parent]));
  return (name: string) => { let n = name, p = parentOf.get(n); for (let k = 0; p && k < 50; k++) { n = p; p = parentOf.get(n); } return n; };
}

/** Element types used under each top-level step. */
export function elementsByTopStep(steps: StepInfo[]): Map<string, Set<string>> {
  const top = topOf(steps);
  const out = new Map<string, Set<string>>();
  for (const s of steps.filter(x => !x.parent)) out.set(s.name, new Set());
  for (const s of steps) if (s.actionType) out.get(top(s.name))?.add(s.actionType);
  return out;
}

/** The native technique a top-level step implements: all of its elements belong to that one technique. Null otherwise. */
export function techniqueOf(elements: Set<string>): NativeTechnique | null {
  if (!elements.size) return null;
  for (const t of NATIVE_KEYS) if ([...elements].every(e => (NATIVE_TECHNIQUES[t].elements as readonly string[]).includes(e))) return t;
  return null;
}

/** Which native techniques the default procedure contains, and in which top-level steps. */
export function defaultTechniques(defaultXml: string): Record<NativeTechnique, string[]> {
  const steps = readSteps(defaultXml);
  const by = elementsByTopStep(steps);
  const out = Object.fromEntries(NATIVE_KEYS.map(k => [k, [] as string[]])) as Record<NativeTechnique, string[]>;
  for (const s of steps.filter(x => !x.parent).sort((a, b) => a.sequence - b.sequence)) {
    const t = techniqueOf(by.get(s.name) ?? new Set());
    if (t) out[t].push(s.name);
  }
  return out;
}

export interface BuildInput {
  defaultXml: string;
  requirement: Requirement;
  /** Resolved line scope per custom operation id. */
  scopes: Record<string, ResolvedScope>;
  apiName: string;
  label: string;
  description: string;
  startDate: string;
}

export interface PreviewStep {
  sequence: number;
  name: string;
  label: string;
  /** "default" = copied from the default procedure, "native" = a kept default step for a requested technique, "custom" = generated. */
  origin: "default" | "native" | "custom";
  technique: NativeTechnique | null;
  elements: string[];
  detail: string;
}

export interface BuildResult {
  xml: string;
  errors: string[];
  warnings: string[];
  steps: PreviewStep[];
  removed: { name: string; label: string; technique: NativeTechnique }[];
  missing: NativeTechnique[];
  addedSteps: string[];
  keptSteps: string[];
}

function customSteps(op: Extract<Operation, { type: "custom" }>, scope: ResolvedScope, taken: Set<string>, index: number): { steps: DesignStep[]; formula: string; error: string | null } {
  const formula = operationFormula(op.op, scope.quantity);
  // Lines already priced at 0 (e.g. components included in their bundle's price, free items) stay at 0.
  const f = parseFormula(zeroGuard(formula));
  if (!f.ok) return { steps: [], formula, error: `"${op.name}": the calculation "${formula}" isn't valid (${f.error}).` };
  let base = `Unified_${String(index + 1).padStart(2, "0")}_${op.id.replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 60);
  for (let k = 2; ["", "Filter", "Price", "Total"].some(x => taken.has(`${base}${x}`)); k++) base = `${base.replace(/_\d+$/, "")}_${k}`;
  ["", "Filter", "Price", "Total"].forEach(x => taken.add(`${base}${x}`));

  const crit: { field: string; operator: "Equals" | "NotEquals"; value: string }[] = [];
  const logic: string[] = [];
  const group = (items: { field: string; operator: "Equals" | "NotEquals"; value: string }[]) => {
    if (!items.length) return;
    const nums = items.map(c => { crit.push(c); return crit.length; });
    logic.push(nums.length === 1 ? String(nums[0]) : `(${nums.join(" OR ")})`);
  };
  group(scope.products.map(p => ({ field: "Product", operator: "Equals" as const, value: `'${p.id}'` })));
  group(scope.sellingModelTypes.map(t => ({ field: "SellingModelType", operator: "Equals" as const, value: `'${t}'` })));
  // Exclusions: every excluded product is its own AND-ed "not equal" condition.
  for (const p of scope.excludedProducts ?? []) group([{ field: "Product", operator: "NotEquals", value: `'${p.id}'` }]);
  group([{ field: "ItemPricingSource", operator: "NotEquals", value: "'LastTransaction'" }]);

  const where = [scope.products.length ? scope.products.map(p => p.name).join(", ") : "every product", scope.sellingModelTypes.length ? `${scope.sellingModelTypes.join("/")} lines` : "", scope.excludedProducts?.length ? `not ${scope.excludedProducts.map(p => p.name).join(", ")}` : ""].filter(Boolean).join(", ");
  const steps: DesignStep[] = [
    { kind: "container", name: base, label: op.name.slice(0, 80), description: `${UNIFIED_MARKER} ${op.description || op.name}`.slice(0, 255), why: op.description },
    { kind: "filter", name: `${base}Filter`, parent: base, label: (scope.products.length === 1 ? `${scope.products[0].name} Lines` : scope.products.length ? `${scope.products.length} Products` : "All Products").slice(0, 80), description: `${scope.products.length ? "Only " : "Applies to "}${where}, except lines priced from their last transaction.`.slice(0, 255), why: "Limits the operation to the lines it applies to.", criteria: crit, conditionLogic: logic.join(" AND ") },
    {
      kind: "element", name: `${base}Price`, parent: base, actionType: "FormulaBasedPricing", label: `Formula: ${op.name}`.slice(0, 80), description: `Net unit price = ${formula}`.slice(0, 255), why: "Sets the line's net unit price.",
      params: [{ name: "Calculation Formula", value: f.tags, type: "Formula", input: true, output: false }, lit("HideWaterfall", "false"), lit("sectionCount", "0"), lit("selectedFunction", "Get"), lit("IsRealTime", "false"), { name: "Output Variable", value: "NetUnitPrice", type: "Parameter", input: false, output: true }],
    },
    {
      kind: "element", name: `${base}Total`, parent: base, actionType: "FormulaBasedPricing", label: `Line total: ${op.name}`.slice(0, 80), description: "Line net total = net unit price × quantity.", why: "Keeps the line total in step with the new price.",
      params: [{ name: "Calculation Formula", value: "NetUnitPrice * LineItemQuantity", type: "Formula", input: true, output: false }, lit("HideWaterfall", "true"), lit("sectionCount", "0"), lit("selectedFunction", "Get"), lit("IsRealTime", "false"), { name: "Output Variable", value: "ItemNetTotalPrice", type: "Parameter", input: false, output: true }],
    },
  ];
  return { steps, formula, error: null };
}

/** The formula actually deployed: lines whose net unit price is already 0 keep 0. */
export const zeroGuard = (formula: string) => `IF(Net Unit Price = 0, 0, ${formula})`;

export function buildUnifiedProcedure(input: BuildInput): BuildResult {
  const out: BuildResult = { xml: "", errors: [], warnings: [], steps: [], removed: [], missing: [], addedSteps: [], keptSteps: [] };
  const fail = (e: string) => ({ ...out, errors: [...out.errors, e] });
  const x = input.defaultXml;
  const vStart = x.indexOf("<versions>"), vEnd = x.lastIndexOf("</versions>");
  if (vStart < 0 || vEnd < 0) return fail("The default pricing procedure has no version to start from.");
  if (x.indexOf("<versions>", vStart + 1) >= 0) return fail("The default pricing procedure was read with more than one version; exactly one is needed.");
  const steps = readSteps(x);
  if (!steps.length) return fail("The default pricing procedure has no steps.");
  if (new Set(steps.map(s => s.name)).size !== steps.length) return fail("The default pricing procedure has duplicate step names; it can't be copied safely.");

  const req = input.requirement;
  const wanted = new Set(req.operations.filter(o => o.type === "native").map(o => (o as Extract<Operation, { type: "native" }>).technique));
  const by = elementsByTopStep(steps);
  const top = topOf(steps);
  const tops = steps.filter(s => !s.parent).sort((a, b) => a.sequence - b.sequence);
  const techOfTop = new Map(tops.map(s => [s.name, techniqueOf(by.get(s.name) ?? new Set())]));

  for (const t of wanted) if (![...techOfTop.values()].includes(t)) out.missing.push(t);
  if (out.missing.length) out.errors.push(...out.missing.map(t => `${NATIVE_TECHNIQUES[t].label} isn't in this org's default pricing procedure (no ${NATIVE_TECHNIQUES[t].elements.join("/")} step), so it can't be added without inventing it. Add it to the default procedure in Salesforce first.`));

  const removedTops = new Set(tops.filter(s => { const t = techOfTop.get(s.name); return t && !wanted.has(t); }).map(s => s.name));
  out.removed = tops.filter(s => removedTops.has(s.name)).map(s => ({ name: s.name, label: (s.raw.replace(NESTED, "").match(/<label>([^<]*)<\/label>/) ?? [])[1] ?? s.name, technique: techOfTop.get(s.name)! }));
  const kept = steps.filter(s => !removedTops.has(top(s.name)));
  const keptTops = tops.filter(s => !removedTops.has(s.name));

  // Insertion point: after the last kept top step holding a price adjustment, before the first subscription/total step.
  const has = (s: StepInfo, list: string[]) => [...(by.get(s.name) ?? [])].some(a => list.includes(a));
  const lastAdj = [...keptTops].reverse().find(s => has(s, ADJUSTMENT_ELEMENTS));
  const firstDown = keptTops.find(s => has(s, DOWNSTREAM_ELEMENTS));
  const customs = req.operations.filter((o): o is Extract<Operation, { type: "custom" }> => o.type === "custom");
  if (customs.length && !lastAdj) out.errors.push("No price-adjustment step is left in the procedure, so there is no safe place for the custom operations.");
  if (lastAdj && firstDown && keptTops.indexOf(firstDown) < keptTops.indexOf(lastAdj)) out.errors.push("In the default procedure a subscription/total step runs before a price adjustment; custom operations can't be placed safely.");
  // The custom groups go right before the first subscription/proration/total step: by then every kept default step has
  // set the unit price (list price, contract/derived pricing, the kept adjustments). Without such a step: at the end.
  const anchor = firstDown ? keptTops[keptTops.indexOf(firstDown) - 1] ?? null : keptTops[keptTops.length - 1] ?? null;

  const taken = new Set(steps.map(s => s.name));
  const groups: { op: Extract<Operation, { type: "custom" }>; steps: DesignStep[]; formula: string }[] = [];
  customs.forEach((op, i) => {
    const scope = input.scopes[op.id];
    if (!scope) { out.errors.push(`"${op.name}": its lines weren't resolved.`); return; }
    if (scope.problems.length) { out.errors.push(...scope.problems.map(p => `"${op.name}": ${p}`)); return; }
    const g = customSteps(op, scope, taken, i);
    if (g.error) { out.errors.push(g.error); return; }
    groups.push({ op, steps: g.steps, formula: g.formula });
  });
  if (!wanted.size && !customs.length) out.errors.push("The procedure would have no pricing technique or operation.");
  if (out.errors.length) return out;

  // Order of top-level steps: kept default tops with the custom groups right after the anchor.
  type Top = { kind: "default"; s: StepInfo } | { kind: "custom"; g: (typeof groups)[number] };
  const order: Top[] = [];
  for (const s of keptTops) { order.push({ kind: "default", s }); if (anchor && s.name === anchor.name) groups.forEach(g => order.push({ kind: "custom", g })); }
  const seqOf = new Map<string, number>(order.map((o, i) => [o.kind === "default" ? o.s.name : o.g.steps[0].name, i + 1]));

  const renderGroup = (g: (typeof groups)[number]) => g.steps.map(s => renderStep(s, s.parent ? g.steps.filter(k => k.parent === s.parent).indexOf(s) + 1 : seqOf.get(s.name)!));
  const body: string[] = [];
  const anchorIdx = anchor ? kept.findIndex(s => s.name === anchor.name) : -1;
  // Keep the default's document order; the custom groups' XML goes after the anchor step's last descendant.
  const anchorEnd = anchorIdx < 0 ? -1 : Math.max(anchorIdx, ...kept.map((s, i) => (top(s.name) === anchor!.name ? i : -1)));
  kept.forEach((s, i) => {
    body.push(s.parent ? s.raw : withSequence(s.raw, seqOf.get(s.name)!));
    if (i === anchorEnd) groups.forEach(g => body.push(...renderGroup(g)));
  });

  const head = x.slice(0, vStart), version = x.slice(vStart + "<versions>".length, vEnd), tail = x.slice(vEnd + "</versions>".length);
  const firstStep = version.indexOf("<steps>"), lastStepEnd = version.lastIndexOf("</steps>") + "</steps>".length;
  const setTag = (s: string, t: string, value: string, after?: string) => {
    const re = new RegExp(`<${t}>[\\s\\S]*?</${t}>`);
    if (re.test(s)) return s.replace(re, `<${t}>${value}</${t}>`);
    if (after && s.includes(`</${after}>`)) return s.replace(`</${after}>`, `</${after}>\n        <${t}>${value}</${t}>`);
    return `\n        <${t}>${value}</${t}>` + s;
  };
  const description = esc(`${UNIFIED_MARKER} ${input.description}`.slice(0, 255));
  let vHead = version.slice(0, firstStep);
  vHead = setTag(vHead, "fullName", `${input.apiName}_V1`);
  vHead = setTag(vHead, "description", description, "decimalScale");
  vHead = setTag(vHead, "expressionSetDefinition", input.apiName);
  vHead = setTag(vHead, "label", esc(`${input.label} V1`));
  vHead = setTag(vHead, "rank", "1");
  vHead = setTag(vHead, "startDate", input.startDate);
  vHead = setTag(vHead, "status", "Draft");
  const vTail = setTag(version.slice(lastStepEnd), "versionNumber", "1");
  let headOut = head.replace(/<label>[\s\S]*?<\/label>/, `<label>${esc(input.label)}</label>`);
  headOut = /<description>[\s\S]*?<\/description>/.test(headOut) ? headOut.replace(/<description>[\s\S]*?<\/description>/, `<description>${description}</description>`) : headOut;
  out.xml = `${headOut}<versions>${vHead}${body.join("\n        ")}${vTail}</versions>${tail}`;

  out.keptSteps = kept.map(s => s.name);
  out.addedSteps = groups.flatMap(g => g.steps.map(s => s.name));
  out.steps = order.map((o, i) => o.kind === "default"
    ? { sequence: i + 1, name: o.s.name, label: (o.s.raw.replace(NESTED, "").match(/<label>([^<]*)<\/label>/) ?? [])[1] ?? o.s.name, origin: techOfTop.get(o.s.name) ? "native" as const : "default" as const, technique: techOfTop.get(o.s.name) ?? null, elements: [...(by.get(o.s.name) ?? [])], detail: techOfTop.get(o.s.name) ? NATIVE_TECHNIQUES[techOfTop.get(o.s.name)!].label : "Kept from the default procedure" }
    : { sequence: i + 1, name: o.g.steps[0].name, label: o.g.op.name, origin: "custom" as const, technique: null, elements: ["FormulaBasedPricing"], detail: `${o.g.steps[1].description} Net unit price = ${o.g.formula} (lines already at 0, such as components included in their bundle's price, stay at 0).` });
  for (const t of wanted) {
    const nativeOp = req.operations.find(o => o.type === "native" && o.technique === t);
    if (nativeOp) out.warnings.push(`${NATIVE_TECHNIQUES[t].label} uses the org's own adjustment records; it changes prices only for products that have ${t === "manualDiscount" ? "a discount typed on the line" : "rows in its price adjustment schedule"}.`);
  }
  return out;
}

/** Checks a retrieved unified procedure against what was built. */
export function verifyUnified(defaultXml: string, savedXml: string, built: Pick<BuildResult, "keptSteps" | "addedSteps" | "removed">): { ok: boolean; problems: string[] } {
  const norm = (raw: string) => withSequence(raw, 0).replace(/\s+/g, " ").trim();
  const def = new Map(readSteps(defaultXml).map(s => [s.name, s]));
  const saved = readSteps(savedXml);
  const names = saved.map(s => s.name);
  const problems: string[] = [];
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  if (dup.length) problems.push(`Duplicate steps: ${[...new Set(dup)].join(", ")}.`);
  const byName = new Map(saved.map(s => [s.name, s]));
  for (const n of built.keptSteps) {
    const s = byName.get(n), d = def.get(n);
    if (!s) problems.push(`Step "${n}" is missing.`);
    else if (d && norm(s.raw) !== norm(d.raw)) problems.push(`Step "${n}" differs from the default procedure.`);
  }
  for (const n of built.addedSteps) if (!byName.has(n)) problems.push(`Generated step "${n}" is missing.`);
  const top = topOf(saved);
  for (const r of built.removed) if (saved.some(s => top(s.name) === r.name)) problems.push(`Step "${r.name}" should have been left out.`);
  const expected = new Set([...built.keptSteps, ...built.addedSteps]);
  const extra = names.filter(n => !expected.has(n));
  if (extra.length) problems.push(`Unexpected steps: ${extra.join(", ")}.`);
  const seq = saved.filter(s => !s.parent).map(s => s.sequence).sort((a, b) => a - b);
  if (seq.some((v, i) => v !== i + 1)) problems.push(`Top-level steps aren't numbered 1..${seq.length} (${seq.join(",")}).`);
  return { ok: problems.length === 0, problems };
}

/**
 * The price adjustment schedule each native technique's elements read, from the default procedure itself: the element's
 * PriceAdjustmentScheduleId parameter names a Constant whose value is the schedule Id. Parameters that name a context tag
 * (e.g. a contract schedule) have no constant and are skipped. Pure.
 */
export function scheduleRefs(defaultXml: string): { technique: NativeTechnique; step: string; constant: string; scheduleId: string }[] {
  const constants = new Map<string, string>();
  for (const m of defaultXml.matchAll(/<variables>([\s\S]*?)<\/variables>/g)) {
    const name = (m[1].match(/<name>([^<]*)<\/name>/) ?? [])[1], type = (m[1].match(/<type>([^<]*)<\/type>/) ?? [])[1], value = (m[1].match(/<value>([^<]*)<\/value>/) ?? [])[1];
    if (name && type === "Constant" && value) constants.set(name, value);
  }
  const out: { technique: NativeTechnique; step: string; constant: string; scheduleId: string }[] = [];
  for (const s of readSteps(defaultXml)) {
    if (!s.actionType) continue;
    const t = techniqueOf(new Set([s.actionType]));
    if (!t) continue;
    const ref = (s.raw.match(/<name>PriceAdjustmentScheduleId<\/name>[\s\S]*?<value>([^<]*)<\/value>/) ?? [])[1];
    const id = ref ? constants.get(ref) : undefined;
    if (ref && id && /^[a-zA-Z0-9]{15,18}$/.test(id)) out.push({ technique: t, step: s.name, constant: ref, scheduleId: id });
  }
  return out;
}
