/**
 * Clone a Quote or an Order with everything under it: the header, every line item, each line's attribute values, and the
 * bundle relationships between lines (re-pointed at the new lines). Fields are copied only when this org's Describe marks
 * them createable, so it works across org shapes; links that belong only to the source (its opportunity line, its line
 * groups, the order's source quote line, amendment actions…) are not copied, and the copy starts as a new Draft.
 *
 * Amendment / renewal / cancellation documents act on existing assets and are refused — cloning them would create
 * a second change against the same assets.
 *
 * All-or-nothing: if any step fails, the new header is deleted (which removes everything created under it).
 */

export interface CloneSpec {
  label: "Quote" | "Order";
  parent: string;
  line: string;
  /** The line's lookup to the parent (QuoteId / OrderId). */
  lineParentField: string;
  attribute: { object: string; lineField: string };
  relationship: { object: string };
  /** Header fields never copied. */
  parentExclude: string[];
  /** Line fields never copied. */
  lineExclude: string[];
  /** A non-empty value in any of these line fields means the document acts on existing assets → refuse. */
  lineBlockFields: string[];
  /** Revenue Cloud action records on the document (QuoteAction / OrderAction). Only these types may be cloned (a new sale is "Add"). */
  actions: { object: string; parentField: string; allowedTypes: string[] };
  /** Header fields whose truthy value means "refuse" (with the reason). */
  parentBlock: { field: string; reason: string }[];
  nameField: string;
  nameMax: number;
  numberField: string;
  orderBy: string;
}

const SYSTEM = ["Id", "IsDeleted", "CreatedDate", "CreatedById", "LastModifiedDate", "LastModifiedById", "SystemModstamp", "LastViewedDate", "LastReferencedDate"];

export const QUOTE_CLONE: CloneSpec = {
  label: "Quote", parent: "Quote", line: "QuoteLineItem", lineParentField: "QuoteId",
  attribute: { object: "QuoteLineItemAttribute", lineField: "QuoteLineItemId" },
  relationship: { object: "QuoteLineRelationship" },
  parentExclude: ["ContractId", "RelatedWorkId", "ValidationResult", "OwnerId"],
  lineExclude: ["QuoteId", "OpportunityLineItemId", "QuoteActionId", "QuoteLineGroupId", "QuoteLineItemRecipientId", "QuoteRecipientGroupId", "ValidationResult", "BindingInstanceTargetId"],
  lineBlockFields: [],
  actions: { object: "QuoteAction", parentField: "QuoteId", allowedTypes: ["Add"] },
  parentBlock: [],
  nameField: "Name", nameMax: 255, numberField: "QuoteNumber", orderBy: "SortOrder NULLS LAST, CreatedDate",
};

export const ORDER_CLONE: CloneSpec = {
  label: "Order", parent: "Order", line: "OrderItem", lineParentField: "OrderId",
  attribute: { object: "OrderItemAttribute", lineField: "OrderItemId" },
  relationship: { object: "OrderItemRelationship" },
  parentExclude: ["QuoteId", "OriginalOrderId", "ValidationResult", "FulfillmentPlanId", "OrderedDate", "CustomerAuthorizedDate", "CompanyAuthorizedDate", "OwnerId", "IsReductionOrder"],
  lineExclude: ["OrderId", "OriginalOrderItemId", "QuoteLineItemId", "OrderActionId", "OrderItemGroupId", "OrderItemRecipientId", "ValidationResult", "BindingInstanceTargetId", "Status", "LineNumber"],
  lineBlockFields: ["OriginalOrderItemId"],
  actions: { object: "OrderAction", parentField: "OrderId", allowedTypes: ["Add"] },
  parentBlock: [{ field: "IsReductionOrder", reason: "it is a reduction order" }, { field: "OriginalOrderId", reason: "it amends another order" }],
  nameField: "Name", nameMax: 80, numberField: "OrderNumber", orderBy: "CreatedDate",
};

type Row = Record<string, unknown>;
export interface FieldInfo { name: string; createable: boolean; type: string; referenceTo?: string[]; defaultValue?: unknown; picklistValues?: { value: string; active: boolean; defaultValue: boolean }[] }

const has = (v: unknown) => v !== null && v !== undefined && v !== "";

/** Createable, non-system fields to read and copy (address/geo compound parts included; formula/autonumber never createable). */
export function copyableFields(fields: FieldInfo[], exclude: string[]): string[] {
  const ex = new Set([...SYSTEM, ...exclude]);
  return fields.filter(f => f.createable && !ex.has(f.name) && f.type !== "address" && f.type !== "location").map(f => f.name);
}

/** Copy the non-empty copyable values, then apply overrides. */
export function buildPayload(record: Row, copyable: string[], overrides: Row = {}): Row {
  const out: Row = {};
  for (const f of copyable) if (has(record[f])) out[f] = record[f];
  return { ...out, ...overrides };
}

