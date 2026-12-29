import { CRM_OBJECTS, crmFields, lookupIdKey, type CrmObjectId } from "@/lib/crm/objects";
import { isEmail, matchOption, parseAmount, parseDate } from "@/lib/crm/values";
import { lookupScopeId, resolveLookup, SFID, type CrmApi, type Resolution } from "./api";
import { convertLead, isConvertedStatus, leadStatuses, openStatus, type LeadConversion } from "./leadConvert";

export interface BuiltPayload {
  sobject: string;
  fields: Record<string, unknown>;
  /** Form values that were NOT sent, and why (field missing in the org / not writable). */
  skipped: { id: string; label: string; reason: string }[];
  /** Blocking problems — nothing is sent while any exist. */
  errors: { id: string; label: string; message: string }[];
  /** Lookup field id → the Salesforce Id it resolved to. */
  resolvedIds: Record<string, string>;
}

/** Lookup resolutions shared across many rows of one import (same name → one query). */
export type LookupCache = Map<string, Promise<Resolution>>;

/**
 * Form values (UI field ids, lookups with their picked Id under `<id>__id`) → the Salesforce create payload, checked against the
 * org's live describe: only fields that exist and are createable are sent, picklists must be the org's own values, numbers / dates
 * / emails are parsed, and every lookup is an Id the user picked or a name that matches EXACTLY one record. Reads only.
 * `mode: "update"` (the Edit form) checks `updateable` instead of `createable`, and a field the form SENT empty clears it
 * (null) — a field not sent at all is left untouched.
 */
export async function buildPayload(api: CrmApi, object: CrmObjectId, values: Record<string, unknown>, today: string, cache?: LookupCache, opts: { mode?: "create" | "update" } = {}): Promise<BuiltPayload> {
  const update = opts.mode === "update";
  const spec = CRM_OBJECTS[object];
  const describe = await api.describe(spec.sobject);
  const byName = new Map(describe.fields.map(f => [f.name, f]));
  const out: BuiltPayload = { sobject: spec.sobject, fields: {}, skipped: [], errors: [], resolvedIds: {} };
  const val = (k: string) => (typeof values[k] === "string" ? (values[k] as string).trim() : typeof values[k] === "number" ? String(values[k]) : "");

  for (const f of crmFields(object)) {
    const raw = val(f.id);
    const pickedId = f.lookup ? val(lookupIdKey(f.id)) : "";
    const df = byName.get(f.sf);
    const writable = !!df && (update ? !!df.updateable : !!df.createable);
    if (!raw && !pickedId) {
      if (f.required) out.errors.push({ id: f.id, label: f.label, message: `${f.label} is required.` });
      else if (update && writable && df!.nillable !== false && f.id in values) out.fields[f.sf] = null;
      continue;
    }
    if (!df || !writable) {
      const reason = !df ? `${spec.sobject}.${f.sf} doesn't exist in this org` : `${spec.sobject}.${f.sf} isn't ${update ? "editable" : "writable"} for your user`;
      if (f.required) out.errors.push({ id: f.id, label: f.label, message: `${f.label} can't be saved: ${reason}.` });
      else out.skipped.push({ id: f.id, label: f.label, reason });
      continue;
    }
    const err = (message: string) => out.errors.push({ id: f.id, label: f.label, message });

    if (f.lookup) {
      if (pickedId) {
        if (!SFID.test(pickedId)) { err(`${f.label}: "${pickedId}" isn't a Salesforce Id.`); continue; }
        out.fields[f.sf] = pickedId;
        out.resolvedIds[f.id] = pickedId;
        continue;
      }
      // A Case's Contact must belong to the Case's Account, a Category's parent to the Category's Catalog; other lookups aren't scoped.
      const accountId = lookupScopeId(object, f.lookup, out.fields);
      const key = `${f.lookup}|${accountId ?? ""}|${raw.toLowerCase()}`;
      let pending = cache?.get(key);
      if (!pending) { pending = resolveLookup(api, f.lookup, raw, accountId); cache?.set(key, pending); }
      const r = await pending;
      if (r.status === "resolved") { out.fields[f.sf] = r.record.id; out.resolvedIds[f.id] = r.record.id; }
      else err(r.status === "ambiguous"
        ? `${f.label}: "${raw}" matches ${r.candidates.length} ${f.lookup} records (${r.candidates.slice(0, 4).map(c => c.name).join(", ")}) — pick one from the list.`
        : `${f.label}: no ${f.lookup === "Pricebook2" ? "active price book" : f.lookup === "ProductCatalog" ? "catalog" : f.lookup === "ProductCategory" ? (accountId ? "category in this catalog" : "category") : f.lookup} named "${raw}" in this org.`);
      continue;
    }

    switch (f.type) {
      case "select": {
        const active = (df.picklistValues ?? []).filter(p => p.active).map(p => p.value);
        if (active.length) {
          const hit = matchOption(raw, active);
          if (hit) out.fields[f.sf] = hit;
          else if (df.restrictedPicklist || df.type === "picklist") err(`${f.label}: "${raw}" isn't a value in this org (${active.slice(0, 8).join(", ")}${active.length > 8 ? ", …" : ""}).`);
          else out.fields[f.sf] = raw;
        } else out.fields[f.sf] = raw;
        break;
      }
      case "currency":
      case "number": {
        const n = parseAmount(raw);
        if (n === null) { err(`${f.label}: "${raw}" isn't a number.`); break; }
        if (df.type === "int" && !Number.isInteger(n)) { err(`${f.label} must be a whole number.`); break; }
        if (df.type === "percent" && (n < 0 || n > 100)) { err(`${f.label} must be between 0 and 100.`); break; }
        out.fields[f.sf] = n;
        break;
      }
      case "date": {
        const d = parseDate(raw, today);
        if (!d) { err(`${f.label}: "${raw}" isn't a date (use YYYY-MM-DD).`); break; }
        // Date-time fields (e.g. ProductCatalog.EffectiveStartDate) get the start of that day, UTC.
        out.fields[f.sf] = df.type === "datetime" ? `${d}T00:00:00.000Z` : d;
        break;
      }
      case "email":
        if (!isEmail(raw)) { err(`${f.label}: "${raw}" isn't a valid email address.`); break; }
        out.fields[f.sf] = raw;
        break;
      default:
        if (df.length && raw.length > df.length) { err(`${f.label} is too long (${raw.length}/${df.length} characters).`); break; }
        out.fields[f.sf] = raw;
    }
  }
  return out;
}

