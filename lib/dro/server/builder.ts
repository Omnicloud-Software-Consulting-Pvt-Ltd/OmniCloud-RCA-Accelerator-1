import type Anthropic from "@anthropic-ai/sdk";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { billingDescribe } from "@/lib/billing/server/discovery";
import { callClaude } from "@/lib/billing/server/ai";
import { hasObject, s } from "@/lib/usage/server/soql";
import { type CompositeSubrequest,
  BLUEPRINT_AI_SYSTEM, COMPOSITE_LIMIT, DEFAULT_BLUEPRINT_OPTIONS, blueprintGroups, blueprintNames, buildCompositeRequests, conditionProducts, normalizeBlueprint, validateBlueprint,
  type BlueprintIssue, type BlueprintOptions, type DroBlueprint, type ResolvedNames,
} from "@/lib/dro/blueprint";
import type { DroBuilderOptions, DroCreatedRecord, DroResolution } from "@/lib/dro/types";
import { flowStatuses } from "./design";
import { falloutRules, jeopardyRules } from "./runtime";
import { duplicateRuleIssues } from "@/lib/dro/ruleDuplicates";

type Row = Record<string, unknown>;
const inList = (xs: string[]) => xs.map(x => `'${soqlEscape(x)}'`).join(",");

async function picklist(client: SalesforceClient, sobject: string, field: string, fallback: string[]): Promise<string[]> {
  try {
    const f = (await billingDescribe(client, sobject)).fields.find(x => x.name === field);
    const v = (f?.picklistValues ?? []).filter(p => p.active).map(p => p.value);
    return v.length ? v : fallback;
  } catch { return fallback; }
}

/** The org's own picklist values for every blueprint field (falls back to the verified values when describe has none). */
export async function blueprintOptions(client: SalesforceClient): Promise<BlueprintOptions> {
  const d = DEFAULT_BLUEPRINT_OPTIONS;
  const [stepTypes, scopes, usageTypes, actions, durationUnits, retryPolicies, allocationTypes] = await Promise.all([
    picklist(client, "FulfillmentStepDefinition", "StepType", d.stepTypes),
    picklist(client, "FulfillmentStepDefinition", "Scope", d.scopes),
    picklist(client, "FulfillmentStepDefinitionGroup", "UsageType", d.usageTypes),
    picklist(client, "ProductFulfillmentScenario", "Action", d.actions),
    picklist(client, "FulfillmentStepJeopardyRule", "EstimatedDurationUnit", d.durationUnits),
    picklist(client, "FulfillmentFalloutRule", "RetryPolicy", d.retryPolicies),
    picklist(client, "FulfillmentStepDefinition", "TaskAllocationType", d.allocationTypes),
  ]);
  return { stepTypes, scopes, usageTypes, actions, durationUnits, retryPolicies, allocationTypes };
}

/** Dropdown data for the manual builder: picklists, integrations, queues, active autolaunched flows, existing group names. Read-only. */
export async function builderOptions(client: SalesforceClient): Promise<DroBuilderOptions> {
  const safe = async <T>(f: () => Promise<T>, fb: T) => { try { return await f(); } catch { return fb; } };
  const [options, integrations, queues, flows, groups] = await Promise.all([
    blueprintOptions(client),
    safe(async () => (await client.query<Row>("SELECT Id, DeveloperName, MasterLabel FROM IntegrationProviderDef ORDER BY MasterLabel LIMIT 500")).records.map(r => ({ id: s(r, "Id")!, name: s(r, "MasterLabel") ?? s(r, "DeveloperName") })), []),
    safe(async () => (await client.query<Row>("SELECT Id, Name FROM Group WHERE Type = 'Queue' ORDER BY Name LIMIT 500")).records.map(r => ({ id: s(r, "Id")!, name: s(r, "Name") })), []),
    safe(async () => (await client.query<Row>("SELECT ApiName, Label, IsActive FROM FlowDefinitionView WHERE ProcessType = 'AutoLaunchedFlow' AND NamespacePrefix = null AND IsTemplate = false ORDER BY Label LIMIT 1000")).records.map(r => ({ apiName: s(r, "ApiName")!, label: s(r, "Label"), active: r.IsActive === true })), []),
    safe(async () => (await hasObject(client, "FulfillmentStepDefinitionGroup")) ? (await client.query<Row>("SELECT Name FROM FulfillmentStepDefinitionGroup ORDER BY Name LIMIT 2000")).records.map(r => s(r, "Name") ?? "") : [], [] as string[]),
  ]);
  return { options, integrations, queues, flows, existingGroups: groups };
}

