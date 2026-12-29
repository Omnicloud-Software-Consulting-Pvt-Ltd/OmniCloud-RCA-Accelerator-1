/**
 * "Create with AI" — one prompt → a PLAN of several Core CRM records (any mix of Accounts, Contacts, Leads, Opportunities, Cases,
 * Catalogs, Categories — e.g. a catalog with its categories and sub-categories) that
 * can reference each other ("an account Acme with a contact John Doe" → the contact's Account is the account created first).
 * Pure + client-safe: splitting (rules parser), auto-linking, dependency ordering, display names. Salesforce work is server-side.
 */
import { CRM_OBJECT_IDS, CRM_OBJECTS, crmFields, type CrmLookupResult, type CrmObjectId, type CrmPromptResult } from "./objects";
import { detectObject, parsePromptRules } from "./prompt";

export interface CrmPlanRecord {
  /** Plan-local reference ("r1") other records link to. */
  ref: string;
  object: CrmObjectId;
  /** UI field id → value (resolved existing lookups also carry `<id>__id`). */
  values: Record<string, string>;
  /** Lookup field id → ref of another record IN THIS PLAN (created first; its new Id is filled in at create time). */
  links: Record<string, string>;
  lookups: CrmPromptResult["lookups"];
  /** Server validation of this record as it would be sent (links assumed created). */
  errors: { id: string; label: string; message: string }[];
  skipped: { id: string; label: string; reason: string }[];
}

export interface CrmPlan {
  records: CrmPlanRecord[];
  notes: string[];
  source: "ai" | "rules";
  /** The org's picklist values per object in the plan (for editing). */
  options: Partial<Record<CrmObjectId, Record<string, string[]>>>;
  /** Fields the org doesn't have / the user can't write, per object. */
  unavailable: Partial<Record<CrmObjectId, string[]>>;
}

export type { CrmLookupResult };

/** Display name of a plan record (its object's name field). */
export function planRecordName(r: Pick<CrmPlanRecord, "object" | "values">): string {
  const v = r.values;
  const person = [v.firstName, v.lastName].filter(x => x?.trim()).join(" ");
  switch (r.object) {
    case "accounts": return v.accountName || "New Account";
    case "contacts": return person || "New Contact";
    case "leads": return person || "New Lead";
    case "opportunities": return v.opportunityName || "New Opportunity";
    case "cases": return v.subject || "New Case";
    case "catalogs": return v.catalogName || "New Catalog";
    case "categories": return v.categoryName || "New Category";
  }
}

const ARTICLES = new Set(["a", "an", "one", "new", "another"]);

/**
 * Rules-parser split: a new record starts at an article followed (within 3 words) by an object keyword — "an account Acme with a
 * contact John Doe and an opportunity …". "at account Acme" / "for contact Jane" are references, not new records.
 */
export function splitPrompt(prompt: string, hint: CrmObjectId): { object: CrmObjectId; text: string }[] {
  const tokens = [...prompt.matchAll(/[A-Za-z][\w'-]*/g)].map(m => ({ w: m[0].toLowerCase(), i: m.index! }));
  const keyword = new Map<string, CrmObjectId>();
  for (const id of CRM_OBJECT_IDS) for (const k of CRM_OBJECTS[id].keywords) if (!k.includes(" ")) keyword.set(k, id);
  const starts: { pos: number; object: CrmObjectId }[] = [];
  for (let t = 0; t < tokens.length; t++) {
    if (!ARTICLES.has(tokens[t].w)) continue;
    for (let k = t + 1; k <= Math.min(t + 4, tokens.length - 1); k++) {
      const obj = keyword.get(tokens[k].w);
      if (obj) { starts.push({ pos: tokens[t].i, object: obj }); t = k; break; }
    }
  }
  if (!starts.length) return [{ object: detectObject(prompt, hint), text: prompt }];
  const out: { object: CrmObjectId; text: string }[] = [];
  starts.forEach((s, i) => {
    const from = i === 0 ? 0 : s.pos; // the opening verb ("Create") belongs to the first record
    const to = i + 1 < starts.length ? starts[i + 1].pos : prompt.length;
    const text = prompt.slice(from, to).replace(/[\s,;]*(?:and|with|plus|also|then)?[\s,;]*$/i, "").trim();
    if (text) out.push({ object: s.object, text });
  });
  return out;
}

/** Rules-only plan: split, parse each piece with its object forced. */
export function rulesPlan(prompt: string, hint: CrmObjectId, options: Partial<Record<CrmObjectId, Record<string, string[]>>>, today: string): { records: { ref: string; object: CrmObjectId; values: Record<string, string> }[]; notes: string[] } {
  const notes: string[] = [];
  const records = splitPrompt(prompt, hint).map((seg, i) => {
    const r = parsePromptRules(seg.text, seg.object, options[seg.object] ?? {}, today, { force: true });
    notes.push(...r.notes);
    return { ref: `r${i + 1}`, object: seg.object, values: r.values };
  });
  return { records, notes };
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Link lookups to records in the same plan: a lookup whose value names a plan record (or is empty when the plan has exactly one
 * record of that type) points at that record. Existing Salesforce records keep being resolved by name on the server.
 */
export function autoLink<T extends { ref: string; object: CrmObjectId; values: Record<string, string>; links: Record<string, string> }>(records: T[]): T[] {
  const bySobject = (sobject: string) => records.filter(r => CRM_OBJECTS[r.object].sobject === sobject);
  return records.map(rec => {
    const links = { ...rec.links };
    const values = { ...rec.values };
    for (const f of crmFields(rec.object)) {
      if (!f.lookup || links[f.id] || values[`${f.id}__id`]) continue;
      if (f.lookup !== "Account" && f.lookup !== "Contact" && f.lookup !== "ProductCatalog" && f.lookup !== "ProductCategory") continue;
      const candidates = bySobject(f.lookup).filter(c => c.ref !== rec.ref);
      const v = values[f.id]?.trim();
      const named = v ? candidates.filter(c => norm(planRecordName(c)) === norm(v)) : [];
      // Only the record's "home" lookups default to the plan's single Account / Contact (never Reports To / Parent).
      // A Category's Catalog likewise defaults to the plan's single Catalog (never its Parent Category).
      const defaultable = (f.lookup === "Account" && f.sf === "AccountId") || (f.lookup === "Contact" && rec.object === "cases" && f.sf === "ContactId") || (f.lookup === "ProductCatalog" && f.sf === "CatalogId");
      const target = named.length === 1 ? named[0] : !v && defaultable && candidates.length === 1 ? candidates[0] : null;
      if (target) { links[f.id] = target.ref; delete values[f.id]; }
    }
    return { ...rec, links, values };
  });
}

/** Creation order: every record after the records it links to. */
export function orderPlan<T extends { ref: string; object: CrmObjectId; links: Record<string, string> }>(records: T[]): T[] {
  const rank: Record<CrmObjectId, number> = { accounts: 0, contacts: 1, leads: 2, opportunities: 3, cases: 4, catalogs: 5, categories: 6 };
  const pending = [...records].sort((a, b) => rank[a.object] - rank[b.object]);
  const out: T[] = [];
  const done = new Set<string>();
  while (pending.length) {
    const i = pending.findIndex(r => Object.values(r.links).every(ref => done.has(ref) || !records.some(x => x.ref === ref)));
    const next = pending.splice(i === -1 ? 0 : i, 1)[0];
    out.push(next);
    done.add(next.ref);
  }
  return out;
}

/** A placeholder Id used only to validate a record whose link target hasn't been created yet. */
export const PLAN_PLACEHOLDER_ID = "000000000000000AAA";
