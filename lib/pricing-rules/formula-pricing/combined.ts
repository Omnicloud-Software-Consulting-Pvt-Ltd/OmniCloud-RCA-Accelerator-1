/**
 * Combined formula procedure: the org's CURRENT default pricing procedure, copied step for step, with the formula groups
 * inserted after the last price-adjustment step (attribute / bundle / volume / tier / manual discounts) and before the
 * first subscription, proration or total step. Nothing of the default is changed or dropped; only the top-level sequence
 * numbers after the insertion point move up. The insertion point is found from each step's element type, never from a
 * step name, so it works with any org's default procedure. Pure (XML in, XML out) so it is unit-tested.
 */
import { renderStep } from "@/lib/pricing-rules/attribute-combination/procedure/design";
import { formulaRuleSteps, type FormulaRule } from "./design";
import { parseFormula } from "./formula";

/**
 * Marker at the start of the combined procedure's description: how the app recognises THE combined formula procedure it
 * manages in an org (together with the org's plan routing and the app's own records), without relying on its name.
 */
export const COMBINED_MARKER = "[OmniCloud formula pricing]";

/** Elements that change the unit price from list price: the formulas must see their result. */
export const ADJUSTMENT_ELEMENTS = ["AttributeDiscount", "BundleDiscount", "VolumeDiscount", "VolumeTierDiscount", "ManualDiscount", "DerivedPricing", "ListPrice"];
/** Elements that work from the final unit price: the formulas must run before them. */
export const DOWNSTREAM_ELEMENTS = ["SubscriptionPricing", "Proration", "GroupingAndAggregatePricing"];

export interface StepInfo { index: number; name: string; parent: string | null; sequence: number; stepType: string; actionType: string | null; raw: string }

const NESTED = /<(customElement|advancedCondition|assignment)>[\s\S]*?<\/\1>/g;
const own = (raw: string) => raw.replace(NESTED, "");
const tagIn = (s: string, t: string) => (s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) ?? [])[1]?.trim() ?? null;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The steps of a (version-scoped) procedure XML, in document order. Nested parameter/criteria blocks are ignored for identity. */
export function readSteps(xml: string): StepInfo[] {
  return [...xml.matchAll(/<steps>[\s\S]*?<\/steps>/g)].map((m, index) => {
    const o = own(m[0]);
    return { index, name: tagIn(o, "name") ?? "", parent: tagIn(o, "parentStep"), sequence: Number(tagIn(o, "sequenceNumber") ?? 0), stepType: tagIn(o, "stepType") ?? "", actionType: tagIn(m[0], "actionType"), raw: m[0] };
  });
}

/** Element types used anywhere under each top-level step. */
function elementsUnder(steps: StepInfo[]): Map<string, Set<string>> {
  const parentOf = new Map(steps.map(s => [s.name, s.parent]));
  const top = (name: string) => { let n = name, p = parentOf.get(n); for (let k = 0; p && k < 50; k++) { n = p; p = parentOf.get(n); } return n; };
  const out = new Map<string, Set<string>>();
  for (const s of steps) {
    if (!s.actionType) continue;
    const t = top(s.name);
    if (!out.has(t)) out.set(t, new Set());
    out.get(t)!.add(s.actionType);
  }
  return out;
}

/** Replaces the step's OWN sequenceNumber (not the ones inside its criteria). */
function withSequence(raw: string, sequence: number): string {
  const kept: string[] = [];
  const masked = raw.replace(NESTED, m => { kept.push(m); return `\u0000${kept.length - 1}\u0000`; });
  const swapped = masked.replace(/<sequenceNumber>\d+<\/sequenceNumber>/, `<sequenceNumber>${sequence}</sequenceNumber>`);
  return swapped.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}

export interface CombinedInput {
  /** The default procedure's ExpressionSetDefinition XML with exactly ONE <versions> block (version-scoped retrieve). */
  defaultXml: string;
  rules: FormulaRule[];
  apiName: string;
  label: string;
  versionNumber: number;
  startDate: string;
  description: string;
  /** Version status written in the metadata. "Draft" = deployed inactive, activated only after verification. Default "Active". */
  status?: "Active" | "Draft";
}

export interface CombinedResult {
  xml: string;
  errors: string[];
  /** Top-level step after which the formulas run (by label/element, for the preview). */
  insertAfter: { sequence: number; elements: string[] } | null;
  /** Top-level step the formulas run before. */
  insertBefore: { sequence: number; elements: string[] } | null;
  copiedSteps: number;
  addedSteps: { name: string; label: string; parent: string | null; formula: string | null }[];
  /** Context tags the formulas and filters read (to check against the context definition). */
  tagsUsed: string[];
}