/** Resolve rows by exact name (case-insensitive) — one match = found, several = ambiguous, none = not found. */
function pickByName(rows: { id: string; names: (string | null)[]; active?: boolean }[], name: string) {
  const k = name.trim().toLowerCase();
  return rows.filter(r => r.names.some(x => x?.toLowerCase() === k));
}

/**
 * Validate a blueprint: the pure checks (lib/dro/blueprint.ts) + resolution of every name against this org (flows, integrations,
 * queues / users, products, classifications) + a duplicate-group check. Nothing is written.
 */
export async function resolveBlueprint(client: SalesforceClient, bp: DroBlueprint): Promise<{ issues: BlueprintIssue[]; resolutions: DroResolution[]; ids: ResolvedNames; requestPreview: ReturnType<typeof buildCompositeRequests>["requests"] }> {
  const options = await blueprintOptions(client);
  const issues = validateBlueprint(bp, options);
  const names = blueprintNames(bp);
  const resolutions: DroResolution[] = [];
  const ids: ResolvedNames = { integrations: {}, assignees: {}, queues: {}, products: {}, classifications: {} };
  const record = (kind: DroResolution["kind"], name: string, matches: { id: string }[], label: string, store?: Record<string, string>) => {
    if (matches.length === 1) { resolutions.push({ kind, name, status: "found", id: matches[0].id, message: `${label} "${name}" found.` }); if (store) store[name] = matches[0].id; return; }
    const status = matches.length ? "ambiguous" : "not-found";
    resolutions.push({ kind, name, status, id: null, message: matches.length ? `${matches.length} ${label}s are named "${name}" — rename one in Salesforce or pick another.` : `${label} "${name}" doesn't exist in this org.` });
    issues.push({ path: kind, severity: "error", message: matches.length ? `${label} "${name}" is ambiguous (${matches.length} matches).` : `${label} "${name}" doesn't exist in this org.` });
  };

  const flows = await flowStatuses(client, names.flows);
  for (const name of names.flows) {
    const st = flows[name];
    if (!st) { resolutions.push({ kind: "flow", name, status: "found", id: null, message: `Flow "${name}" couldn't be checked (no access to flow definitions).` }); continue; }
    resolutions.push({ kind: "flow", name, status: st === "active" ? "found" : st === "inactive" ? "inactive" : "not-found", id: null, message: st === "active" ? `Flow "${name}" is active.` : st === "inactive" ? `Flow "${name}" has no active version.` : `Flow "${name}" doesn't exist in this org.` });
    if (st === "packaged") { issues.push({ path: "flow", severity: "error", message: `Flow "${name}" only exists as a managed-package / template flow — DRO can’t run it (Auto Task fails: "couldn’t find an active version"). Use one of your own active autolaunched flows.` }); continue; }
    if (st !== "active") issues.push({ path: "flow", severity: "error", message: st === "inactive" ? `Flow "${name}" has no active version — activate it first.` : `Flow "${name}" doesn't exist in this org (use the flow's API name).` });
  }
  if (names.integrations.length) {
    const rows = (await client.query<Row>(`SELECT Id, DeveloperName, MasterLabel FROM IntegrationProviderDef WHERE DeveloperName IN (${inList(names.integrations)}) OR MasterLabel IN (${inList(names.integrations)}) LIMIT 200`)).records.map(r => ({ id: s(r, "Id")!, names: [s(r, "DeveloperName"), s(r, "MasterLabel")] }));
    for (const name of names.integrations) record("integration", name, pickByName(rows, name), "Integration provider definition", ids.integrations);
  }
  // A rule that repeats one already in the org conflicts (fallout) or is ambiguous (jeopardy) — checked once integrations are resolved.
  if (bp.falloutRules.length || bp.jeopardyRules.length) {
    const [fallout, jeopardy] = await Promise.all([falloutRules(client).catch(() => []), jeopardyRules(client).catch(() => [])]);
    issues.push(...duplicateRuleIssues(bp, ids.integrations, { fallout, jeopardy }));
  }
  const queueNames = [...new Set([...names.assignees, ...names.queues])];
  if (queueNames.length) {
    const queues = (await client.query<Row>(`SELECT Id, Name, DeveloperName FROM Group WHERE Type = 'Queue' AND (Name IN (${inList(queueNames)}) OR DeveloperName IN (${inList(queueNames)})) LIMIT 200`)).records.map(r => ({ id: s(r, "Id")!, names: [s(r, "Name"), s(r, "DeveloperName")] }));
    const users = names.assignees.length ? (await client.query<Row>(`SELECT Id, Name, Username FROM User WHERE IsActive = true AND (Name IN (${inList(names.assignees)}) OR Username IN (${inList(names.assignees)})) LIMIT 200`)).records.map(r => ({ id: s(r, "Id")!, names: [s(r, "Name"), s(r, "Username")] })) : [];
    for (const name of names.assignees) {
      const q = pickByName(queues, name);
      record("assignee", name, q.length ? q : pickByName(users, name), "Queue or user", ids.assignees);
      // Salesforce (p13, 2026-11-19): a step assigned to a QUEUE needs TaskAllocationType ("Step Assignment Method is invalid" otherwise).
      if (q.length === 1) bp.steps.forEach((s, i) => {
        if (s.assignedTo?.trim() === name && !s.taskAllocationType) issues.push({ path: `steps.${i}.taskAllocationType`, severity: "error", message: `Step "${s.name}" is assigned to the queue "${name}" — Salesforce requires a task allocation (Step Assignment Method: ContextBased, LeastLoaded or RoundRobin) for queue assignment.` });
      });
    }
    for (const name of names.queues) record("queue", name, pickByName(queues, name), "Queue", ids.queues);
  }
  if (names.products.length) {
    const decomposing = names.decompositionDestinations.length > 0;
    let scopeValues: string[] = [];
    if (decomposing) {
      const f = (await billingDescribe(client, "Product2")).fields.find(x => x.name === "DecompositionScope");
      scopeValues = (f?.picklistValues ?? []).filter(p => p.active).map(p => p.value);
      if (!f) issues.push({ path: "decompositions", severity: "error", message: "Product2 has no DecompositionScope field in this org — DRO product decomposition isn't available here." });
      ids.decompositionScope = scopeValues.includes("OrderLineItem") ? "OrderLineItem" : scopeValues[0] ?? "OrderLineItem";
      // Salesforce decomposes only into products of the Product2 "Technical" record type (Trailhead "Define an Order Decomposition";
      // verified p13 2026-11-19 — Commercial-type destinations left DecompositionStatus NotSubmitted).
      const rt = (await client.query<Row>("SELECT Id FROM RecordType WHERE SobjectType = 'Product2' AND DeveloperName = 'Technical' AND IsActive = true LIMIT 1")).records[0];
      ids.technicalRecordTypeId = rt ? s(rt, "Id") : null;
      if (!rt) issues.push({ path: "decompositions", severity: "error", message: "This org has no active Product2 \"Technical\" record type — Salesforce decomposes commercial products only into technical products. Enable Dynamic Revenue Orchestrator's product record types first." });
    }
    const raw = (await client.query<Row>(`SELECT Id, Name${decomposing ? ", DecompositionScope, RecordTypeId" : ""} FROM Product2 WHERE Name IN (${inList(names.products)}) LIMIT 200`)).records;
    const rows = raw.map(r => ({ id: s(r, "Id")!, names: [s(r, "Name")], scope: s(r, "DecompositionScope"), recordTypeId: s(r, "RecordTypeId") }));
    const destinations = new Set(names.decompositionDestinations.map(n => n.toLowerCase()));
    ids.newProducts = [];
    ids.scopeProducts = {};
    for (const name of names.products) {
      const matches = pickByName(rows, name);
      if (destinations.has(name.toLowerCase()) && matches.length === 0) {
        ids.newProducts.push(name);
        resolutions.push({ kind: "product", name, status: "found", id: null, message: `Fulfillment product "${name}" doesn't exist — it will be created (active, Decomposition Scope ${ids.decompositionScope}).` });
        continue;
      }
      record("product", name, matches, "Product", ids.products);
      const m = matches.length === 1 ? rows.find(r => r.id === matches[0].id) : null;
      if (m && destinations.has(name.toLowerCase()) && ids.technicalRecordTypeId && m.recordTypeId !== ids.technicalRecordTypeId) {
        issues.push({ path: "decompositions", severity: "error", message: `"${name}" isn't a Technical product — Salesforce only decomposes into products of the Technical record type, so this rule would never run. Use a technical product, or a new name (the builder then creates it as a technical product).` });
        continue;
      }
      if (m && destinations.has(name.toLowerCase()) && !m.scope) {
        ids.scopeProducts[name] = m.id;
        resolutions.push({ kind: "product", name, status: "found", id: m.id, message: `"${name}" has no Decomposition Scope — it will be set to ${ids.decompositionScope}.` });
      }
    }
    // A step condition stores the product's Id inside its condition text — a product created in this same transaction has none yet.
    for (const name of conditionProducts(bp)) if (ids.newProducts.some(p => p.toLowerCase() === name.toLowerCase()))
      issues.push({ path: "steps", severity: "error", message: `A step condition checks "${name}", which this plan creates — create the product first (run the plan without that condition), then add the condition on Fulfillment Step Definitions.` });
    // The same source → destination rule must not exist twice (Salesforce would decompose the line twice).
    const pairs = (bp.decompositions ?? []).map(d => ({ d, src: ids.products[d.source.trim()], dst: ids.products[d.destination.trim()] })).filter(x => x.src && x.dst);
    if (pairs.length && (await hasObject(client, "ProductFulfillmentDecompRule"))) {
      const existing = (await client.query<Row>(`SELECT Id, Name, SourceProductId, DestinationProductId FROM ProductFulfillmentDecompRule WHERE SourceProductId IN (${inList(pairs.map(x => x.src))}) LIMIT 500`)).records;
      for (const x of pairs) {
        const dup = existing.find(r => s(r, "SourceProductId") === x.src && s(r, "DestinationProductId") === x.dst);
        if (dup) issues.push({ path: "decompositions", severity: "error", message: `A decomposition rule "${s(dup, "Name")}" already decomposes "${x.d.source}" into "${x.d.destination}" — remove this row.` });
      }
    } else if (pairs.length || names.decompositionDestinations.length) {
      if (!(await hasObject(client, "ProductFulfillmentDecompRule"))) issues.push({ path: "decompositions", severity: "error", message: "ProductFulfillmentDecompRule isn't available in this org." });
    }
  }
  // p15 (2026-11-26): ProductFulfillmentScenario has NO ProductClassificationId — fitToOrg would silently drop it and create a scenario
  // with neither product nor classification, which never runs. Refuse classification scenarios where the field doesn't exist.
  if (bp.scenarios.some(sc => sc.productClassification?.trim())) {
    const has = await billingDescribe(client, "ProductFulfillmentScenario").then(d => d.fields.some(f => f.name === "ProductClassificationId" && f.createable !== false)).catch(() => true);
    if (!has) bp.scenarios.forEach((sc, i) => {
      if (sc.productClassification?.trim()) issues.push({ path: `scenarios.${i}.productClassification`, severity: "error", message: `Scenario "${sc.name || i + 1}" uses a product classification, but this org's fulfillment scenarios can only point at a product — pick the technical product instead.` });
    });
  }
  if (names.classifications.length && (await hasObject(client, "ProductClassification"))) {
    const rows = (await client.query<Row>(`SELECT Id, Name FROM ProductClassification WHERE Name IN (${inList(names.classifications)}) LIMIT 200`)).records.map(r => ({ id: s(r, "Id")!, names: [s(r, "Name")] }));
    for (const name of names.classifications) record("classification", name, pickByName(rows, name), "Product classification", ids.classifications);
  }
  // Every stage is a new step definition group — none may exist already (one query for all stages).
  const groupNames = blueprintGroups(bp).map(g => g.name.trim()).filter(Boolean);
  if (groupNames.length) {
    const existing = (await client.query<Row>(`SELECT Id, Name FROM FulfillmentStepDefinitionGroup WHERE Name IN (${inList(groupNames)}) LIMIT 200`)).records;
    blueprintGroups(bp).forEach((g, i) => {
      const dup = existing.find(r => (s(r, "Name") ?? "").toLowerCase() === g.name.trim().toLowerCase());
      if (!dup) return;
      resolutions.push({ kind: "group", name: g.name, status: "exists", id: s(dup, "Id"), message: `A step definition group named "${g.name}" already exists.` });
      issues.push({ path: i === 0 ? "group.name" : `stages.${i - 1}.name`, severity: "error", message: `A step definition group named "${g.name}" already exists — choose another name (add steps to the existing group on Fulfillment Step Definitions).` });
    });
  }
  let requestPreview: CompositeSubrequest[] = [];
  if (!issues.some(i => i.severity === "error")) {
    const fit = await fitToOrg(client, buildCompositeRequests(bp, ids, client.apiVersion).requests);
    requestPreview = fit.requests;
    issues.push(...fit.dropped.map(d => ({ path: d.sobject, severity: "warning" as const, message: `${d.sobject} has no writable "${d.field}" field in this org — it won't be saved (${d.records.join(", ")}).` })));
  }
  return { issues, resolutions, ids, requestPreview };
}

