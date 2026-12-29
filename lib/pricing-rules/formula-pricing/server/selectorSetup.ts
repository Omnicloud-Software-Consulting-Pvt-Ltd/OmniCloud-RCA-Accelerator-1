/**
 * Quote-level pricing-procedure selection in the connected org: discover what's there, create the Quote field + its
 * permission set, extend the context definition the org's default pricing procedure uses, and verify. Every org-specific
 * value (default procedure, context definition, mappings, running user, API version) is read from the org.
 * Metadata changes can be validated first (checkOnly) — Salesforce then saves nothing.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { metadataDeploy, metadataRetrieve, pollDeployStatus, pollRetrieveStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { reference } from "@/lib/pricing-rules/attribute-combination/server/procedureDeploy";
import { SELECTOR, addContextAttribute, contextAttributeState, customFieldXml, mappingsReading, packageXml, permissionSetXml } from "../selector";

type Row = Record<string, unknown>;
const tag = (x: string, t: string) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? null;
const NODE = "SalesTransaction";
const OBJECT = "Quote";

export interface SelectorState {
  apiVersion: string;
  defaultProcedure: string;
  contextDefinition: string;
  field: { exists: boolean; apiName: string; type: string | null; length: number | null; visibleToUser: boolean };
  permissionSet: { exists: boolean; id: string | null; assignedToUser: boolean };
  context: { attribute: string; onNode: boolean; mapped: string[]; unmapped: string[]; mappingsReadingQuote: string[] };
  userId: string;
  ready: boolean;
}

export interface DeployReport { step: string; checkOnly: boolean; success: boolean; status: string | null; components: string[]; problems: string[] }

async function retrieveContext(client: SalesforceClient, name: string): Promise<string> {
  const started = await metadataRetrieve(client, [name], "ContextDefinition");
  const status = await pollRetrieveStatus(client, started.id);
  if (!status.success || !status.zipFileBase64) throw new Error(`Retrieving context definition ${name} failed: ${status.errorMessage ?? "no file returned"}`);
  const zip = await JSZip.loadAsync(Buffer.from(status.zipFileBase64, "base64"));
  const entry = Object.values(zip.files).find(f => !f.dir && /contextDefinition/i.test(f.name) && !/package\.xml$/.test(f.name));
  if (!entry) throw new Error(`Salesforce returned no file for context definition ${name}.`);
  return entry.async("string");
}

async function deploy(client: SalesforceClient, step: string, files: Record<string, string>, types: Record<string, string[]>, checkOnly: boolean): Promise<DeployReport> {
  const zip = new JSZip();
  zip.file("package.xml", packageXml(types, await latestApiVersion(client)));
  for (const [p, c] of Object.entries(files)) zip.file(p, c);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }), { checkOnly });
  if (!started.id) return { step, checkOnly, success: false, status: null, components: [], problems: ["Salesforce didn't accept the deployment request."] };
  const s = await pollDeployStatus(client, started.id, { timeoutMs: 600_000 });
  return {
    step, checkOnly, success: s.success, status: s.status,
    components: s.componentSuccesses.map(c => `${c.componentType ?? ""} ${c.fullName ?? ""}`.trim()).filter(c => c && !/package\.xml/.test(c)),
    problems: [...s.componentFailures.map(f => `${f.fullName ?? ""}: ${f.problem}`), ...(s.success ? [] : [s.errorMessage ?? ""]).filter(Boolean)],
  };
}

/** The context definition the org's default pricing procedure runs on (read from the procedure itself). */
async function defaultContext(client: SalesforceClient): Promise<{ procedure: string; context: string }> {
  const ref = await reference(client);
  const header = ref.xml.slice(0, ref.xml.indexOf("<versions>"));
  const context = tag(header, "contextDefinitions");
  if (!context) throw new Error(`The default pricing procedure ${ref.apiName} doesn't name a context definition.`);
  return { procedure: ref.apiName, context };
}

