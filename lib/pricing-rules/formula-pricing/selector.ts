/**
 * Quote-level pricing-procedure selection: a Quote text field holding the API name of the pricing procedure a quote should
 * be priced with, exposed to the pricing engine through the org's sales-transaction context definition (an attribute on the
 * SalesTransaction node, hydrated from the Quote field in every context mapping whose SalesTransaction node reads Quote).
 * The names below are this application's own (the same in every org); everything org-specific — which context definition,
 * which mappings, which users — is discovered from the connected org. Pure (XML in, XML out) so it is unit-tested.
 */

export const SELECTOR = {
  /** Quote custom field (without the namespace an org might add — resolve the real name from describe). */
  fieldApiName: "OmniCloud_Pricing_Procedure__c",
  fieldLabel: "Pricing Procedure",
  fieldLength: 80,
  fieldDescription: "OmniCloud RCA Accelerator: API name of the pricing procedure this quote is priced with (blank = the org's default pricing). Set from the app; read by the Procedure Plan.",
  /** Context attribute / tag on the SalesTransaction node. */
  contextAttribute: "OmniCloudPricingProcedure",
  permissionSet: "OmniCloud_Formula_Pricing",
  permissionSetLabel: "OmniCloud Formula Pricing",
} as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The selector field for `noun` records ("quote" for Quote; "order" for Order — the same field name on every routed object). */
export function customFieldXml(noun = "quote"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">
    <fields>
        <fullName>${SELECTOR.fieldApiName}</fullName>
        <description>${esc(noun === "quote" ? SELECTOR.fieldDescription : SELECTOR.fieldDescription.replace(/this quote/g, `this ${noun}`))}</description>
        <externalId>false</externalId>
        <inlineHelpText>Leave blank to price this ${esc(noun)} with the org's default pricing procedure.</inlineHelpText>
        <label>${SELECTOR.fieldLabel}</label>
        <length>${SELECTOR.fieldLength}</length>
        <required>false</required>
        <trackHistory>false</trackHistory>
        <type>Text</type>
        <unique>false</unique>
    </fields>
</CustomObject>
`;
}

/** The permission set granting read/edit on the selector field of every listed object (all of them — a deploy sets the whole set). */
export function permissionSetXml(objects: string[] = ["Quote"]): string {
  const perms = objects.map(o => `
    <fieldPermissions>
        <editable>true</editable>
        <field>${o}.${SELECTOR.fieldApiName}</field>
        <readable>true</readable>
    </fieldPermissions>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <description>OmniCloud RCA Accelerator: read and set the Quote Pricing Procedure field used to route quotes to a formula pricing procedure.</description>${perms}
    <hasActivationRequired>false</hasActivationRequired>
    <label>${SELECTOR.permissionSetLabel}</label>
</PermissionSet>
`;
}

export function packageXml(types: Record<string, string[]>, apiVersion: string): string {
  const t = Object.entries(types).map(([name, members]) => `<types>${members.map(m => `<members>${m}</members>`).join("")}<name>${name}</name></types>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata">${t}<version>${apiVersion.replace(/^v/, "")}</version></Package>`;
}

/* ── Context definition ── */

/** Top-level blocks `<tag>…</tag>` at their nesting depth (non-overlapping), with offsets. */
function blocks(xml: string, tag: string, from = 0, to = xml.length): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  const open = `<${tag}>`, close = `</${tag}>`;
  let i = xml.indexOf(open, from);
  while (i >= 0 && i < to) {
    let depth = 1, j = i + open.length;
    while (depth > 0) {
      const o = xml.indexOf(open, j), c = xml.indexOf(close, j);
      if (c < 0) return out;
      if (o >= 0 && o < c) { depth++; j = o + open.length; } else { depth--; j = c + close.length; }
    }
    out.push({ start: i, end: j, text: xml.slice(i, j) });
    i = xml.indexOf(open, j);
  }
  return out;
}
/** The block's own value for `tag` (ignoring nested child blocks of the named kinds). */
const ownTag = (text: string, tag: string, nested: string[]) => {
  let t = text;
  for (const n of nested) t = t.replace(new RegExp(`<${n}>[\\s\\S]*?</${n}>`, "g"), "");
  return (t.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)) ?? [])[1] ?? null;
};

export interface ContextPatchInput { xml: string; node: string; attribute: string; object: string; field: string }
export interface ContextPatchResult { xml: string; changed: boolean; addedAttribute: boolean; mappings: string[]; alreadyMapped: string[]; errors: string[] }

/** The context mappings whose `node` node mapping reads `object` (e.g. every mapping that hydrates SalesTransaction from Quote). */
export function mappingsReading(xml: string, node: string, object: string): string[] {
  return blocks(xml, "contextMappings")
    .filter(m => blocks(m.text, "contextNodeMappings").some(nm => ownTag(nm.text, "contextNode", ["contextAttributeMappings"]) === node && ownTag(nm.text, "object", ["contextAttributeMappings"]) === object))
    .map(m => ownTag(m.text, "title", ["contextNodeMappings", "contextMappingIntents"]) ?? "");
}