export function buildCombinedProcedure(input: CombinedInput): CombinedResult {
  const errors: string[] = [];
  const empty = (e: string): CombinedResult => ({ xml: "", errors: [e], insertAfter: null, insertBefore: null, copiedSteps: 0, addedSteps: [], tagsUsed: [] });
  const vStart = input.defaultXml.indexOf("<versions>"), vEnd = input.defaultXml.lastIndexOf("</versions>");
  if (vStart < 0 || vEnd < 0) return empty("The default pricing procedure's definition has no version to copy.");
  if (input.defaultXml.indexOf("<versions>", vStart + 1) >= 0) return empty("The default pricing procedure's definition has more than one version; retrieve exactly one.");
  const steps = readSteps(input.defaultXml);
  if (!steps.length) return empty("The default pricing procedure has no steps.");
  const names = new Set(steps.map(s => s.name));
  if (names.size !== steps.length) errors.push("The default pricing procedure has duplicate step names; it can't be copied safely.");

  const tops = steps.filter(s => !s.parent).sort((a, b) => a.sequence - b.sequence);
  const under = elementsUnder(steps);
  const has = (s: StepInfo, list: string[]) => [...(under.get(s.name) ?? [])].some(a => list.includes(a));
  const lastAdj = [...tops].reverse().find(s => has(s, ADJUSTMENT_ELEMENTS));
  const firstDown = tops.find(s => has(s, DOWNSTREAM_ELEMENTS));
  if (!lastAdj) return empty("No price-adjustment step was found in the default pricing procedure, so there is no safe place for the formulas.");
  if (firstDown && firstDown.sequence <= lastAdj.sequence) return empty("In the default pricing procedure a subscription/total step runs before the last price adjustment; the formulas can't be placed safely.");
  const at = lastAdj.sequence;

  // The default's adjustment elements write the line total too, so each formula group recomputes it from its new price.
  const newSteps = formulaRuleSteps(input.rules, names, { lineTotal: true });
  const groups = newSteps.filter(s => !s.parent);
  if (!groups.length) return empty("There are no valid formulas to add.");
  const n = groups.length;

  // Re-number the default's top-level steps after the insertion point; everything else is copied byte for byte.
  const moved = new Map(tops.filter(s => s.sequence > at).map(s => [s.name, s.sequence + n]));
  const copied = steps.map(s => (moved.has(s.name) ? withSequence(s.raw, moved.get(s.name)!) : s.raw));

  // Render the formula groups: top-level at at+1..at+n, children numbered within their group.
  const childSeq = new Map<string, number>();
  let g = 0;
  const rendered = newSteps.map(s => {
    if (!s.parent) return renderStep(s, at + ++g);
    const k = (childSeq.get(s.parent) ?? 0) + 1; childSeq.set(s.parent, k);
    return renderStep(s, k);
  });

  // Rebuild: header (label), version head (identity fields), steps (copied + new, new ones right after the anchor step), tail.
  const head = input.defaultXml.slice(0, vStart);
  const version = input.defaultXml.slice(vStart + "<versions>".length, vEnd);
  const tail = input.defaultXml.slice(vEnd + "</versions>".length);
  const firstStep = version.indexOf("<steps>");
  const lastStepEnd = version.lastIndexOf("</steps>") + "</steps>".length;
  let vHead = version.slice(0, firstStep);
  const vTail = version.slice(lastStepEnd);
  const setTag = (s: string, t: string, value: string, insertAfterTag?: string) => {
    if (new RegExp(`<${t}>[\\s\\S]*?</${t}>`).test(s)) return s.replace(new RegExp(`<${t}>[\\s\\S]*?</${t}>`), `<${t}>${value}</${t}>`);
    if (insertAfterTag && s.includes(`</${insertAfterTag}>`)) return s.replace(`</${insertAfterTag}>`, `</${insertAfterTag}>\n        <${t}>${value}</${t}>`);
    return `\n        <${t}>${value}</${t}>` + s;
  };
  vHead = setTag(vHead, "fullName", `${input.apiName}_V${input.versionNumber}`);
  vHead = setTag(vHead, "description", esc(input.description.slice(0, 255)), "decimalScale");
  vHead = setTag(vHead, "expressionSetDefinition", input.apiName);
  vHead = setTag(vHead, "label", esc(`${input.label} V${input.versionNumber}`));
  vHead = setTag(vHead, "rank", String(input.versionNumber));
  vHead = setTag(vHead, "startDate", input.startDate);
  vHead = setTag(vHead, "status", input.status ?? "Active");
  const vTailOut = setTag(vTail, "versionNumber", String(input.versionNumber));
  let headOut = head.replace(/<label>[\s\S]*?<\/label>/, `<label>${esc(input.label)}</label>`);
  headOut = headOut.replace(/<description>[\s\S]*?<\/description>/, `<description>${esc(input.description.slice(0, 255))}</description>`);

  const anchorIdx = steps.findIndex(s => s.name === lastAdj.name);
  const body = [...copied.slice(0, anchorIdx + 1), ...rendered, ...copied.slice(anchorIdx + 1)].join("\n        ");
  const xml = `${headOut}<versions>${vHead}${body}${vTailOut}</versions>${tail}`;

  const tagsUsed = new Set<string>(["NetUnitPrice", "ItemPricingSource", "ItemNetTotalPrice", "LineItemQuantity"]);
  for (const r of input.rules) { const f = parseFormula(r.formula); if (f.ok) f.variables.forEach(v => tagsUsed.add(v)); if (r.products.length) tagsUsed.add("Product"); }
  const downEls = firstDown ? [...(under.get(firstDown.name) ?? [])] : [];
  return {
    xml, errors,
    insertAfter: { sequence: at, elements: [...(under.get(lastAdj.name) ?? [])] },
    insertBefore: firstDown ? { sequence: firstDown.sequence + n, elements: downEls } : null,
    copiedSteps: steps.length,
    addedSteps: newSteps.map(s => ({ name: s.name, label: s.label, parent: s.parent ?? null, formula: s.params?.find(p => p.name === "Calculation Formula")?.value ?? null })),
    tagsUsed: [...tagsUsed].sort(),
  };
}

