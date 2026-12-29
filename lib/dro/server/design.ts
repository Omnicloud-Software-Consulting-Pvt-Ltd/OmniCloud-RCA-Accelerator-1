import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { hasObject, s, selectFor } from "@/lib/usage/server/soql";
import { dependencyGraph, designChecks } from "@/lib/dro/orchestration";
import type { DroDesign, DroRef } from "@/lib/dro/types";
import { falloutRules, jeopardyRules } from "./runtime";

type Row = Record<string, unknown>;
const relOf = (r: Row, relName: string | null) => (relName ? ((r[relName] as Row | null) ?? null) : null);
const refOf = (r: Row, idField: string, relName: string | null, ...names: string[]): DroRef | null => {
  const id = s(r, idField);
  if (!id) return null;
  const x = relOf(r, relName);
  return { id, name: x ? names.map(f => s(x, f)).find(Boolean) ?? null : null };
};

/** Flow API name → active / inactive / missing in this org (FlowDefinitionView; read-only). */
export type FlowStatus = "active" | "inactive" | "missing" | "packaged";
/**
 * "packaged" = the only flow with that API name belongs to a managed package / is a template (p15 2026-11-26: CloseCase is
 * SvcCopilotTmpl__CloseCase, IsTemplate) — FlowDefinitionView calls it active, but DRO can’t run it: the Auto Task fails at once with
 * SF_DRO_STEP_API_00127 "couldn’t find an active version of flow". An unmanaged flow with the same name wins.
 */
export async function flowStatuses(client: SalesforceClient, names: string[]): Promise<Record<string, FlowStatus>> {
  const uniq = [...new Set(names.filter(Boolean))];
  const out: Record<string, FlowStatus> = {};
  if (!uniq.length) return out;
  try {
    const rows = (await client.query<Row>(`SELECT ApiName, IsActive, NamespacePrefix, IsTemplate FROM FlowDefinitionView WHERE ApiName IN (${uniq.map(x => `'${soqlEscape(x)}'`).join(",")})`)).records;
    for (const name of uniq) out[name] = flowStatusOf(rows.filter(r => s(r, "ApiName") === name));
  } catch { /* FlowDefinitionView not queryable for this user — leave unchecked */ }
  return out;
}

/** Status of one flow API name from its FlowDefinitionView rows (pure — unit-tested). */
export function flowStatusOf(rows: Row[]): FlowStatus {
  if (!rows.length) return "missing";
  const own = rows.filter(r => !s(r, "NamespacePrefix") && r.IsTemplate !== true);
  if (!own.length) return "packaged";
  return own.some(r => r.IsActive === true) ? "active" : "inactive";
}

/**
 * The org's orchestration DESIGN — groups, step definitions, dependency definitions and scenarios — with the dependency graph's
 * execution layers and the app's completeness checks (incl. whether each step's flow exists). Read-only.
 */