/**
 * Adds a string attribute (with its tag) to `node`, and a hydration mapping `object.field` for it in every mapping whose
 * `node` node mapping reads `object`. Idempotent: an attribute or mapping that's already there is left alone.
 */
export function addContextAttribute(input: ContextPatchInput): ContextPatchResult {
  const { node, attribute, object, field } = input;
  let xml = input.xml;
  const errors: string[] = [];
  const nodeBlock = blocks(xml, "contextNodes").find(b => ownTag(b.text, "title", ["contextAttributes", "contextTags"]) === node);
  if (!nodeBlock) return { xml, changed: false, addedAttribute: false, mappings: [], alreadyMapped: [], errors: [`The context definition has no ${node} node.`] };
  if (ownTag(nodeBlock.text, "customMappingAllowed", ["contextAttributes", "contextTags"]) === "false") errors.push(`The ${node} node doesn't allow custom attributes.`);
  const attrs = blocks(nodeBlock.text, "contextAttributes");
  const exists = attrs.some(a => ownTag(a.text, "title", ["contextTags"]) === attribute);
  let addedAttribute = false;
  if (!exists && !errors.length) {
    const attr = `<contextAttributes>
                <contextTags>
                    <title>${attribute}</title>
                </contextTags>
                <customMappingAllowed>false</customMappingAllowed>
                <dataType>string</dataType>
                <fieldType>inputoutput</fieldType>
                <key>false</key>
                <localizationDisabled>false</localizationDisabled>
                <title>${attribute}</title>
                <transient>false</transient>
                <value>false</value>
            </contextAttributes>`;
    const insertAt = nodeBlock.start + (attrs.length ? attrs[attrs.length - 1].end : nodeBlock.text.indexOf(">") + 1);
    xml = `${xml.slice(0, insertAt)}\n            ${attr}${xml.slice(insertAt)}`;
    addedAttribute = true;
  }

  const mappings: string[] = [], alreadyMapped: string[] = [];
  const targets = mappingsReading(xml, node, object);
  if (!targets.length) errors.push(`No context mapping reads ${object} into the ${node} node.`);
  // Patch from the end of the document backwards so earlier offsets stay valid.
  const patches: { at: number; text: string; title: string }[] = [];
  for (const m of blocks(xml, "contextMappings")) {
    const title = ownTag(m.text, "title", ["contextNodeMappings", "contextMappingIntents"]) ?? "";
    if (!targets.includes(title)) continue;
    for (const nm of blocks(m.text, "contextNodeMappings")) {
      if (ownTag(nm.text, "contextNode", ["contextAttributeMappings"]) !== node || ownTag(nm.text, "object", ["contextAttributeMappings"]) !== object) continue;
      const present = blocks(nm.text, "contextAttributeMappings").some(a => ownTag(a.text, "contextAttribute", ["contextAttrHydrationDetails"]) === attribute);
      if (present) { alreadyMapped.push(title); continue; }
      const nodeTag = nm.text.lastIndexOf(`<contextNode>${node}</contextNode>`);
      const at = m.start + nm.start + nodeTag;
      patches.push({ at, title, text: `<contextAttributeMappings>
                    <contextAttrHydrationDetails>
                        <objectName>${object}</objectName>
                        <queryAttribute>${field}</queryAttribute>
                    </contextAttrHydrationDetails>
                    <contextAttribute>${attribute}</contextAttribute>
                    <contextInputAttributeName>${attribute}</contextInputAttributeName>
                </contextAttributeMappings>
                ` });
    }
  }
  for (const p of patches.sort((a, b) => b.at - a.at)) { xml = xml.slice(0, p.at) + p.text + xml.slice(p.at); mappings.push(p.title); }
  return { xml, changed: addedAttribute || mappings.length > 0, addedAttribute, mappings: mappings.reverse(), alreadyMapped, errors };
}

/** Is `attribute` on `node` and hydrated from `object.field` in every mapping that reads `object`? (verification of a retrieved definition) */
export function contextAttributeState(xml: string, node: string, attribute: string, object: string, field: string): { onNode: boolean; mapped: string[]; unmapped: string[] } {
  const nodeBlock = blocks(xml, "contextNodes").find(b => ownTag(b.text, "title", ["contextAttributes", "contextTags"]) === node);
  const onNode = !!nodeBlock && blocks(nodeBlock.text, "contextAttributes").some(a => ownTag(a.text, "title", ["contextTags"]) === attribute);
  const mapped: string[] = [], unmapped: string[] = [];
  for (const m of blocks(xml, "contextMappings")) {
    const title = ownTag(m.text, "title", ["contextNodeMappings", "contextMappingIntents"]) ?? "";
    const nms = blocks(m.text, "contextNodeMappings").filter(nm => ownTag(nm.text, "contextNode", ["contextAttributeMappings"]) === node && ownTag(nm.text, "object", ["contextAttributeMappings"]) === object);
    if (!nms.length) continue;
    const ok = nms.every(nm => blocks(nm.text, "contextAttributeMappings").some(a => ownTag(a.text, "contextAttribute", ["contextAttrHydrationDetails"]) === attribute && a.text.includes(`<queryAttribute>${field}</queryAttribute>`)));
    (ok ? mapped : unmapped).push(title);
  }
  return { onNode, mapped, unmapped };
}