/** The records a lead conversion produced, with their names, for the app to show and link. */
export interface CreatedConversion extends LeadConversion {
  records: { sobject: "Account" | "Contact" | "Opportunity"; id: string; name: string }[];
}

/**
 * Validate + create. Returns the new Id; throws nothing for validation problems (they come back as `errors`).
 * Leads: a converted Status (LeadStatus.IsConverted) is not written as a plain value — the lead is inserted with the org's default
 * open status and then converted natively, creating its Account, Contact and Opportunity. If conversion fails, the just-created
 * lead is deleted again so no half-converted lead is left behind, and Salesforce's reason comes back as an error.
 */
export async function createCrmRecord(api: CrmApi, object: CrmObjectId, values: Record<string, unknown>, today: string) {
  const built = await buildPayload(api, object, values, today);
  if (built.errors.length) return { success: false as const, errors: built.errors, skipped: built.skipped };

  let convertTo: string | null = null;
  if (object === "leads" && typeof built.fields.Status === "string") {
    const statuses = await leadStatuses(api);
    if (isConvertedStatus(statuses, built.fields.Status)) {
      const open = openStatus(statuses);
      if (!open) return { success: false as const, errors: [{ id: "status", label: "Lead Status", message: "This org has no open (non-converted) Lead Status to create the lead with before converting it." }], skipped: built.skipped };
      convertTo = built.fields.Status;
      built.fields.Status = open;
    }
  }

  const { id } = await api.create(built.sobject, built.fields);
  if (!convertTo) return { success: true as const, id, sobject: built.sobject, fields: built.fields, skipped: built.skipped };

  let conversion: LeadConversion;
  try {
    conversion = await convertLead(api, id, convertTo);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    let cleanup = "The lead was not kept.";
    try { await api.remove("Lead", id); } catch { cleanup = `The lead itself was created (${id}) with status "${String(built.fields.Status)}" — convert or delete it in Salesforce.`; }
    return { success: false as const, errors: [{ id: "status", label: "Lead Status", message: `Salesforce couldn't convert the lead: ${reason} ${cleanup}` }], skipped: built.skipped };
  }

  const converted = await describeConversion(api, conversion);
  return { success: true as const, id, sobject: built.sobject, fields: { ...built.fields, Status: convertTo }, skipped: built.skipped, conversion: converted };
}

/** A conversion result + the names of the Account / Contact / Opportunity it created (for the app to show and link). */
export async function describeConversion(api: CrmApi, conversion: LeadConversion): Promise<CreatedConversion> {
  const names = (await api.query<{ ConvertedAccount?: { Name?: string } | null; ConvertedContact?: { Name?: string } | null; ConvertedOpportunity?: { Name?: string } | null }>(
    `SELECT ConvertedAccount.Name, ConvertedContact.Name, ConvertedOpportunity.Name FROM Lead WHERE Id = '${conversion.leadId}'`,
  ).catch(() => []))[0];
  const records: CreatedConversion["records"] = [
    { sobject: "Account", id: conversion.accountId, name: names?.ConvertedAccount?.Name ?? "Account" },
    { sobject: "Contact", id: conversion.contactId, name: names?.ConvertedContact?.Name ?? "Contact" },
  ];
  if (conversion.opportunityId) records.push({ sobject: "Opportunity", id: conversion.opportunityId, name: names?.ConvertedOpportunity?.Name ?? "Opportunity" });
  return { ...conversion, records };
}
