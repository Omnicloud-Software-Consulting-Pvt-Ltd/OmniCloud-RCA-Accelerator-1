import type Anthropic from "@anthropic-ai/sdk";
import { callClaude } from "@/lib/billing/server/ai";
import { CRM_OBJECT_IDS, CRM_OBJECTS, crmFields, isCrmObjectId, lookupIdKey, type CrmObjectId, type CrmPromptResult } from "@/lib/crm/objects";
import { missingRequired, normalizeValues, parsePromptRules } from "@/lib/crm/prompt";
import { crmMeta, lookupScopeId, resolveLookup, type CrmApi } from "./api";

/** AI instructions: the exact form fields (and the org's own picklist values) for every CRM object; extract only what was said. */
export function crmAiSystemPrompt(optionsByObject: Partial<Record<CrmObjectId, Record<string, string[]>>>, today: string): string {
  const objects = CRM_OBJECT_IDS.map(id => {
    const fields = crmFields(id).map(f => {
      const opts = optionsByObject[id]?.[f.id] ?? f.options;
      const kind = f.lookup ? `lookup to ${f.lookup} — give the record NAME${f.lookup === "Case" ? " (case number)" : ""}` : f.type === "select" ? `one of ${JSON.stringify(opts ?? [])}` : f.type === "date" ? "YYYY-MM-DD" : f.type === "currency" || f.type === "number" ? "number" : f.type;
      return `    "${f.id}": ${f.label}${f.required ? " (required)" : ""} — ${kind}`;
    }).join("\n");
    return `  ${id} (Salesforce ${CRM_OBJECTS[id].sobject}):\n${fields}`;
  }).join("\n");
  return `You fill a Salesforce CRM create form from the user's request. Today is ${today}.
Output ONLY one JSON object, no markdown:
{ "object": ${CRM_OBJECT_IDS.map(i => `"${i}"`).join(" | ")}, "values": { "<fieldId>": "<value>" }, "notes": string[] }
Forms:
${objects}
RULES:
- "object" is the record the user wants to CREATE (a contact "at account Acme" is a contacts record whose accountName is "Acme").
- Use ONLY field ids of the chosen object. Extract only what the user stated or what is unambiguous from it; omit everything else.
- Never invent names, emails, phone numbers, amounts, ids or dates. Never output Salesforce Ids — lookups are names.
- Picklist fields: use one of the listed values exactly, or omit. Dates: resolve relative dates ("end of quarter") against today.
- Put anything you could not map, or anything ambiguous, in "notes" (short sentences).`;
}

/**
 * Prompt → an EDITABLE, prefilled create form. AI (the user's own key) when available, else the rules parser. Picklists are checked
 * against the org, lookups are resolved by name from the org (never from the AI). Nothing is written to Salesforce.
 */
export async function interpretCrmPrompt(api: CrmApi, prompt: string, hint: CrmObjectId, today: string, anthropic: Anthropic | null): Promise<CrmPromptResult> {
  const notes: string[] = [];
  let source: CrmPromptResult["source"] = "rules";
  let object: CrmObjectId = hint;
  let raw: Record<string, unknown> = {};

  const metaCache = new Map<CrmObjectId, Awaited<ReturnType<typeof crmMeta>>>();
  const meta = async (id: CrmObjectId) => {
    if (!metaCache.has(id)) metaCache.set(id, await crmMeta(api, id).catch(() => ({ object: id, sobject: CRM_OBJECTS[id].sobject, options: {}, defaults: {}, unavailable: [], orgRequiredNotOnForm: [] })));
    return metaCache.get(id)!;
  };

  if (anthropic) {
    try {
      const optionsByObject: Partial<Record<CrmObjectId, Record<string, string[]>>> = {};
      for (const id of CRM_OBJECT_IDS) optionsByObject[id] = (await meta(id)).options;
      const out = await callClaude(anthropic, crmAiSystemPrompt(optionsByObject, today), prompt, 1500);
      object = isCrmObjectId(out.object) ? out.object : hint;
      raw = out.values && typeof out.values === "object" ? (out.values as Record<string, unknown>) : {};
      if (Array.isArray(out.notes)) notes.push(...out.notes.filter((n): n is string => typeof n === "string"));
      source = "ai";
    } catch (e) {
      notes.push(`AI couldn't read the prompt (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — used the built-in parser instead.`);
    }
  }
  if (source === "rules") {
    const m0 = await meta(hint);
    const r = parsePromptRules(prompt, hint, m0.options, today);
    object = r.object;
    const r2 = object === hint ? r : parsePromptRules(prompt, object, (await meta(object)).options, today);
    raw = r2.values;
    notes.push(...r2.notes);
  }

  const m = await meta(object);
  const norm = normalizeValues(object, raw, m.options, today);
  notes.push(...norm.notes);
  const values = norm.values;
  for (const u of m.unavailable) if (values[u.id]) { notes.push(`${u.label} won't be saved: ${u.reason}`); }

  // Lookups: names → records, read from the org. A single (even partial) match is prefilled for the user to review.
  const lookups: CrmPromptResult["lookups"] = [];
  for (const f of crmFields(object)) {
    if (!f.lookup || !values[f.id]) continue;
    const input = values[f.id];
    if (m.unavailable.some(u => u.id === f.id)) { lookups.push({ id: f.id, label: f.label, input, status: "unavailable", message: `${f.label} isn't available in this org.` }); continue; }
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
  // Org picklist defaults for anything the prompt didn't set (what Salesforce itself would preselect).
  for (const [id, v] of Object.entries(m.defaults)) if (!values[id]) values[id] = v;

  return { object, values, lookups, notes, missingRequired: missingRequired(object, values), source };
}