/** Re-points every lookup to an old line at the corresponding new line; a lookup to a line that wasn't cloned is dropped. */
export function remapLineRefs(payload: Row, lineRefFields: string[], idMap: Map<string, string>): Row | null {
  const out = { ...payload };
  for (const f of lineRefFields) {
    const old = out[f];
    if (typeof old !== "string") continue;
    const now = idMap.get(old) ?? idMap.get(old.slice(0, 15));
    if (!now) return null;
    out[f] = now;
  }
  return out;
}

/** The Draft-like starting status: the picklist's default, else a value named Draft, else the first active value. */
export function initialStatus(statusField: FieldInfo | undefined): string | null {
  const vals = (statusField?.picklistValues ?? []).filter(v => v.active);
  return vals.find(v => v.defaultValue)?.value ?? vals.find(v => /^draft$/i.test(v.value))?.value ?? vals[0]?.value ?? null;
}

export function cloneName(name: unknown, number: unknown, max: number): string {
  const base = typeof name === "string" && name.trim() ? name.trim() : typeof number === "string" ? number : "Untitled";
  return `Copy of ${base}`.slice(0, max);
}

const ASSET_CHANGE = (label: string, types: string[]) => `This ${label.toLowerCase()} changes existing assets (${types.join(", ")}), so it can't be cloned — a copy would change the same assets twice. Start a new amendment or renewal from Asset Lifecycle instead.`;

/** Why this document can't be cloned, or null. actionTypes = the types of its QuoteAction / OrderAction records. */
export function blockReason(spec: CloneSpec, parent: Row, lines: Row[], actionTypes: string[] = []): string | null {
  const changing = [...new Set(actionTypes.filter(t => !spec.actions.allowedTypes.includes(t)))];
  if (changing.length) return ASSET_CHANGE(spec.label, changing);
  for (const b of spec.parentBlock) if (has(parent[b.field]) && parent[b.field] !== false) return `This ${spec.label.toLowerCase()} can't be cloned because ${b.reason}.`;
  const assetLine = lines.find(l => spec.lineBlockFields.some(f => has(l[f])));
  if (assetLine) return ASSET_CHANGE(spec.label, ["amendment, renewal or cancellation"]);
  return null;
}

/* ── Execution ── */

export interface CloneClient {
  describe(object: string): Promise<{ fields: FieldInfo[] } | null>;
  query(soql: string): Promise<Row[]>;
  create(object: string, record: Row): Promise<{ id: string } | { error: string }>;
  createMany(object: string, records: Row[]): Promise<({ id: string } | { error: string })[]>;
  delete(object: string, id: string): Promise<void>;
}

export interface CloneResult {
  ok: true;
  id: string;
  number: string | null;
  name: string;
  lines: number;
  attributes: number;
  relationships: number;
  skipped: string[];
}
export type CloneOutcome = CloneResult | { ok: false; status: number; error: string };

