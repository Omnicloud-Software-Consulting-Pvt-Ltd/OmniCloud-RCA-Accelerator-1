/**
 * Order routing: an order created from a quote is re-priced by Salesforce (Reprice All before activation). Without a procedure
 * plan for Order, that re-pricing runs the org's default pricing procedure — so an order whose quote was priced by another
 * procedure (Quote procedure plan) silently loses that procedure's own steps. This mirrors the quote routing for orders:
 *   · the same selector field on Order (+ read/edit in the app's permission set, self-assigned only),
 *   · the context attribute hydrated from Order in every context mapping whose SalesTransaction node reads Order,
 *   · an Order procedure plan routing the same procedures as the Quote plan (blank → the org's default pricing procedure),
 *   · the quote's procedure copied to the order (Order field) so the plan picks it.
 * Everything org-specific (context definition, mappings, default procedure, user, API version) is read from the org; each part
 * is skipped when it's already right. Orders whose field is blank keep the default pricing — exactly as before.
 */
import JSZip from "jszip";
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import { metadataDeploy, pollDeployStatus } from "@/lib/pricing-rules/attribute-based/create/soapEnvelope";
import { SELECTOR, addContextAttribute, contextAttributeState, customFieldXml, packageXml, permissionSetXml } from "../selector";
import { assignToSelf, selectorState } from "./selectorSetup";
import { applyPlan, planState, type PlanState, type PlanTarget } from "./quoteRouting";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" && v ? v : null);
const NODE = "SalesTransaction";

export const ORDER_TARGET: PlanTarget = {
  developerName: "OmniCloud_Order_Pricing_Plan", label: "OmniCloud Order Pricing Plan", object: "Order", itemObject: "OrderItem",
  description: "OmniCloud RCA Accelerator: prices an order created from a routed quote with the quote's pricing procedure (Order Pricing Procedure field); every other order with the org's default pricing procedure.",
  sectionDescription: "Orders whose Pricing Procedure is set → that procedure; all others → the org's default pricing procedure.",
};

/** The procedures a plan routes besides its catch-all (blank) option. */
export const routedProcedures = (plan: PlanState) => {
  const catchAll = plan.options.find(o => o.criteria.some(c => c.operator === "IsNull"))?.procedure ?? null;
  return [...new Set(plan.options.map(o => o.procedure).filter((p): p is string => !!p && p !== catchAll))];
};

export interface OrderRoutingStatus {
  fieldExists: boolean;
  context: { onNode: boolean; mapped: string[]; unmapped: string[] };
  plan: PlanState;
  routed: string[];
}

export async function orderRoutingStatus(client: SalesforceClient): Promise<OrderRoutingStatus> {
  const [describe, sel, plan] = await Promise.all([client.describeObject("Order"), selectorState(client), planState(client, ORDER_TARGET)]);
  const st = contextAttributeState(sel.contextXml, NODE, SELECTOR.contextAttribute, "Order", SELECTOR.fieldApiName);
  return { fieldExists: describe.fields.some(f => f.name === SELECTOR.fieldApiName), context: st, plan, routed: plan.version?.active ? routedProcedures(plan) : [] };
}

/** Does the org already price orders whose field is `procedure` with that procedure? (read-only) */
export const routesOrdersTo = (st: OrderRoutingStatus, procedure: string) =>
  st.fieldExists && st.context.onNode && st.context.mapped.length > 0 && st.context.unmapped.length === 0 && st.routed.includes(procedure);

async function deploy(client: SalesforceClient, files: Record<string, string>, types: Record<string, string[]>): Promise<string[]> {
  const zip = new JSZip();
  zip.file("package.xml", packageXml(types, await latestApiVersion(client)));
  for (const [p, c] of Object.entries(files)) zip.file(p, c);
  const started = await metadataDeploy(client, await zip.generateAsync({ type: "base64" }));
  if (!started.id) return ["Salesforce didn't accept the deployment request."];
  const r = await pollDeployStatus(client, started.id, { timeoutMs: 600_000 });
  return r.success ? [] : [...r.componentFailures.map(f => `${f.fullName ?? ""}: ${f.problem}`), r.errorMessage ?? ""].filter(Boolean);
}

/**
 * Sets up (once) everything an order needs to be priced by `procedure`. Configuration change — call only after the user
 * confirmed it. Each part is skipped when it's already right; a part that fails stops the rest and is reported.
 */