/**
 * Drop body fields the org can't create on each sObject (Describe: field exists AND createable). DRO objects differ by release / org:
 * p13 (2026-11-19) FulfillmentStepDefinition has no Description, so an AI blueprint with step descriptions failed at Create with
 * INVALID_FIELD after validation passed. Composite references ("@{…}") are kept. A Describe that fails leaves the body unchanged.
 */
export async function fitToOrg(client: SalesforceClient, requests: CompositeSubrequest[]): Promise<{ requests: CompositeSubrequest[]; dropped: { sobject: string; field: string; records: string[] }[] }> {
  const sobjectOf = (url: string) => url.split("/sobjects/")[1]?.split("/")[0] ?? "";
  const createable = new Map<string, Set<string> | null>();
  for (const o of new Set(requests.map(r => sobjectOf(r.url)).filter(Boolean))) {
    try { createable.set(o, new Set((await client.describeObject(o)).fields.filter(f => f.createable).map(f => f.name))); }
    catch { createable.set(o, null); }
  }
  const dropped = new Map<string, { sobject: string; field: string; records: string[] }>();
  const out = requests.map(r => {
    const allowed = createable.get(sobjectOf(r.url));
    if (!allowed || !r.body || typeof r.body !== "object") return r;
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r.body as Record<string, unknown>)) {
      if (allowed.has(k)) { body[k] = v; continue; }
      const key = `${sobjectOf(r.url)}.${k}`;
      const d = dropped.get(key) ?? { sobject: sobjectOf(r.url), field: k, records: [] };
      d.records.push(String((r.body as Record<string, unknown>).Name ?? r.referenceId));
      dropped.set(key, d);
    }
    return { ...r, body };
  });
  return { requests: out, dropped: [...dropped.values()] };
}

