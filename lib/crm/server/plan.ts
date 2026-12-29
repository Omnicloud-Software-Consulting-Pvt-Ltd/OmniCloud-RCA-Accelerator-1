import type Anthropic from "@anthropic-ai/sdk";
import { callClaude } from "@/lib/billing/server/ai";
import { CRM_OBJECT_IDS, CRM_OBJECTS, crmFields, isCrmObjectId, lookupIdKey, type CrmObjectId, type CrmObjectMeta, type CrmPromptResult } from "@/lib/crm/objects";
import { normalizeValues } from "@/lib/crm/prompt";
import { autoLink, orderPlan, PLAN_PLACEHOLDER_ID, rulesPlan, type CrmPlan, type CrmPlanRecord } from "@/lib/crm/plan";
import { crmMeta, lookupScopeId, resolveLookup, type CrmApi } from "./api";
import { buildPayload, type LookupCache } from "./payload";

const MAX_RECORDS = 25;

/** AI instructions for a multi-record plan: the exact fields + org picklists of every CRM object, links between new records by ref. */
export function crmPlanSystemPrompt(optionsByObject: Partial<Record<CrmObjectId, Record<string, string[]>>>, today: string): string {
  const objects = CRM_OBJECT_IDS.map(id => {
    const fields = crmFields(id).map(f => {
      const opts = optionsByObject[id]?.[f.id] ?? f.options;
      const kind = f.lookup ? `lookup to ${f.lookup} — an existing record's NAME${f.lookup === "Case" ? " (case number)" : ""}, or link a new record of this plan` : f.type === "select" ? `one of ${JSON.stringify(opts ?? [])}` : f.type === "date" ? "YYYY-MM-DD" : f.type === "currency" || f.type === "number" ? "number" : f.type;
      return `    "${f.id}": ${f.label}${f.required ? " (required)" : ""} — ${kind}`;
    }).join("\n");
    return `  ${id} (Salesforce ${CRM_OBJECTS[id].sobject}):\n${fields}`;
  }).join("\n");
  return `You turn a user's request into the Salesforce CRM records to CREATE. Today is ${today}.
Output ONLY one JSON object, no markdown:
{ "records": [ { "ref": "r1", "object": ${CRM_OBJECT_IDS.map(i => `"${i}"`).join(" | ")}, "values": { "<fieldId>": "<value>" }, "links": { "<lookupFieldId>": "<ref of another record in this list>" } } ], "notes": string[] }
Objects and their fields:
${objects}
RULES:
- One entry per record the user wants created (max ${MAX_RECORDS}). A mention of an EXISTING record ("for account Acme") is a lookup value, not a new record.
- When a new record refers to another NEW record in the same request (a contact at the account being created, an opportunity or case for it), put that in "links" (fieldId → ref) and leave the value out.
- Use ONLY field ids of each record's object. Extract only what the user stated or what is unambiguous; omit everything else.
- Never invent names, emails, phone numbers, amounts, ids or dates. Never output Salesforce Ids.
- Picklist fields: one of the listed values exactly, or omit. Dates: resolve relative dates against today.
- Put anything you could not map or that is ambiguous in "notes" (short sentences).`;
}

/** Existing-record lookups (not linked to the plan) → resolved from the org by name; a single match is prefilled for review. */
export async function resolvePromptLookups(api: CrmApi, object: CrmObjectId, values: Record<string, string>, meta: CrmObjectMeta, skip: Set<string> = new Set()): Promise<CrmPromptResult["lookups"]> {
  const lookups: CrmPromptResult["lookups"] = [];
  for (const f of crmFields(object)) {
    if (!f.lookup || !values[f.id] || skip.has(f.id) || values[lookupIdKey(f.id)]) continue;
    const input = values[f.id];
    if (meta.unavailable.some(u => u.id === f.id)) { lookups.push({ id: f.id, label: f.label, input, status: "unavailable", message: `${f.label} isn't available in this org.` }); continue; }
    try {
      const accountId = lookupScopeId(object, f.lookup, { AccountId: values[lookupIdKey("accountName")], CatalogId: values[lookupIdKey("catalog")] });
      const r = await resolveLookup(api, f.lookup, input, accountId, { fuzzy: true });
      if (r.status === "resolved") {
        values[f.id] = r.record.name;
        values[lookupIdKey(f.id)] = r.record.id;
        lookups.push({ id: f.id, label: f.label, input, status: "resolved", message: `${f.label}: ${r.record.name}${r.record.sub ? ` (${r.record.sub})` : ""}` });
      } else {
        lookups.push({ id: f.id, label: f.label, input, status: r.status, candidates: r.candidates.slice(0, 8), message: r.status === "ambiguous" ? `${f.label}: "${input}" matches ${r.candidates.length} records — pick one.` : `${f.label}: no ${f.lookup} named "${input}" — pick another or leave it blank.` });
      }
    } catch (e) {
      lookups.push({ id: f.id, label: f.label, input, status: "unavailable", message: `${f.label}: couldn't search ${f.lookup} (${e instanceof Error ? e.message.slice(0, 120) : "error"}).` });
    }
  }
  return lookups;
}

type MetaFn = (id: CrmObjectId) => Promise<CrmObjectMeta>;
export function metaLoader(api: CrmApi): MetaFn {
  const cache = new Map<CrmObjectId, Promise<CrmObjectMeta>>();
  return id => {
    if (!cache.has(id)) cache.set(id, crmMeta(api, id).catch(() => ({ object: id, sobject: CRM_OBJECTS[id].sobject, options: {}, defaults: {}, unavailable: [], orgRequiredNotOnForm: [] })));
    return cache.get(id)!;
  };
}