export async function readDesign(client: SalesforceClient, groupId: string | null = null): Promise<DroDesign> {
  const need = ["FulfillmentStepDefinitionGroup", "FulfillmentStepDefinition"];
  for (const o of need) if (!(await hasObject(client, o))) return { groups: [], steps: [], dependencies: [], scenarios: [], layers: [], cycle: [], checks: [{ id: "unavailable", severity: "error", message: `${o} isn't available in this org — Dynamic Revenue Orchestrator may not be enabled, or your user lacks access.`, recordIds: [] }] };

  const gq = await selectFor(client, "FulfillmentStepDefinitionGroup", ["Name", "UsageType"]);
  const sq = await selectFor(client, "FulfillmentStepDefinition", ["Name", "StepType", "Scope", "FlowDefinitionName", "StepDefinitionGroupId"], { IntegrationDefinitionNameId: ["MasterLabel", "DeveloperName"], AssignedToId: ["Name"] });
  const [groupRows, stepRows] = await Promise.all([
    client.queryAll<Row>(`SELECT ${gq.select} FROM FulfillmentStepDefinitionGroup ORDER BY Name LIMIT 2000`),
    client.queryAll<Row>(`SELECT ${sq.select} FROM FulfillmentStepDefinition ORDER BY CreatedDate ASC LIMIT 5000`),
  ]);
  let depRows: Row[] = [];
  if (await hasObject(client, "FulfillmentStepDependencyDef")) {
    const dq = await selectFor(client, "FulfillmentStepDependencyDef", ["Name", "FulfillmentStepDefinitionId", "DependsOnStepDefinitionId", "DependencyScope"]);
    depRows = await client.queryAll<Row>(`SELECT ${dq.select} FROM FulfillmentStepDependencyDef LIMIT 5000`);
  }
  let scRows: Row[] = [];
  let scq: Awaited<ReturnType<typeof selectFor>> | null = null;
  if (await hasObject(client, "ProductFulfillmentScenario")) {
    scq = await selectFor(client, "ProductFulfillmentScenario", ["Name", "Action", "FulfillmentStepDefnGroupId"], { ProductId: ["Name"], ProductClassificationId: ["Name"] });
    scRows = await client.queryAll<Row>(`SELECT ${scq.select} FROM ProductFulfillmentScenario LIMIT 5000`);
  }
  const [jr, fr] = await Promise.all([jeopardyRules(client), falloutRules(client)]);
  const groupName = new Map(groupRows.map(r => [s(r, "Id")!, s(r, "Name") ?? ""]));

  const steps = stepRows.map(r => ({
    id: s(r, "Id")!, name: s(r, "Name") ?? "", groupId: s(r, "StepDefinitionGroupId"), group: groupName.get(s(r, "StepDefinitionGroupId") ?? "") ?? null,
    stepType: s(r, "StepType"), scope: s(r, "Scope"), flowDefinitionName: s(r, "FlowDefinitionName"),
    integration: refOf(r, "IntegrationDefinitionNameId", sq.rel("IntegrationDefinitionNameId"), "MasterLabel", "DeveloperName"),
    assignedTo: refOf(r, "AssignedToId", sq.rel("AssignedToId"), "Name"),
  }));
  const dependencies = depRows.map(r => ({ id: s(r, "Id")!, name: s(r, "Name") ?? "", stepId: s(r, "FulfillmentStepDefinitionId"), dependsOnId: s(r, "DependsOnStepDefinitionId"), scope: s(r, "DependencyScope") }));
  const scenarios = scRows.map(r => ({
    id: s(r, "Id")!, name: s(r, "Name") ?? "", groupId: s(r, "FulfillmentStepDefnGroupId"), action: s(r, "Action"),
    product: refOf(r, "ProductId", scq!.rel("ProductId"), "Name"), classification: refOf(r, "ProductClassificationId", scq!.rel("ProductClassificationId"), "Name"),
  }));
  const groups = groupRows.map(r => ({ id: s(r, "Id")!, name: s(r, "Name") ?? "", usageType: s(r, "UsageType"), stepCount: steps.filter(x => x.groupId === s(r, "Id")).length, scenarioCount: scenarios.filter(x => x.groupId === s(r, "Id")).length }));

  const inScope = groupId ? steps.filter(x => x.groupId === groupId) : steps;
  const ids = new Set(inScope.map(x => x.id));
  const graph = dependencyGraph(inScope.map(x => x.id), dependencies.filter(d => d.stepId && d.dependsOnId && d.stepId !== d.dependsOnId && (ids.has(d.stepId) || ids.has(d.dependsOnId))).map(d => ({ from: d.dependsOnId!, to: d.stepId! })));
  const flows = await flowStatuses(client, inScope.map(x => x.flowDefinitionName).filter((x): x is string => !!x));
  const checks = designChecks({
    groups: groups.map(g => ({ id: g.id, name: g.name })), groupId,
    steps: steps.map(x => ({ id: x.id, name: x.name, groupId: x.groupId, stepType: x.stepType, scope: x.scope, flowDefinitionName: x.flowDefinitionName, integrationDefinitionId: x.integration?.id ?? null, assignedToId: x.assignedTo?.id ?? null })),
    dependencies, scenarios: scenarios.map(x => ({ id: x.id, name: x.name, groupId: x.groupId, productId: x.product?.id ?? null, classificationId: x.classification?.id ?? null, action: x.action })),
    jeopardyStepTypes: jr.map(x => x.stepType).filter((x): x is string => !!x), falloutStepTypes: fr.map(x => x.stepType).filter((x): x is string => !!x), flows,
  });
  return { groups, steps, dependencies, scenarios, layers: graph.layers, cycle: graph.cycle, checks };
}