interface CompositeResponse { compositeResponse: { body: unknown; httpStatusCode: number; referenceId: string }[] }
interface GraphResponse { graphs: { graphId: string; isSuccessful: boolean; graphResponse: CompositeResponse }[] }

/**
 * Send the subrequests all-or-nothing: a Composite request (allOrNone) up to 25 subrequests, else ONE Composite Graph (up to 500 nodes,
 * also all-or-nothing, same "@{ref.id}" references) — a multi-stage blueprint (several groups + workspace items) easily needs more than 25.
 */
export async function sendAllOrNothing(client: SalesforceClient, requests: CompositeSubrequest[]): Promise<CompositeResponse & { via: "composite" | "graph" }> {
  if (requests.length <= COMPOSITE_LIMIT) {
    const res = await client.request<CompositeResponse>("/composite", { method: "POST", body: JSON.stringify({ allOrNone: true, compositeRequest: requests }) });
    return { ...res, via: "composite" };
  }
  const res = await client.request<GraphResponse>("/composite/graph", { method: "POST", body: JSON.stringify({ graphs: [{ graphId: "dro_blueprint", compositeRequest: requests }] }) });
  const g = res.graphs?.[0];
  return { compositeResponse: g?.graphResponse?.compositeResponse ?? [], via: "graph" };
}