/** Validate every plan record exactly as it would be sent (records it links to are assumed created). Reads only. */
export async function validatePlanRecords(api: CrmApi, records: Omit<CrmPlanRecord, "errors" | "skipped">[], today: string): Promise<CrmPlanRecord[]> {
  const cache: LookupCache = new Map();
  const refs = new Set(records.map(r => r.ref));
  const out: CrmPlanRecord[] = [];
  for (const r of records) {
    const values: Record<string, string> = { ...r.values };
    const errors: CrmPlanRecord["errors"] = [];
    for (const [fieldId, ref] of Object.entries(r.links)) {
      if (!refs.has(ref)) { errors.push({ id: fieldId, label: fieldId, message: `Links to a record (${ref}) that was removed from the plan.` }); continue; }
      values[fieldId] = ref;
      values[lookupIdKey(fieldId)] = PLAN_PLACEHOLDER_ID;
    }
    const built = await buildPayload(api, r.object, values, today, cache);
    out.push({ ...r, errors: [...errors, ...built.errors], skipped: built.skipped });
  }
  return out;
}

/**
 * Prompt → plan of records to create. AI (the user's own key) when configured, else the rules parser. Picklists are checked against
 * the org, existing-record lookups are resolved by name from the org (never from the AI), every record is validated. NOTHING is written.
 */
export async function interpretCrmPlan(api: CrmApi, prompt: string, hint: CrmObjectId, today: string, anthropic: Anthropic | null): Promise<CrmPlan> {
  const meta = metaLoader(api);
  const notes: string[] = [];
  let source: CrmPlan["source"] = "rules";
  let raw: { ref: string; object: CrmObjectId; values: Record<string, unknown>; links: Record<string, string> }[] = [];

  if (anthropic) {
    try {
      const optionsByObject: Partial<Record<CrmObjectId, Record<string, string[]>>> = {};
      for (const id of CRM_OBJECT_IDS) optionsByObject[id] = (await meta(id)).options;
      const out = await callClaude(anthropic, crmPlanSystemPrompt(optionsByObject, today), prompt, 4000);
      const list = Array.isArray(out.records) ? out.records : [];
      raw = list.slice(0, MAX_RECORDS).flatMap((x, i) => {
        const o = x as Record<string, unknown>;
        if (!isCrmObjectId(o.object)) return [];
        return [{
          ref: typeof o.ref === "string" && o.ref.trim() ? o.ref.trim() : `r${i + 1}`,
          object: o.object,
          values: o.values && typeof o.values === "object" ? (o.values as Record<string, unknown>) : {},
          links: o.links && typeof o.links === "object" ? Object.fromEntries(Object.entries(o.links as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {},
        }];
      });
      if (list.length > MAX_RECORDS) notes.push(`Only the first ${MAX_RECORDS} records are planned.`);
      if (Array.isArray(out.notes)) notes.push(...out.notes.filter((n): n is string => typeof n === "string"));
      source = "ai";
    } catch (e) {
      notes.push(`AI couldn't read the prompt (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — used the built-in parser instead.`);
    }
  }
  if (source === "rules") {
    const opts: Partial<Record<CrmObjectId, Record<string, string[]>>> = {};
    for (const id of CRM_OBJECT_IDS) opts[id] = (await meta(id)).options;
    const r = rulesPlan(prompt, hint, opts, today);
    raw = r.records.map(x => ({ ...x, links: {} }));
    notes.push(...r.notes);
  }

  // Normalize values; keep only links that are a lookup of the right type to another record of this plan.
  const seen = new Set<string>();
  const normalized: { ref: string; object: CrmObjectId; values: Record<string, string>; links: Record<string, string> }[] = [];
  for (const r of raw) {
    let ref = r.ref;
    while (seen.has(ref)) ref = `${ref}x`;
    seen.add(ref);
    const m = await meta(r.object);
    const n = normalizeValues(r.object, r.values, m.options, today);
    notes.push(...n.notes.map(x => `${CRM_OBJECTS[r.object].singular}: ${x}`));
    normalized.push({ ref, object: r.object, values: n.values, links: r.links });
  }
  const links = normalized.map(r => {
    const valid: Record<string, string> = {};
    for (const [fieldId, target] of Object.entries(r.links)) {
      const f = crmFields(r.object).find(x => x.id === fieldId);
      const t = normalized.find(x => x.ref === target);
      if (f?.lookup && t && t.ref !== r.ref && CRM_OBJECTS[t.object].sobject === f.lookup) valid[fieldId] = target;
    }
    for (const fieldId of Object.keys(valid)) delete r.values[fieldId];
    return { ...r, links: valid };
  });

  const linked = orderPlan(autoLink(links));
  const withLookups = [];
  for (const r of linked) {
    const m = await meta(r.object);
    const values = { ...r.values };
    const lookups = await resolvePromptLookups(api, r.object, values, m, new Set(Object.keys(r.links)));
    for (const [id, v] of Object.entries(m.defaults)) if (!values[id]) values[id] = v;
    withLookups.push({ ...r, values, lookups });
  }
  const records = await validatePlanRecords(api, withLookups, today);
  if (!records.length) notes.push("No records to create were found in the prompt — name the record type (account, contact, lead, opportunity, case, catalog, category) and its details.");

  const options: CrmPlan["options"] = {};
  const unavailable: CrmPlan["unavailable"] = {};
  for (const id of new Set(records.map(r => r.object))) {
    const m = await meta(id);
    options[id] = m.options;
    unavailable[id] = m.unavailable.map(u => u.id);
  }
  return { records, notes, source, options, unavailable };
}