export async function ensureOrderRouting(client: SalesforceClient, procedure: string): Promise<{ ready: boolean; steps: string[]; problems: string[] }> {
  const steps: string[] = [], problems: string[] = [];
  const [es] = (await client.query<Row>(`SELECT Id FROM ExpressionSet WHERE ApiName = '${soqlEscape(procedure)}' LIMIT 1`)).records;
  if (!es) return { ready: false, steps, problems: [`Pricing procedure ${procedure} doesn't exist in this org.`] };
  let st = await orderRoutingStatus(client);
  if (routesOrdersTo(st, procedure)) return { ready: true, steps, problems };

  if (!st.fieldExists) {
    // The permission set is deployed with BOTH fields: a permission-set deploy replaces its field permissions.
    const quoteField = (await client.describeObject("Quote")).fields.some(f => f.name === SELECTOR.fieldApiName);
    const objects = quoteField ? ["Quote", "Order"] : ["Order"];
    const errs = await deploy(client, {
      "objects/Order.object": customFieldXml("order"),
      [`permissionsets/${SELECTOR.permissionSet}.permissionset`]: permissionSetXml(objects),
    }, { CustomField: [`Order.${SELECTOR.fieldApiName}`], PermissionSet: [SELECTOR.permissionSet] });
    if (errs.length) return { ready: false, steps, problems: [`Order Pricing Procedure field: ${errs.join("; ")}`] };
    const a = await assignToSelf(client);
    if (!a.assigned) return { ready: false, steps, problems: [`Permission set ${SELECTOR.permissionSet}: ${a.message}`] };
    steps.push(`Created the Order Pricing Procedure field (Order.${SELECTOR.fieldApiName}) and gave permission set ${SELECTOR.permissionSet} access to it.`);
  }

  if (!st.context.onNode || st.context.unmapped.length || !st.context.mapped.length) {
    const sel = await selectorState(client);
    const patch = addContextAttribute({ xml: sel.contextXml, node: NODE, attribute: SELECTOR.contextAttribute, object: "Order", field: SELECTOR.fieldApiName });
    if (patch.errors.length) return { ready: false, steps, problems: patch.errors };
    if (patch.changed) {
      const errs = await deploy(client, { [`contextDefinitions/${sel.contextDefinition}.contextDefinition`]: patch.xml }, { ContextDefinition: [sel.contextDefinition] });
      if (errs.length) return { ready: false, steps, problems: [`Context definition ${sel.contextDefinition}: ${errs.join("; ")}`] };
      steps.push(`Context definition ${sel.contextDefinition}: the pricing procedure is now read from Order in ${patch.mappings.join(", ")}.`);
    }
  }

  st = await orderRoutingStatus(client);
  if (!st.routed.includes(procedure)) {
    try {
      const r = await applyPlan({ client }, [...st.routed, procedure], ORDER_TARGET);
      steps.push(...r.steps);
      if (r.problems.length) problems.push(...r.problems);
    } catch (err) { problems.push(`Order procedure plan: ${err instanceof Error ? err.message : String(err)}`); }
  }
  st = await orderRoutingStatus(client);
  return { ready: routesOrdersTo(st, procedure) && !problems.length, steps, problems };
}

export interface OrderProcedure { quoteId: string | null; quoteProcedure: string | null; fieldExists: boolean; orderProcedure: string | null }

/** The quote's pricing procedure (Quote field) and the order's (Order field, when it exists). Read-only. */
export async function orderProcedure(client: SalesforceClient, orderId: string): Promise<OrderProcedure> {
  const [quoteDescribe, orderDescribe] = await Promise.all([client.describeObject("Quote"), client.describeObject("Order")]);
  const fieldExists = orderDescribe.fields.some(f => f.name === SELECTOR.fieldApiName);
  const onQuote = quoteDescribe.fields.some(f => f.name === SELECTOR.fieldApiName);
  const [o] = (await client.query<Row>(`SELECT QuoteId${fieldExists ? `, ${SELECTOR.fieldApiName}` : ""}${onQuote ? `, Quote.${SELECTOR.fieldApiName}` : ""} FROM Order WHERE Id = '${soqlEscape(orderId)}'`)).records;
  return {
    quoteId: s(o?.QuoteId), fieldExists,
    quoteProcedure: onQuote ? s((o?.Quote as Row | undefined)?.[SELECTOR.fieldApiName]) : null,
    orderProcedure: fieldExists ? s(o?.[SELECTOR.fieldApiName]) : null,
  };
}

/**
 * Copies the quote's pricing procedure to the order when the org already routes orders to it (no configuration change).
 * stamped = the order field changed now (its prices must be recalculated for the procedure to apply).
 */
export async function stampOrderProcedure(client: SalesforceClient, orderId: string): Promise<{ procedure: string | null; stamped: boolean; routed: boolean }> {
  const p = await orderProcedure(client, orderId);
  if (!p.quoteProcedure) return { procedure: null, stamped: false, routed: false };
  if (!p.fieldExists) return { procedure: p.quoteProcedure, stamped: false, routed: false };
  const st = await orderRoutingStatus(client);
  if (!routesOrdersTo(st, p.quoteProcedure)) return { procedure: p.quoteProcedure, stamped: false, routed: false };
  if (p.orderProcedure === p.quoteProcedure) return { procedure: p.quoteProcedure, stamped: false, routed: true };
  await client.updateRecord("Order", orderId, { [SELECTOR.fieldApiName]: p.quoteProcedure });
  return { procedure: p.quoteProcedure, stamped: true, routed: true };
}