export async function selectorState(client: SalesforceClient): Promise<SelectorState & { contextXml: string }> {
  const [apiVersion, user, dflt] = await Promise.all([latestApiVersion(client), client.getUserInfo(), defaultContext(client)]);
  const userId = String((user as unknown as Row).user_id ?? "");
  const describe = await client.describeObject(OBJECT);
  const f = describe.fields.find(x => x.name === SELECTOR.fieldApiName);
  const [ps] = (await client.query<Row>(`SELECT Id FROM PermissionSet WHERE Name = '${SELECTOR.permissionSet}' LIMIT 1`)).records;
  const psId = ps ? String(ps.Id) : null;
  const assigned = psId && userId ? (await client.query<Row>(`SELECT Id FROM PermissionSetAssignment WHERE PermissionSetId = '${soqlEscape(psId)}' AND AssigneeId = '${soqlEscape(userId)}' LIMIT 1`)).records.length > 0 : false;
  const contextXml = await retrieveContext(client, dflt.context);
  const st = contextAttributeState(contextXml, NODE, SELECTOR.contextAttribute, OBJECT, SELECTOR.fieldApiName);
  const reading = mappingsReading(contextXml, NODE, OBJECT);
  const state: SelectorState = {
    apiVersion, defaultProcedure: dflt.procedure, contextDefinition: dflt.context, userId,
    field: { exists: !!f, apiName: SELECTOR.fieldApiName, type: f?.type ?? null, length: (f as unknown as Row | undefined)?.length as number ?? null, visibleToUser: !!f },
    permissionSet: { exists: !!psId, id: psId, assignedToUser: assigned },
    context: { attribute: SELECTOR.contextAttribute, onNode: st.onNode, mapped: st.mapped, unmapped: st.unmapped, mappingsReadingQuote: reading },
    ready: false,
  };
  state.ready = state.field.exists && state.permissionSet.assignedToUser && st.onNode && st.unmapped.length === 0 && st.mapped.length > 0;
  return { ...state, contextXml };
}

/** Creates (or validates, with checkOnly) the Quote field and its permission set. */
export async function deployField(client: SalesforceClient, checkOnly: boolean): Promise<DeployReport> {
  return deploy(client, "Quote field + permission set", {
    [`objects/${OBJECT}.object`]: customFieldXml(),
    [`permissionsets/${SELECTOR.permissionSet}.permissionset`]: permissionSetXml(),
  }, { CustomField: [`${OBJECT}.${SELECTOR.fieldApiName}`], PermissionSet: [SELECTOR.permissionSet] }, checkOnly);
}

/** Gives the running user the permission set (self-assignment only — other users are assigned by an admin). */
export async function assignToSelf(client: SalesforceClient): Promise<{ assigned: boolean; already: boolean; message: string }> {
  const s = await selectorState(client);
  if (!s.permissionSet.id) return { assigned: false, already: false, message: "The permission set doesn't exist yet." };
  if (s.permissionSet.assignedToUser) return { assigned: true, already: true, message: "Already assigned." };
  await client.createRecord("PermissionSetAssignment", { PermissionSetId: s.permissionSet.id, AssigneeId: s.userId });
  return { assigned: true, already: false, message: "Assigned to the running user." };
}

/** Adds the selection attribute to the default procedure's context definition (or validates it, with checkOnly). */
export async function deployContext(client: SalesforceClient, checkOnly: boolean): Promise<DeployReport & { patch: { addedAttribute: boolean; mappings: string[]; alreadyMapped: string[] } }> {
  const s = await selectorState(client);
  const p = addContextAttribute({ xml: s.contextXml, node: NODE, attribute: SELECTOR.contextAttribute, object: OBJECT, field: SELECTOR.fieldApiName });
  const patch = { addedAttribute: p.addedAttribute, mappings: p.mappings, alreadyMapped: p.alreadyMapped };
  if (p.errors.length) return { step: "Context attribute", checkOnly, success: false, status: null, components: [], problems: p.errors, patch };
  if (!p.changed) return { step: "Context attribute", checkOnly, success: true, status: "Unchanged (already present)", components: [], problems: [], patch };
  const r = await deploy(client, "Context attribute", { [`contextDefinitions/${s.contextDefinition}.contextDefinition`]: p.xml }, { ContextDefinition: [s.contextDefinition] }, checkOnly);
  return { ...r, patch };
}