const q = (id: string) => `'${id.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export async function cloneTree(c: CloneClient, spec: CloneSpec, sourceId: string): Promise<CloneOutcome> {
  if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(sourceId)) return { ok: false, status: 400, error: `Invalid ${spec.label} Id.` };
  const [pD, lD, aD, rD] = await Promise.all([c.describe(spec.parent), c.describe(spec.line), c.describe(spec.attribute.object), c.describe(spec.relationship.object)]);
  if (!pD || !lD) return { ok: false, status: 501, error: `This org doesn't expose ${spec.parent}/${spec.line}.` };

  const pFields = copyableFields(pD.fields, spec.parentExclude);
  const blockFields = spec.parentBlock.map(b => b.field).filter(f => pD.fields.some(x => x.name === f));
  const readP = [...new Set(["Id", spec.nameField, spec.numberField, ...pFields, ...blockFields])].filter(f => f === "Id" || pD.fields.some(x => x.name === f));
  const [parent] = await c.query(`SELECT ${readP.join(", ")} FROM ${spec.parent} WHERE Id = ${q(sourceId)}`);
  if (!parent) return { ok: false, status: 404, error: `${spec.label} not found or not visible to your user.` };

  const lFields = copyableFields(lD.fields, spec.lineExclude);
  const lineBlock = spec.lineBlockFields.filter(f => lD.fields.some(x => x.name === f));
  const readL = [...new Set(["Id", ...lFields, ...lineBlock])];
  const orderBy = spec.orderBy.split(",").map(s => s.trim()).filter(s => lD.fields.some(x => x.name === s.split(" ")[0])).join(", ") || "CreatedDate";
  const lines = await c.query(`SELECT ${readL.join(", ")} FROM ${spec.line} WHERE ${spec.lineParentField} = ${q(sourceId)} ORDER BY ${orderBy}`);

  const actionTypes = (await c.query(`SELECT Type FROM ${spec.actions.object} WHERE ${spec.actions.parentField} = ${q(sourceId)}`).catch(() => [] as Row[])).map(r => String(r.Type ?? ""));
  const blocked = blockReason(spec, parent, lines, actionTypes);
  if (blocked) return { ok: false, status: 422, error: blocked };

  const status = initialStatus(pD.fields.find(f => f.name === "Status"));
  const name = cloneName(parent[spec.nameField], parent[spec.numberField], spec.nameMax);
  const header = buildPayload(parent, pFields, { ...(pFields.includes(spec.nameField) ? { [spec.nameField]: name } : {}), ...(status && pFields.includes("Status") ? { Status: status } : {}) });
  const created = await c.create(spec.parent, header);
  if ("error" in created) return { ok: false, status: 422, error: `Salesforce didn't create the ${spec.label.toLowerCase()}: ${created.error}` };
  const newId = created.id;
  const fail = async (msg: string): Promise<CloneOutcome> => {
    await c.delete(spec.parent, newId).catch(() => undefined);
    return { ok: false, status: 422, error: `${msg} Nothing was kept — the partial copy was removed.` };
  };

  try {
    // Lines, in order; old line Id → new line Id.
    const idMap = new Map<string, string>();
    for (let i = 0; i < lines.length; i += 200) {
      const chunk = lines.slice(i, i + 200);
      const res = await c.createMany(spec.line, chunk.map(l => buildPayload(l, lFields, { [spec.lineParentField]: newId })));
      for (let k = 0; k < chunk.length; k++) {
        const r = res[k];
        if (!r || "error" in r) return await fail(`Line ${i + k + 1} couldn't be copied: ${r && "error" in r ? r.error : "no result"}.`);
        idMap.set(String(chunk[k].Id), r.id);
        idMap.set(String(chunk[k].Id).slice(0, 15), r.id);
      }
    }
    const oldIds = lines.map(l => String(l.Id));
    const skipped: string[] = [];

    // Attribute values of each line.
    let attributes = 0;
    if (aD && oldIds.length) {
      const aFields = copyableFields(aD.fields, ["ExternalId"]); // the source row's unique key — never copied
      if (aFields.includes(spec.attribute.lineField)) {
        const rows = await c.query(`SELECT Id, ${aFields.join(", ")} FROM ${spec.attribute.object} WHERE ${spec.attribute.lineField} IN (${oldIds.map(q).join(",")})`);
        const payloads = rows.map(r => remapLineRefs(buildPayload(r, aFields), [spec.attribute.lineField], idMap)).filter((x): x is Row => !!x);
        for (let i = 0; i < payloads.length; i += 200) {
          const res = await c.createMany(spec.attribute.object, payloads.slice(i, i + 200));
          const bad = res.find(r => "error" in r);
          if (bad && "error" in bad) return await fail(`An attribute value couldn't be copied: ${bad.error}.`);
          attributes += res.length;
        }
      }
    }

    // Bundle relationships between lines, re-pointed at the new lines.
    let relationships = 0;
    if (rD && oldIds.length) {
      const rFields = copyableFields(rD.fields, []);
      const lineRefs = rD.fields.filter(f => f.createable && f.type === "reference" && (f.referenceTo ?? []).includes(spec.line)).map(f => f.name);
      const main = lineRefs[0];
      if (main) {
        const rows = await c.query(`SELECT Id, ${rFields.join(", ")} FROM ${spec.relationship.object} WHERE ${lineRefs.map(f => `${f} IN (${oldIds.map(q).join(",")})`).join(" OR ")}`);
        const payloads: Row[] = [];
        for (const r of rows) {
          const p = remapLineRefs(buildPayload(r, rFields), lineRefs, idMap);
          if (p) payloads.push(p); else skipped.push(`A bundle link pointing outside this ${spec.label.toLowerCase()} was not copied.`);
        }
        for (let i = 0; i < payloads.length; i += 200) {
          const res = await c.createMany(spec.relationship.object, payloads.slice(i, i + 200));
          const bad = res.find(r => "error" in r);
          if (bad && "error" in bad) return await fail(`A bundle relationship couldn't be copied: ${bad.error}.`);
          relationships += res.length;
        }
      }
    }

    const [back] = await c.query(`SELECT Id, ${[spec.numberField, spec.nameField].filter(f => pD.fields.some(x => x.name === f)).join(", ")} FROM ${spec.parent} WHERE Id = ${q(newId)}`);
    return { ok: true, id: newId, number: (back?.[spec.numberField] as string) ?? null, name: (back?.[spec.nameField] as string) ?? name, lines: lines.length, attributes, relationships, skipped };
  } catch (e) {
    return await fail(`Copy failed: ${e instanceof Error ? e.message : String(e)}.`);
  }
}