/**
 * Checks a deployed/retrieved combined procedure against the default it was built from: every default step present with
 * identical content (only top-level sequence numbers may differ), plus exactly the expected formula steps.
 */
export function verifyCombined(defaultXml: string, combinedXml: string, expectedAdded: string[]): { ok: boolean; problems: string[] } {
  const norm = (raw: string) => withSequence(raw, 0).replace(/\s+/g, " ").trim();
  const def = readSteps(defaultXml), com = readSteps(combinedXml);
  const comBy = new Map(com.map(s => [s.name, s]));
  const problems: string[] = [];
  for (const s of def) {
    const c = comBy.get(s.name);
    if (!c) { problems.push(`Default step "${s.name}" is missing.`); continue; }
    if (norm(c.raw) !== norm(s.raw)) problems.push(`Default step "${s.name}" differs from the default procedure.`);
    if (s.parent && c.sequence !== s.sequence) problems.push(`Default step "${s.name}" changed position inside its group.`);
  }
  const extra = com.filter(s => !def.some(d => d.name === s.name)).map(s => s.name).sort();
  // No two formula groups may run the same formula on the same lines (a duplicated group prices twice).
  const added = com.filter(s => !def.some(d => d.name === s.name));
  const sig = new Map<string, string[]>();
  for (const g of added.filter(s => !s.parent)) {
    const kids = added.filter(s => s.parent === g.name);
    const filter = kids.find(k => k.stepType === "AdvancedListFilter");
    const price = kids.find(k => k.name === `${g.name}Price`) ?? kids.find(k => k.actionType === "FormulaBasedPricing");
    const crit = (filter?.raw.match(/<advancedCondition>[\s\S]*<\/advancedCondition>/) ?? [""])[0].replace(/\s+/g, "");
    const formula = (price?.raw.match(/<name>Calculation Formula<\/name>[\s\S]*?<value>([^<]*)<\/value>/) ?? [])[1] ?? "";
    const k = `${crit}|${formula}`;
    sig.set(k, [...(sig.get(k) ?? []), g.name]);
  }
  for (const names of sig.values()) if (names.length > 1) problems.push(`Formula groups ${names.join(", ")} run the same formula on the same lines (duplicate).`);
  const want = [...expectedAdded].sort();
  if (JSON.stringify(extra) !== JSON.stringify(want)) problems.push(`Added steps are [${extra.join(", ")}], expected [${want.join(", ")}].`);
  const topSeq = com.filter(s => !s.parent).map(s => s.sequence).sort((a, b) => a - b);
  if (topSeq.some((v, i) => v !== i + 1)) problems.push(`Top-level steps aren't numbered 1..${topSeq.length} without gaps (${topSeq.join(",")}).`);
  return { ok: problems.length === 0, problems };
}