/**
 * Create the whole blueprint as ONE all-or-nothing Composite request (group → steps → dependencies → scenarios → rules → workspace).
 * Re-validates first; if anything fails Salesforce rolls back every record and the failing record's errors are returned.
 */
export async function createBlueprint(client: SalesforceClient, bp: DroBlueprint): Promise<{ success: boolean; created: DroCreatedRecord[]; errors: string[]; issues: BlueprintIssue[]; technical?: unknown }> {
  const v = await resolveBlueprint(client, bp);
  if (v.issues.some(i => i.severity === "error")) return { success: false, created: [], errors: ["Nothing was created — fix the errors first."], issues: v.issues };
  const built = buildCompositeRequests(bp, v.ids, client.apiVersion);
  const { labels } = built;
  // Only fields this org can create are sent (validation already listed any dropped ones as warnings).
  const { requests } = await fitToOrg(client, built.requests);
  const res = await sendAllOrNothing(client, requests);
  const failures = res.compositeResponse.filter(r => r.httpStatusCode >= 400);
  if (failures.length) {
    const errors = failures.flatMap(f => (Array.isArray(f.body) ? f.body : [f.body]).map(e => ({ ref: f.referenceId, e: e as { errorCode?: string; message?: string } })))
      .filter(x => x.e?.errorCode !== "PROCESSING_HALTED")
      .map(x => `${labels[x.ref]?.label ?? x.ref}: ${x.e?.message ?? JSON.stringify(x.e)}${x.e?.errorCode ? ` (${x.e.errorCode})` : ""}`);
    return { success: false, created: [], errors: errors.length ? [`Nothing was saved (Salesforce rolled back every record).`, ...errors] : ["Salesforce rejected the request; nothing was saved."], issues: v.issues, technical: { compositeRequest: requests, compositeResponse: res.compositeResponse } };
  }
  // PATCH (scope on an existing product) returns 204 with no body — its Id is the last URL segment.
  const urlId = (ref: string) => { const q = requests.find(x => x.referenceId === ref); return q?.method === "PATCH" ? q.url.split("/").pop() ?? null : null; };
  const created = res.compositeResponse.map(r => ({ referenceId: r.referenceId, sobject: labels[r.referenceId]?.sobject ?? "", label: labels[r.referenceId]?.label ?? r.referenceId, id: (r.body as { id?: string } | null)?.id ?? urlId(r.referenceId) }));
  return { success: true, created, errors: [], issues: v.issues };
}

/** Natural language → an EDITABLE blueprint (+ the validation preview). Nothing is written. */
export async function aiBlueprint(client: SalesforceClient, anthropic: Anthropic, prompt: string) {
  const x = await callClaude(anthropic, BLUEPRINT_AI_SYSTEM, prompt, 4000);
  const blueprint = normalizeBlueprint(x);
  const notes = Array.isArray(x.notes) ? (x.notes as unknown[]).filter((n): n is string => typeof n === "string") : [];
  const validation = await resolveBlueprint(client, blueprint);
  return { blueprint, notes, validation };
}
