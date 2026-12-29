import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";
import { describeObjectCached } from "@/lib/salesforce/describe";

/**
 * Read-only scan of the product's native Salesforce attribute-based adjustments (AttributeAdjustmentCondition +
 * AttributeBasedAdjustment), usually created by the existing Attribute-Based Pricing Procedure. They're shown so
 * the user can see what Salesforce's own pricing already applies. This module never creates, edits, or deletes them.
 * Field names are discovered with Describe because they vary between orgs.
 */
export interface NativeAdjustmentRow {
  ruleId: string;
  conditions: { attribute: string; attributeDefinitionId: string | null; operator: string | null; value: string }[];
  adjustmentType: string | null;
  adjustmentValue: number | null;
  scheduleName: string | null;
  /** The Attribute Pricing Combination procedure that published this rule. Null = created elsewhere (e.g. the Attribute-Based Pricing module). */
  ownerProcedureId?: string | null;
}

export interface NativeAdjustmentScan {
  available: boolean;
  reason: string | null;
  rows: NativeAdjustmentRow[];
}

type Row = Record<string, unknown>;
const rel = (r: Row, path: string): unknown => path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Row)[k] : undefined), r);

export async function scanNativeAdjustments(client: SalesforceClient, productId: string): Promise<NativeAdjustmentScan> {
  try {
    const [cond, aba] = await Promise.all([
      describeObjectCached(client, "AttributeAdjustmentCondition").catch(() => null),
      describeObjectCached(client, "AttributeBasedAdjustment").catch(() => null),
    ]);
    if (!cond || !aba) return { available: false, reason: "This org doesn't expose Salesforce's native attribute-based adjustment objects.", rows: [] };

    const ref = (d: typeof cond, target: string) => d.fields.find(f => f.type === "reference" && (f.referenceTo ?? []).includes(target)) ?? null;
    const byName = (d: typeof cond, re: RegExp) => d.fields.find(f => re.test(f.name)) ?? null;

    const cProduct = ref(cond, "Product2");
    const cRule = ref(cond, "AttributeBasedAdjRule");
    const cAttr = ref(cond, "AttributeDefinition");
    const cValue = byName(cond, /^(StringValue|Value|AttributeValue)$/i);
    const cOp = byName(cond, /^Operator$/i);
    // A checkbox condition keeps its value in BooleanValue ("True"/"False"), read back as the stored "true"/"false".
    const cBool = byName(cond, /^BooleanValue$/i);
    // Number/currency/percent, date and date/time conditions use their own typed fields.
    const cTyped = [/^DoubleValue$/i, /^IntegerValue$/i, /^DateValue$/i, /^DateTimeValue$/i].map(re => byName(cond, re)).filter((f): f is NonNullable<typeof f> => !!f);
    if (!cProduct || !cRule) return { available: false, reason: "AttributeAdjustmentCondition has no product or rule lookup on this org.", rows: [] };

    const cFields = ["Id", cRule.name, ...(cAttr ? [cAttr.name, ...(cAttr.relationshipName ? [`${cAttr.relationshipName}.Name`] : [])] : []), ...(cValue ? [cValue.name] : []), ...(cBool ? [cBool.name] : []), ...cTyped.map(f => f.name), ...(cOp ? [cOp.name] : [])];
    const conds = await client.queryAll<Row>(`SELECT ${[...new Set(cFields)].join(", ")} FROM AttributeAdjustmentCondition WHERE ${cProduct.name} = '${soqlEscape(productId)}' LIMIT 2000`);
    if (conds.length === 0) return { available: true, reason: null, rows: [] };

    const aRule = ref(aba, "AttributeBasedAdjRule");
    const aType = byName(aba, /^(AdjustmentType|PriceAdjustmentType)$/i);
    const aValue = byName(aba, /^(AdjustmentValue|Amount)$/i);
    const aSchedule = ref(aba, "PriceAdjustmentSchedule");
    const ruleIds = [...new Set(conds.map(c => String(c[cRule.name] ?? "")).filter(Boolean))];
    let adjustments: Row[] = [];
    if (aRule && ruleIds.length) {
      const aFields = ["Id", aRule.name, ...(aType ? [aType.name] : []), ...(aValue ? [aValue.name] : []), ...(aSchedule?.relationshipName ? [`${aSchedule.relationshipName}.Name`] : [])];
      adjustments = await client.queryAll<Row>(`SELECT ${[...new Set(aFields)].join(", ")} FROM AttributeBasedAdjustment WHERE ${aRule.name} IN (${ruleIds.map(id => `'${soqlEscape(id)}'`).join(",")}) LIMIT 2000`);
    }

    const rows: NativeAdjustmentRow[] = ruleIds.map(ruleId => {
      const myConds = conds.filter(c => c[cRule.name] === ruleId);
      const adj = aRule ? adjustments.find(a => a[aRule.name] === ruleId) : undefined;
      return {
        ruleId,
        conditions: myConds.map(c => ({
          attribute: String((cAttr?.relationshipName ? rel(c, `${cAttr.relationshipName}.Name`) : null) ?? (cAttr ? c[cAttr.name] : "") ?? ""),
          attributeDefinitionId: cAttr && typeof c[cAttr.name] === "string" ? (c[cAttr.name] as string) : null,
          operator: cOp ? (c[cOp.name] as string | null) ?? null : null,
          value: (() => {
            const s = cValue ? c[cValue.name] : null;
            if (typeof s === "string" && s) return s;
            const b = cBool ? c[cBool.name] : null;
            if (typeof b === "string" && b) return b.toLowerCase();
            for (const f of cTyped) { const x = c[f.name]; if (x !== null && x !== undefined && x !== "") return String(x); }
            return String(s ?? "");
          })(),
        })),
        adjustmentType: adj && aType ? ((adj[aType.name] as string | null) ?? null) : null,
        adjustmentValue: adj && aValue && typeof adj[aValue.name] === "number" ? (adj[aValue.name] as number) : null,
        scheduleName: adj && aSchedule?.relationshipName ? ((rel(adj, `${aSchedule.relationshipName}.Name`) as string | null) ?? null) : null,
      };
    });
    return { available: true, reason: null, rows };
  } catch (err) {
    return { available: false, reason: `Couldn't read native adjustments: ${err instanceof Error ? err.message : String(err)}`, rows: [] };
  }
}
