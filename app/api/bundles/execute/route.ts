import { NextRequest } from "next/server";
import { SalesforceClient, SESSION_COOKIE, decodeSession, clientFromSession } from "@/lib/salesforce/client";
import { addBundleComponent, ensureComponentGroup, setComponentRequired } from "@/lib/bundles/server/relationships";
import { checkBundleDuplicate } from "@/lib/bundles/server/duplicateCheck";
import { effectiveBundleCode, isSameBundle } from "@/lib/bundles/bundleCode";
import { isContinuableBundleDuplicate } from "@/lib/duplicateDetection";
import { describeRefresh, refreshPricingTables, stalePricingDataFor } from "@/lib/pricing/pricingDataFreshness";
import { rampApiFor } from "@/lib/ramp/server/api";
import { planBundleCommercials, priceAndVerify, resolveAndLinkSellingModels, type CommercialItem } from "@/lib/bundles/server/commercials";

/* ─────────────────────────────────────────────────────────────────────────────
 * Types
 * ─────────────────────────────────────────────────────────────────────────── */

interface AttributeDefinition {
  name: string;
  type: "Picklist" | "Text" | "Number" | "Boolean";
  values?: string[];
  required?: boolean;
}

interface ParsedProduct {
  name: string;
  price: number;
  isDependency: boolean;
  dependencyOf?: string | null;
  sellingModel?: string;
  /** Optional Price Book name for this product; inherits its bundle’s, which defaults to the Standard Price Book. */
  priceBook?: string;
  category?: string;
  attributes?: AttributeDefinition[];
  /** ProductRelatedComponent.IsComponentRequired — defaults to true when absent. Set false for a component the prompt (AI parse) or the Bundle Importer marks optional. */
  isRequired?: boolean;
  /** ProductRelatedComponent.Quantity — how many of this component one bundle contains; absent = 1. */
  quantity?: number;
  /** true = priced separately (DoesBundlePriceIncludeChild false); false = included in the bundle price; absent/null = Salesforce's default. */
  pricedSeparately?: boolean | null;
}

interface ParsedBundle {
  bundleName: string;
  /** Optional — when the caller (AI parse or Bundle Import) has a real Bundle Code, it's also checked for duplicates (§13) and used instead of an auto-generated one. */
  bundleCode?: string;
  description?: string;
  category?: string;
  catalog?: string;
  sellingModel?: string;
  /** Optional Price Book name for this bundle and (by inheritance) its components; omitted = Standard Price Book. */
  priceBook?: string;
  bundleType?: string;
  products: ParsedProduct[];
  nestedBundles?: ParsedBundle[];
  dependencies?: { source: string; target: string; targetPrice: number; type?: string }[];
  attributes?: AttributeDefinition[];
  totalPrice: number;
}

interface DepRule {
  id: string;
  type: "AUTO_ADD" | "DEPENDS_ON" | "REQUIRES" | "EXCLUDES";
  source: string;
  target: string;
  active: boolean;
  validationStatus: string;
}

interface HierarchyState {
  leafProductIds:         Record<string, string>;
  bundleIds:              Record<string, string>;
  depProductIds:          Record<string, string>;
  productSellingModelIds: Record<string, string>;
  pricebookId:            string;
}

interface DepProductEntry extends ParsedProduct {
  ownerBundleName: string;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Hierarchy helpers
 * ─────────────────────────────────────────────────────────────────────────── */

interface BundleEntry { bundle: ParsedBundle; parentName: string | null; depth: number; }
interface LeafEntry   { product: ParsedProduct; ownerBundleName: string; }

function flattenHierarchy(root: ParsedBundle): { bundles: BundleEntry[]; leaves: LeafEntry[] } {
  const bundles: BundleEntry[] = [];
  const leaves:  LeafEntry[]   = [];
  const seen = new Set<string>();

  function walk(b: ParsedBundle, parent: string | null, depth: number) {
    bundles.push({ bundle: b, parentName: parent, depth });
    for (const p of b.products ?? []) {
      const key = p.name.toLowerCase();
      if (!seen.has(key)) { seen.add(key); leaves.push({ product: p, ownerBundleName: b.bundleName }); }
    }
    for (const child of b.nestedBundles ?? []) walk(child, b.bundleName, depth + 1);
  }
  walk(root, null, 0);
  return { bundles, leaves };
}

function buildMap<T>(root: ParsedBundle, getBundleVal: (b: ParsedBundle) => T, getProductVal: (p: ParsedProduct, b: ParsedBundle) => T): Record<string, T> {
  const map: Record<string, T> = {};
  function walk(b: ParsedBundle) {
    map[b.bundleName] = getBundleVal(b);
    for (const p of b.products ?? []) map[p.name] = getProductVal(p, b);
    for (const child of b.nestedBundles ?? []) walk(child);
  }
  walk(root);
  return map;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Utilities
 * ─────────────────────────────────────────────────────────────────────────── */

function soqlEscape(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function generateCode(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

function sseEvent(ctrl: ReadableStreamDefaultController, enc: TextEncoder, data: object) {
  ctrl.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`));
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Product helpers — CORRECT RCA types:
 *   Leaf product  → Type omitted (null/empty) — NEVER Base/Component/Set
 *   Bundle        → Type = "Bundle"
 * ─────────────────────────────────────────────────────────────────────────── */

async function resolveLeafProduct(
  client: SalesforceClient, name: string,
  extraFields: Record<string, unknown>,
  onLog: (level: string, msg: string) => void,
): Promise<{ id: string; action: "created" | "reused" } | null> {
  try {
    // Leaf products must NOT have Type=Base/Set/Component — look for compatible existing records
    const res = await client.query<{ Id: string; Type: string | null }>(
      `SELECT Id, Type FROM Product2 WHERE Name = '${soqlEscape(name)}' ORDER BY CreatedDate DESC LIMIT 10`,
    );
    if (res.records.length > 0) {
      const INCOMPATIBLE = new Set(["Base", "Set", "Component"]);
      const compatible = res.records.find(r => !r.Type || !INCOMPATIBLE.has(r.Type));
      if (compatible) {
        onLog("warning", `⚠ Reused: ${name} → ${compatible.Id}`);
        return { id: compatible.Id, action: "reused" };
      }
      onLog("warning", `All existing '${name}' records have incompatible Type — creating new compatible record`);
    }
  } catch { /* fall through */ }

  const result = await client.createRecord("Product2", {
    Name: name,
    ProductCode: generateCode(name),
    IsActive: true,
    ...extraFields,
    // No Type field set — leaf products have null/empty Type in RCA
  });

  if (result.success) {
    onLog("success", `✓ Created: ${name} → ${result.id}`);
    return { id: result.id, action: "created" };
  }
  onLog("error", `✗ Failed: ${name}: ${JSON.stringify(result.errors)}`);
  return null;
}

/**
 * Reuse an existing Product2 only when it is the SAME bundle: identical name AND identical ProductCode (isSameBundle). A
 * same-named record with a different code is a different bundle and is left alone. New bundles are saved with `code`
 * (the bundle's own code, else the one derived from its name).
 */
async function resolveBundleProduct(
  client: SalesforceClient, name: string,
  extraFields: Record<string, unknown>,
  onLog: (level: string, msg: string) => void,
  code?: string | null,
  /** A nested bundle named without a code: the one existing bundle with that exact name is the one meant. */
  reuseByName = false,
): Promise<{ id: string; action: "created" | "reused" | "updated" } | null> {
  try {
    const res = await client.query<{ Id: string; Type: string | null; Name: string; ProductCode: string | null }>(
      `SELECT Id, Type, Name, ProductCode FROM Product2 WHERE Name = '${soqlEscape(name)}' ORDER BY CreatedDate DESC LIMIT 20`,
    );
    const same = res.records.filter(r => isSameBundle(r, name, code));
    if (!same.length && reuseByName) {
      const bundles = res.records.filter(r => r.Type === "Bundle");
      if (bundles.length === 1) {
        onLog("warning", `⚠ Reused existing bundle: ${name} (${bundles[0].ProductCode ?? "no code"}) → ${bundles[0].Id}`);
        return { id: bundles[0].Id, action: "reused" };
      }
      if (bundles.length > 1) {
        onLog("error", `✗ ${bundles.length} bundles are named "${name}" (${bundles.map(b => b.ProductCode ?? b.Id).join(", ")}); give the nested bundle's product code so the right one is used.`);
        return null;
      }
    }
    if (same.length > 0) {
      const rec = same.find(r => r.Type === "Bundle") ?? same[0];
      if (rec.Type === "Bundle") {
        onLog("warning", `⚠ Reused bundle: ${name} → ${rec.Id}`);
        return { id: rec.Id, action: "reused" };
      }
      try {
        await client.updateRecord("Product2", rec.Id, { Type: "Bundle" });
        onLog("warning", `⚠ Updated to Type=Bundle: ${name} → ${rec.Id}`);
        return { id: rec.Id, action: "updated" };
      } catch {
        onLog("warning", `Could not update Type on '${name}' — using as-is`);
        return { id: rec.Id, action: "reused" };
      }
    }
  } catch { /* fall through */ }

  const result = await client.createRecord("Product2", {
    Name: name,
    ProductCode: effectiveBundleCode(name, code),
    IsActive: true,
    Type: "Bundle",
    ...extraFields,
  });

  if (result.success) {
    onLog("success", `✓ Created bundle: ${name} → ${result.id}`);
    return { id: result.id, action: "created" };
  }
  onLog("error", `✗ Failed bundle: ${name}: ${JSON.stringify(result.errors)}`);
  return null;
}

/**
 * A bundle with optional components must be configurable during the sale: Salesforce requires every component of a Static
 * bundle (Configure During Sale blank or Not Allowed) to be added by default, so the seller could never leave one out.
 */
type SaleConfigShape = { products?: { isRequired?: boolean }[]; nestedBundles?: SaleConfigShape[] };
/** Salesforce also only lets a Static parent hold Static children, so a bundle containing a configurable nested bundle must be configurable too. */
function isConfigurableBundle(b: SaleConfigShape): boolean {
  return (b.products ?? []).some(p => p.isRequired === false) || (b.nestedBundles ?? []).some(isConfigurableBundle);
}
function configurableIfOptional(b: SaleConfigShape): Record<string, unknown> {
  return isConfigurableBundle(b) ? { ConfigureDuringSale: "Allowed" } : {};
}

/**
 * Nested bundles — and components that are themselves existing bundles (e.g. a bundle listed as a component in an import) —
 * may be Salesforce bundles reused by name, whose Configure During Sale the parse can't see. Bottom-up,
 * any parent holding a configurable child (as stored in Salesforce) is made configurable too, otherwise Salesforce rejects the
 * relationship ("You can add only static products as child components of a static parent product").
 * Returns the names of the bundles that were changed.
 */
async function promoteParentsOfConfigurableChildren(
  client: SalesforceClient, entries: { bundle: ParsedBundle; depth: number }[], ids: Record<string, string>,
  onLog: (level: string, msg: string) => void,
): Promise<Set<string>> {
  const promoted = new Set<string>();
  const childNames = (b: ParsedBundle) => [...(b.nestedBundles ?? []).map(c => c.bundleName), ...(b.products ?? []).map(p => p.name)];
  const withChildren = entries.filter(e => childNames(e.bundle).length).sort((a, b) => b.depth - a.depth);
  for (const { bundle: parent } of withChildren) {
    const parentId = ids[parent.bundleName];
    const childIds = [...new Set(childNames(parent).map(n => ids[n]).filter(Boolean))];
    if (!parentId || !childIds.length) continue;
    try {
      const res = await client.query<{ Id: string; Name: string; ConfigureDuringSale: string | null }>(
        `SELECT Id, Name, ConfigureDuringSale FROM Product2 WHERE Id IN (${[parentId, ...childIds].map(i => `'${soqlEscape(i)}'`).join(",")})`,
      );
      const isStatic = (v: string | null) => !v || v === "NotAllowed";
      const parentRec = res.records.find(r => r.Id === parentId);
      const configurableChild = res.records.find(r => r.Id !== parentId && !isStatic(r.ConfigureDuringSale));
      if (parentRec && configurableChild && isStatic(parentRec.ConfigureDuringSale)) {
        await client.updateRecord("Product2", parentId, { ConfigureDuringSale: configurableChild.ConfigureDuringSale });
        promoted.add(parent.bundleName);
        onLog("warning", `⚠ ${parent.bundleName} set to Configure During Sale = ${configurableChild.ConfigureDuringSale}, because its component bundle ${configurableChild.Name} is configurable (Salesforce only allows static children in a static bundle)`);
      }
    } catch (err) {
      onLog("error", `✗ Couldn't check whether ${parent.bundleName} must be configurable: ${(err as Error).message}`);
    }
  }
  return promoted;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Relationship helper — ProductRelatedComponent
 * ─────────────────────────────────────────────────────────────────────────── */

async function createRelationship(
  client: SalesforceClient,
  parentId: string, childId: string,
  parentName: string, childName: string,
  seq: number, batchNum: number,
  relationshipTypeId: string | null,
  send: (data: object) => void,
  isRequired: boolean = true,
  quantity?: number,
  groupId?: string | null,
  pricedSeparately?: boolean | null,
): Promise<boolean> {
  try {
    const result = await addBundleComponent(client, parentId, childId, { sequence: seq, relationshipTypeId, isComponentRequired: isRequired, isDefaultComponent: isRequired, quantity, groupId, pricedSeparately });
    if ("error" in result) {
      send({ type: "log", batch: batchNum, level: "error", message: `Relationship failed: ${parentName} → ${childName}: ${result.error}` });
      return false;
    }
    if (result.action === "reused") {
      send({ type: "log", batch: batchNum, level: "warning", message: `⚠ Relationship exists: ${parentName} → ${childName}` });
      return true;
    }
    send({ type: "record_created", batch: batchNum, sobject: "ProductRelatedComponent", id: result.id, name: `${parentName} → ${childName}` });
    send({ type: "log", batch: batchNum, level: "success", message: `✓ ${parentName} → ${childName} (${result.id})` });
    return true;
  } catch (err) {
    send({ type: "log", batch: batchNum, level: "error", message: `Relationship error: ${parentName} → ${childName}: ${(err as Error).message}` });
    return false;
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Attribute helper — ProductAttributeDefinition
 * Valid attributes: anything except Price, PricebookEntry, Category, Catalog, SKU-like fields
 * ─────────────────────────────────────────────────────────────────────────── */

const SKIP_ATTR_NAMES = /price|pricebook|catalog|category|sku|product_?code|upc|ean/i;

async function createAttribute(
  client: SalesforceClient,
  productId: string,
  attr: AttributeDefinition,
  batchNum: number,
  send: (data: object) => void,
): Promise<boolean> {
  if (SKIP_ATTR_NAMES.test(attr.name)) {
    send({ type: "log", batch: batchNum, level: "warning", message: `Skipping reserved attribute: ${attr.name}` });
    return false;
  }

  try {
    // Check if ProductAttributeDefinition is accessible
    const existing = await client.query<{ Id: string }>(
      `SELECT Id FROM ProductAttribute WHERE ProductId = '${soqlEscape(productId)}' AND Name = '${soqlEscape(attr.name)}' LIMIT 1`,
    ).catch(() => ({ records: [] as { Id: string }[] }));

    if (existing.records.length > 0) {
      send({ type: "log", batch: batchNum, level: "warning", message: `⚠ Attribute exists: ${attr.name}` });
      return true;
    }

    const result = await client.createRecord("ProductAttribute", {
      Name: attr.name,
      ProductId: productId,
      IsRequired: attr.required ?? false,
    });

    if (result.success) {
      send({ type: "record_created", batch: batchNum, sobject: "ProductAttribute", id: result.id, name: attr.name });
      send({ type: "log", batch: batchNum, level: "success", message: `✓ Attribute: ${attr.name} → ${result.id}` });
      return true;
    }
    send({ type: "log", batch: batchNum, level: "warning", message: `Attribute not supported: ${attr.name}: ${JSON.stringify(result.errors)}` });
  } catch {
    send({ type: "log", batch: batchNum, level: "warning", message: `ProductAttribute not accessible in org — skipping attributes` });
  }
  return false;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Route
 * ─────────────────────────────────────────────────────────────────────────── */

export async function POST(req: NextRequest) {
  const cookie  = req.cookies.get(SESSION_COOKIE);
  const session = cookie?.value ? decodeSession(cookie.value) : null;
  if (!session) {
    return new Response(
      `data: ${JSON.stringify({ type: "error", message: "Not authenticated" })}\n\n`,
      { status: 401, headers: { "Content-Type": "text/event-stream" } },
    );
  }

  let bundle: ParsedBundle;
  let depRules: DepRule[] = [];
  /** Set only when the user explicitly chose "Continue" in the duplicate modal — the Id of the existing bundle they confirmed. */
  let confirmedExistingBundleId: string | null = null;
  try {
    const body = await req.json();
    bundle = body.bundle;
    if (typeof body.confirmedExistingBundleId === "string" && body.confirmedExistingBundleId) confirmedExistingBundleId = body.confirmedExistingBundleId;
    if (!bundle?.bundleName) throw new Error("bundle.bundleName is required");
    if (Array.isArray(body.depRules)) depRules = body.depRules;
  } catch (err) {
    return new Response(
      `data: ${JSON.stringify({ type: "error", message: (err as Error).message })}\n\n`,
      { status: 400, headers: { "Content-Type": "text/event-stream" } },
    );
  }

  const sfClient = clientFromSession(session, { apiVersion: "v62.0" });
  const encoder  = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: object) => sseEvent(controller, encoder, data);

      /* ── Duplicate Prevention — the final, race-condition-safe gate (§21).
       * A frontend pre-check (POST /api/bundles/check-duplicate) already ran
       * before the user got here; this is the authority. Checked BEFORE any
       * batch runs, and only against the ROOT bundle name/code the user
       * actually asked to create — nested bundles and leaf/dependency
       * products keep their existing legitimate reuse-by-name behavior
       * (§16), which is not a duplicate error.
       *
       * The ONLY way past an exact match is the user's explicit "Continue"
       * decision, and only when it names the very record that conflicts
       * right now AND that record is already a Bundle (exact name) — then
       * the root is that existing bundle (reuse/update, never a second
       * same-named record). A confirmation for a different Id, a Code-only
       * match, or a plain Product collision still blocks. */
      let confirmedRootId: string | null = null;
      try {
        const duplicate = await checkBundleDuplicate(sfClient, { name: bundle.bundleName, code: bundle.bundleCode });
        if (duplicate.isDuplicate) {
          const confirmed = confirmedExistingBundleId === duplicate.recordId && isContinuableBundleDuplicate(duplicate);
          if (!confirmed) {
            send({ type: "duplicate", ...duplicate });
            controller.close();
            return;
          }
          confirmedRootId = duplicate.recordId;
          send({ type: "log", batch: 0, level: "warning", message: `⚠ Continuing with existing bundle "${duplicate.recordName}" (${duplicate.recordId}) — confirmed by user` });
        }
      } catch (err) {
        send({ type: "error", message: `Could not verify this bundle doesn't already exist: ${(err as Error).message}` });
        controller.close();
        return;
      }

      /* ── Pre-flight: flatten hierarchy ── */
      const { bundles: allBundleEntries, leaves: allLeaves } = flattenHierarchy(bundle);
      const childBundleEntries = allBundleEntries.filter(e => e.depth > 0);

      const priceMap        = buildMap(bundle, b => b.totalPrice, (p) => p.price);
      const sellingModelMap = buildMap(bundle, b => b.sellingModel, (p, b) => p.sellingModel ?? b.sellingModel);
      const categoryMap     = buildMap(bundle, b => b.category, (p, b) => p.category ?? b.category);
      const attributeMap    = buildMap(bundle, b => b.attributes ?? [], (p) => p.attributes ?? []);

      const ownerMap: Record<string, string> = {};
      for (const { product, ownerBundleName } of allLeaves) {
        ownerMap[product.name.toLowerCase()] = ownerBundleName;
      }

      const hs: HierarchyState = {
        leafProductIds: {}, bundleIds: {}, depProductIds: {},
        productSellingModelIds: {}, pricebookId: "",
      };

      /* ── Collect dependency products to create ── */
      const activeDepRules = depRules.filter(r => r.active && r.type !== "EXCLUDES");
      const aiDeps: Array<{ source: string; target: string; targetPrice: number }> = [];
      const aiExcludes: Array<{ source: string; target: string }> = [];
      const collectDeps = (b: ParsedBundle) => {
        // An exclusion names a product that must NOT be sold with the source — never add it as a component.
        for (const d of b.dependencies ?? []) {
          if (String(d.type ?? "").toUpperCase() === "EXCLUDES") aiExcludes.push(d);
          else aiDeps.push(d);
        }
        for (const child of b.nestedBundles ?? []) collectDeps(child);
      };
      collectDeps(bundle);
      for (const d of aiDeps) { if (d.targetPrice) priceMap[d.target] = d.targetPrice; }

      const depProductsToCreate: DepProductEntry[] = [];
      const seenDepTargets = new Set<string>();
      const maybeAddDep = (name: string, price: number, source: string, owner: string) => {
        const key = name.toLowerCase();
        if (allLeaves.some(l => l.product.name.toLowerCase() === key)) return;
        if (seenDepTargets.has(key)) return;
        seenDepTargets.add(key);
        depProductsToCreate.push({
          name, price, isDependency: true, dependencyOf: source,
          sellingModel: sellingModelMap[name] ?? bundle.sellingModel,
          category: categoryMap[name] ?? bundle.category,
          ownerBundleName: owner,
        });
      };
      for (const rule of activeDepRules) {
        maybeAddDep(rule.target, 0, rule.source, ownerMap[rule.source.toLowerCase()] ?? bundle.bundleName);
      }
      for (const d of aiDeps) {
        maybeAddDep(d.target, d.targetPrice ?? 0, d.source, ownerMap[d.source.toLowerCase()] ?? bundle.bundleName);
      }

      send({ type: "log", batch: 1, level: "info",
        message: `Hierarchy: ${allBundleEntries.length} bundle(s) · ${allLeaves.length} leaf product(s) · ${depProductsToCreate.length} dep product(s)` });

      try {
        /* ══════════════════════════════════════════════════════
         * BATCH 1 — Create Products (leaf products, Type=null)
         * ══════════════════════════════════════════════════════ */
        const b1Start = Date.now();
        send({ type: "batch_start", batch: 1, name: "Create Products", total: allLeaves.length });

        for (const { product, ownerBundleName } of allLeaves) {
          send({ type: "log", batch: 1, level: "info", message: `› ${product.name} [owner: ${ownerBundleName}]${product.sellingModel ? ` · ${product.sellingModel}` : ""}` });
          const resolved = await resolveLeafProduct(
            sfClient, product.name,
            { Description: product.name, Family: product.category || bundle.category || "Products" },
            (level, msg) => send({ type: "log", batch: 1, level, message: msg }),
          );
          if (resolved) {
            hs.leafProductIds[product.name] = resolved.id;
            send({ type: "record_created", batch: 1, sobject: "Product2", id: resolved.id, name: product.name, action: resolved.action });
          }
        }

        send({ type: "batch_complete", batch: 1, name: "Create Products", count: Object.keys(hs.leafProductIds).length, duration: Date.now() - b1Start });

        /* ══════════════════════════════════════════════════════
         * BATCH 2 — Create Bundles (Type=Bundle for all bundles)
         * ══════════════════════════════════════════════════════ */
        const b2Start = Date.now();
        const totalBundlesToCreate = childBundleEntries.length + 1; // children + root
        send({ type: "batch_start", batch: 2, name: "Create Bundles", total: totalBundlesToCreate });

        // Child bundles first (bottom-up)
        for (const { bundle: childBundle, depth } of childBundleEntries) {
          send({ type: "log", batch: 2, level: "info", message: `› [depth ${depth}] ${childBundle.bundleName} (Type=Bundle)` });
          const resolved = await resolveBundleProduct(
            sfClient, childBundle.bundleName,
            { Description: childBundle.description || childBundle.bundleName, Family: "Bundles", ...configurableIfOptional(childBundle) },
            (level, msg) => send({ type: "log", batch: 2, level, message: msg }),
            childBundle.bundleCode, !childBundle.bundleCode,
          );
          if (resolved) {
            hs.bundleIds[childBundle.bundleName] = resolved.id;
            send({ type: "record_created", batch: 2, sobject: "Product2", id: resolved.id, name: childBundle.bundleName, action: resolved.action });
          }
        }

        // Root bundle
        send({ type: "log", batch: 2, level: "info", message: `› ROOT ${bundle.bundleName} (Type=Bundle)` });
        // A user-confirmed existing bundle is used by Id — never re-resolved by Name, which could
        // pick a different same-named record than the one the user actually confirmed.
        const resolvedRoot = confirmedRootId
          ? { id: confirmedRootId, action: "reused" as const }
          : await resolveBundleProduct(
              sfClient, bundle.bundleName,
              { Description: bundle.description || bundle.bundleName, Family: "Bundles", ...configurableIfOptional(bundle) },
              (level, msg) => send({ type: "log", batch: 2, level, message: msg }),
              bundle.bundleCode,
            );
        if (confirmedRootId) send({ type: "log", batch: 2, level: "warning", message: `⚠ Reused bundle: ${bundle.bundleName} → ${confirmedRootId}` });
        if (!resolvedRoot) {
          send({ type: "batch_error", batch: 2, name: "Create Bundles", error: "Root bundle creation failed" });
          send({ type: "error", message: "Root bundle creation failed — aborting" });
          controller.close();
          return;
        }
        hs.bundleIds[bundle.bundleName] = resolvedRoot.id;
        send({ type: "record_created", batch: 2, sobject: "Product2", id: resolvedRoot.id, name: bundle.bundleName, action: resolvedRoot.action });
        const promotedBundles = await promoteParentsOfConfigurableChildren(
          sfClient, allBundleEntries, { ...hs.leafProductIds, ...hs.bundleIds }, (level, msg) => send({ type: "log", batch: 2, level, message: msg }),
        );
        send({ type: "batch_complete", batch: 2, name: "Create Bundles", count: Object.keys(hs.bundleIds).length, duration: Date.now() - b2Start });

        /* ══════════════════════════════════════════════════════
         * BATCH 3 — Create Relationships (ProductRelatedComponent)
         * ══════════════════════════════════════════════════════ */
        const b3Start = Date.now();
        let totalRels = 0;
        for (const { bundle: b } of allBundleEntries) {
          totalRels += (b.products?.length ?? 0) + (b.nestedBundles?.length ?? 0);
        }
        send({ type: "batch_start", batch: 3, name: "Create Relationships", total: totalRels });

        // Resolve relationship type
        let relationshipTypeId: string | null = null;
        try {
          const rtRes = await sfClient.query<{ Id: string; Name: string }>(
            "SELECT Id, Name FROM ProductRelationshipType WHERE Name = 'Bundle to Bundle Component Relationship' LIMIT 1",
          );
          if (rtRes.records.length > 0) {
            relationshipTypeId = rtRes.records[0].Id;
            send({ type: "log", batch: 3, level: "info", message: `Relationship type: ${rtRes.records[0].Name}` });
          } else {
            const fallback = await sfClient.query<{ Id: string; Name: string }>("SELECT Id, Name FROM ProductRelationshipType LIMIT 1");
            if (fallback.records.length > 0) {
              relationshipTypeId = fallback.records[0].Id;
              send({ type: "log", batch: 3, level: "warning", message: `Using fallback relationship type: ${fallback.records[0].Name}` });
            }
          }
        } catch {
          send({ type: "log", batch: 3, level: "warning", message: "ProductRelationshipType not found — creating without type" });
        }

        let relCount = 0, seq = 1;
        // Each configurable bundle's component groups, so components linked later (dependency products) go in a group too.
        const groupsByParent = new Map<string, { included: string | null; optional: string | null }>();
        for (const { bundle: b } of allBundleEntries) {
          const parentId = hs.bundleIds[b.bundleName];
          if (!parentId) { send({ type: "log", batch: 3, level: "warning", message: `No Id for bundle ${b.bundleName}` }); continue; }

          // A configurable bundle (it has optional components) needs its components in groups: the required ones (and nested
          // bundles) in one group, the optional ones in a group the seller may leave empty (minimum 0).
          let includedGroup: string | null = null, optionalGroup: string | null = null;
          if (Object.keys(configurableIfOptional(b)).length || promotedBundles.has(b.bundleName)) {
            try {
              includedGroup = await ensureComponentGroup(sfClient, parentId, "Included Components", { sequence: 1 });
              optionalGroup = await ensureComponentGroup(sfClient, parentId, "Optional Components", { sequence: 2, min: 0 });
              groupsByParent.set(parentId, { included: includedGroup, optional: optionalGroup });
              send({ type: "log", batch: 3, level: "success", message: `✓ Component groups for ${b.bundleName}: Included Components (${includedGroup}) · Optional Components, minimum 0 (${optionalGroup})` });
            } catch (err) {
              send({ type: "log", batch: 3, level: "error", message: `✗ Component groups for ${b.bundleName} couldn't be created: ${(err as Error).message}` });
            }
          }

          for (const product of b.products ?? []) {
            const childId = hs.leafProductIds[product.name];
            if (!childId) { send({ type: "log", batch: 3, level: "warning", message: `No Id for product ${product.name}` }); continue; }
            const required = product.isRequired ?? true;
            if (await createRelationship(sfClient, parentId, childId, b.bundleName, product.name, seq++, 3, relationshipTypeId, send, required, product.quantity, required ? includedGroup : optionalGroup, product.pricedSeparately)) relCount++;
          }

          for (const child of b.nestedBundles ?? []) {
            const childId = hs.bundleIds[child.bundleName];
            if (!childId) { send({ type: "log", batch: 3, level: "warning", message: `No Id for child bundle ${child.bundleName}` }); continue; }
            if (await createRelationship(sfClient, parentId, childId, b.bundleName, child.bundleName, seq++, 3, relationshipTypeId, send, true, undefined, includedGroup)) relCount++;
          }
        }
        send({ type: "batch_complete", batch: 3, name: "Create Relationships", count: relCount, duration: Date.now() - b3Start });
        if (relCount < totalRels) {
          // A bundle without all its components isn't usable — stop instead of reporting success.
          send({ type: "batch_error", batch: 3, name: "Create Relationships", error: `${totalRels - relCount} of ${totalRels} components couldn't be added` });
          send({ type: "error", message: `${totalRels - relCount} of ${totalRels} bundle components couldn't be added in Salesforce (see the Execution Log). Nothing after this step was run.` });
          controller.close();
          return;
        }

        /* ══════════════════════════════════════════════════════
         * BATCH 4 — Create Dependencies (dep products + relationships)
         * ══════════════════════════════════════════════════════ */
        const b4Start = Date.now();
        send({ type: "batch_start", batch: 4, name: "Create Dependencies", total: depProductsToCreate.length });

        if (depProductsToCreate.length === 0) {
          send({ type: "log", batch: 4, level: "info", message: "No dependency products to create" });
        } else {
          send({ type: "log", batch: 4, level: "info", message: `Processing ${depProductsToCreate.length} dependency product(s)` });
          for (const dep of depProductsToCreate) {
            send({ type: "log", batch: 4, level: "info", message: `[DEP] "${dep.name}" (dep of "${dep.dependencyOf}")` });
            const resolved = await resolveLeafProduct(
              sfClient, dep.name,
              { Description: `Dependency of ${dep.dependencyOf}`, Family: dep.category || bundle.category || "Products" },
              (level, msg) => send({ type: "log", batch: 4, level, message: msg }),
            );
            if (resolved) {
              hs.depProductIds[dep.name] = resolved.id;
              send({ type: "log", batch: 4, level: "success", message: `[DEP CREATED] "${dep.name}" → ${resolved.id}` });

              // Link dependency to its owner bundle
              const ownerBundleId = hs.bundleIds[dep.ownerBundleName] ?? hs.bundleIds[bundle.bundleName];
              if (ownerBundleId) {
                // A required component (the rule's product is always added); in a configurable bundle it needs the bundle's group.
                const linked = await createRelationship(sfClient, ownerBundleId, resolved.id, dep.ownerBundleName, dep.name, seq++, 4, relationshipTypeId, send, true, undefined, groupsByParent.get(ownerBundleId)?.included ?? null);
                if (!linked) {
                  send({ type: "batch_error", batch: 4, name: "Create Dependencies", error: `${dep.name} couldn't be added to ${dep.ownerBundleName}` });
                  send({ type: "error", message: `${dep.name} couldn't be added to ${dep.ownerBundleName} in Salesforce (see the Execution Log). Nothing after this step was run.` });
                  controller.close();
                  return;
                }
              }
            }
          }
        }
        // Rules between two products that are BOTH already components of this bundle. Salesforce has no record for
        // "component A requires component B" outside a Product Configurator rule, so the app enforces the one part it can
        // store — the required product becomes a required component — and says plainly what isn't stored.
        for (const rule of depRules.filter(r => r.active)) {
          const target = allLeaves.find(l => l.product.name.toLowerCase() === rule.target.toLowerCase());
          if (!target || !allLeaves.some(l => l.product.name.toLowerCase() === rule.source.toLowerCase())) continue;
          const label = `${rule.source} ${rule.type.replace("_", " ").toLowerCase()} ${rule.target}`;
          if (rule.type === "REQUIRES" || rule.type === "AUTO_ADD") {
            const parentId = hs.bundleIds[target.ownerBundleName] ?? hs.bundleIds[bundle.bundleName];
            const childId = hs.leafProductIds[target.product.name];
            if (target.product.isRequired === false && parentId && childId) {
              const ok = await setComponentRequired(sfClient, parentId, childId);
              send({ type: "log", batch: 4, level: ok ? "success" : "warning", message: ok
                ? `✓ "${label}": ${rule.target} is now a required component of ${target.ownerBundleName}, so it's always added with ${rule.source}.`
                : `⚠ "${label}": couldn't make ${rule.target} a required component of ${target.ownerBundleName}.` });
            } else {
              send({ type: "log", batch: 4, level: "info", message: `"${label}": ${rule.target} is already a required component of ${target.ownerBundleName}, so the rule is always met. Salesforce stores no separate rule for it.` });
            }
          } else {
            send({ type: "log", batch: 4, level: "warning", message: `⚠ "${label}" isn't stored in Salesforce: a rule between two components of the same bundle needs a Product Configurator rule, which this app doesn't create.` });
          }
        }
        // An exclusion of a product outside the bundle creates nothing (the excluded product is never added), so say so
        // instead of dropping the rule silently.
        const exclusions = new Map<string, { source: string; target: string }>();
        for (const r of [...depRules.filter(r => r.active && r.type === "EXCLUDES"), ...aiExcludes]) {
          exclusions.set(`${r.source.toLowerCase()}|${r.target.toLowerCase()}`, r);
        }
        for (const rule of exclusions.values()) {
          if (allLeaves.some(l => l.product.name.toLowerCase() === rule.target.toLowerCase())) continue; // reported above
          send({ type: "log", batch: 4, level: "warning", message: `⚠ "${rule.source} excludes ${rule.target}" isn't stored in Salesforce: an exclusion needs a Product Configurator rule, which this app doesn't create. ${rule.target} was not added to the bundle, but nothing stops a seller adding it next to ${rule.source} on a quote.` });
        }
        send({ type: "batch_complete", batch: 4, name: "Create Dependencies", count: Object.keys(hs.depProductIds).length, duration: Date.now() - b4Start });

        /* ══════════════════════════════════════════════════════
         * BATCH 5 — Create Attributes (ProductAttribute)
         * Only valid attributes — skip price/category/catalog/SKU
         * ══════════════════════════════════════════════════════ */
        const b5Start = Date.now();
        const allProductIds: Record<string, string> = {
          ...hs.leafProductIds, ...hs.bundleIds, ...hs.depProductIds,
        };

        let attrTotal = 0;
        for (const [name] of Object.entries(allProductIds)) {
          const attrs = attributeMap[name] ?? [];
          attrTotal += attrs.filter(a => !SKIP_ATTR_NAMES.test(a.name)).length;
        }
        send({ type: "batch_start", batch: 5, name: "Create Attributes", total: attrTotal });

        let attrCount = 0;
        if (attrTotal === 0) {
          send({ type: "log", batch: 5, level: "info", message: "No attributes detected for this bundle" });
        } else {
          for (const [name, id] of Object.entries(allProductIds)) {
            const attrs = (attributeMap[name] ?? []).filter(a => !SKIP_ATTR_NAMES.test(a.name));
            if (attrs.length === 0) continue;
            send({ type: "log", batch: 5, level: "info", message: `› "${name}" — ${attrs.length} attribute(s)` });
            for (const attr of attrs) {
              if (await createAttribute(sfClient, id, attr, 5, send)) attrCount++;
            }
          }
        }
        send({ type: "batch_complete", batch: 5, name: "Create Attributes", count: attrCount, duration: Date.now() - b5Start });

        /* ══════════════════════════════════════════════════════
         * BATCH 6 — Commercialization (Catalog → Category → ProductCategoryProduct)
         * ══════════════════════════════════════════════════════ */
        const b6Start = Date.now();
        const allProductEntries = Object.entries(allProductIds);
        send({ type: "batch_start", batch: 6, name: "Commercialization", total: allProductEntries.length });

        try {
          const desiredCatalogName = bundle.catalog || "Enterprise Catalog";
          let resolvedCatalog: { id: string; name: string; action: "reused" | "reused_fallback" | "created" } | null = null;

          // Tier 1: exact match
          try {
            const res = await sfClient.query<{ Id: string; Name: string }>(
              `SELECT Id, Name FROM ProductCatalog WHERE Name = '${soqlEscape(desiredCatalogName)}' LIMIT 1`,
            );
            if (res.records.length > 0) resolvedCatalog = { id: res.records[0].Id, name: res.records[0].Name, action: "reused" };
          } catch { /* */ }

          // Tier 2: the catalog this bundle's existing products already live in (e.g. a reused nested bundle and its
          // components), so a parsed catalog name that isn't in this org doesn't scatter them into an unrelated catalog.
          if (!resolvedCatalog) {
            try {
              const ids = Object.values(allProductIds).map(i => `'${soqlEscape(i)}'`);
              if (ids.length) {
                const res = await sfClient.query<{ ProductCategory: { CatalogId: string; Catalog: { Name: string } | null } | null }>(
                  `SELECT ProductCategory.CatalogId, ProductCategory.Catalog.Name FROM ProductCategoryProduct WHERE ProductId IN (${ids.join(",")})`,
                );
                const counts = new Map<string, { name: string; n: number }>();
                for (const r of res.records) {
                  const cid = r.ProductCategory?.CatalogId; if (!cid) continue;
                  const c = counts.get(cid) ?? { name: r.ProductCategory?.Catalog?.Name ?? cid, n: 0 }; c.n++; counts.set(cid, c);
                }
                const best = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
                if (best) {
                  resolvedCatalog = { id: best[0], name: best[1].name, action: "reused_fallback" };
                  send({ type: "log", batch: 6, level: "warning", message: `Catalog "${desiredCatalogName}" not found — using "${best[1].name}", where this bundle's existing products already are` });
                }
              }
            } catch { /* fall through to any existing catalog */ }
          }

          // Tier 3: any existing
          if (!resolvedCatalog) {
            try {
              const res = await sfClient.query<{ Id: string; Name: string }>("SELECT Id, Name FROM ProductCatalog ORDER BY CreatedDate DESC LIMIT 1");
              if (res.records.length > 0) {
                resolvedCatalog = { id: res.records[0].Id, name: res.records[0].Name, action: "reused_fallback" };
                send({ type: "log", batch: 6, level: "warning", message: `Catalog "${desiredCatalogName}" not found — using: "${resolvedCatalog.name}"` });
              }
            } catch { /* */ }
          }

          // Tier 4: create
          if (!resolvedCatalog) {
            try {
              const createRes = await sfClient.createRecord("ProductCatalog", { Name: desiredCatalogName });
              if (createRes.success) {
                resolvedCatalog = { id: createRes.id, name: desiredCatalogName, action: "created" };
                send({ type: "log", batch: 6, level: "success", message: `✓ Created catalog: "${desiredCatalogName}" → ${createRes.id}` });
              }
            } catch { /* */ }
          }

          let catMappingCount = 0;

          if (!resolvedCatalog) {
            send({ type: "log", batch: 6, level: "error", message: "No ProductCatalog available — skipping commercialization" });
          } else {
            send({ type: "log", batch: 6, level: "info", message: `Catalog: "${resolvedCatalog.name}" (${resolvedCatalog.id})` });

            type CatEntry = { id: string; name: string; action: "reused" | "created" };
            const catCache: Record<string, CatEntry> = {};

            const resolveCategory = async (catName: string): Promise<CatEntry | null> => {
              if (catCache[catName]) return catCache[catName];
              try {
                const res = await sfClient.query<{ Id: string; Name: string }>(
                  `SELECT Id, Name FROM ProductCategory WHERE Name = '${soqlEscape(catName)}' AND CatalogId = '${soqlEscape(resolvedCatalog!.id)}' LIMIT 1`,
                );
                if (res.records.length > 0) {
                  const entry: CatEntry = { id: res.records[0].Id, name: res.records[0].Name, action: "reused" };
                  catCache[catName] = entry;
                  return entry;
                }
              } catch { /* */ }
              try {
                const createRes = await sfClient.createRecord("ProductCategory", { Name: catName, CatalogId: resolvedCatalog!.id });
                if (createRes.success) {
                  const entry: CatEntry = { id: createRes.id, name: catName, action: "created" };
                  catCache[catName] = entry;
                  send({ type: "log", batch: 6, level: "success", message: `✓ Created category: "${catName}" → ${createRes.id}` });
                  return entry;
                }
              } catch { /* */ }
              return null;
            };

            for (const [name, id] of allProductEntries) {
              const category = categoryMap[name] ?? bundle.category ?? "Products";
              send({ type: "log", batch: 6, level: "info", message: `› "${name}" → catalog: "${resolvedCatalog.name}" · category: "${category}"` });

              const catEntry = await resolveCategory(category);
              if (!catEntry) {
                send({ type: "log", batch: 6, level: "error", message: `Cannot resolve category "${category}" for "${name}"` });
                continue;
              }

              const existing = await sfClient.query<{ Id: string }>(
                `SELECT Id FROM ProductCategoryProduct WHERE ProductCategoryId = '${soqlEscape(catEntry.id)}' AND ProductId = '${soqlEscape(id)}' LIMIT 1`,
              ).catch(() => ({ records: [] as { Id: string }[] }));

              if (existing.records.length > 0) {
                catMappingCount++;
                send({ type: "commercialization_update", product: name, catalog: resolvedCatalog.name, catalogAction: resolvedCatalog.action, category: catEntry.name, categoryAction: "reused" });
                continue;
              }

              const mapResult = await sfClient.createRecord("ProductCategoryProduct", { ProductCategoryId: catEntry.id, ProductId: id });
              if (mapResult.success) {
                catMappingCount++;
                send({ type: "record_created", batch: 6, sobject: "ProductCategoryProduct", id: mapResult.id, name: `${name} → ${category}` });
                send({ type: "commercialization_update", product: name, catalog: resolvedCatalog.name, catalogAction: resolvedCatalog.action, category: catEntry.name, categoryAction: catEntry.action });
              } else {
                send({ type: "log", batch: 6, level: "error", message: `Mapping failed for "${name}": ${JSON.stringify(mapResult.errors)}` });
              }
            }
          }
          send({ type: "batch_complete", batch: 6, name: "Commercialization", count: catMappingCount, duration: Date.now() - b6Start });
        } catch (err) {
          send({ type: "log", batch: 6, level: "error", message: `Commercialization batch error: ${(err as Error).message}` });
          send({ type: "batch_complete", batch: 6, name: "Commercialization", count: 0, duration: Date.now() - b6Start });
        }

        /* ══════════════════════════════════════════════════════
         * BATCH 7 — Selling Models (ProductSellingModelOption)
         * Every component — root bundle, nested bundles, products, dependency products — gets the selling model requested for
         * it (inherited from its nearest bundle), resolved with the shared, status-aware matcher. Existing products' current
         * links are read first; an existing ProductSellingModelOption is reused, never duplicated. Unknown or Inactive models
         * are reported per component instead of silently substituting another model.
         * ══════════════════════════════════════════════════════ */
        const b7Start = Date.now();
        send({ type: "batch_start", batch: 7, name: "Selling Models", total: allProductEntries.length });

        const commercialPlan = planBundleCommercials(bundle, depProductsToCreate.map(d => ({ name: d.name, ownerBundleName: d.ownerBundleName })));
        const commercialItems: CommercialItem[] = allProductEntries.map(([name, id]) => {
          const planned = commercialPlan.get(name.toLowerCase());
          return { name, productId: id, kind: planned?.kind ?? "product", unitPrice: priceMap[name] ?? 0, sellingModel: planned?.sellingModel, priceBook: planned?.priceBook };
        });
        const phase1 = await resolveAndLinkSellingModels(sfClient, commercialItems);
        if (phase1.models.length) send({ type: "log", batch: 7, level: "info", message: `Org selling models (${phase1.models.length}): ${phase1.models.map(m => `${m.Name}${m.Status && m.Status !== "Active" ? ` [${m.Status}]` : ""}`).join(" · ")}` });
        for (const l of phase1.linked) {
          hs.productSellingModelIds[l.name] = l.model.id;
          const origin = l.keptExisting ? `existing product keeps its selling model "${l.model.name}" ("${l.keptExisting.requested}" not added)` : l.model.defaulted ? `no selling model requested → default "${l.model.name}"` : `requested "${l.sellingModel}" → "${l.model.name}"`;
          send({ type: "log", batch: 7, level: "info", message: `› [${l.kind}] "${l.name}" — ${origin}${l.existingModels.length ? ` · already linked to: ${l.existingModels.join(", ")}` : ""}${l.activated ? " · activated Draft model" : ""}` });
          if (!l.alreadyLinked) send({ type: "record_created", batch: 7, sobject: "ProductSellingModelOption", id: l.optionId, name: l.name });
          send({ type: "commercialization_update", product: l.name, sellingModel: l.model.name, sellingModelAction: l.alreadyLinked ? "reused" : "created" });
        }
        for (const f of phase1.failures) send({ type: "log", batch: 7, level: "error", message: `✗ [${f.kind}] "${f.name}" — selling model not mapped: ${f.error}` });
        send({ type: "batch_complete", batch: 7, name: "Selling Models", count: phase1.linked.length, duration: Date.now() - b7Start });

        /* ══════════════════════════════════════════════════════
         * BATCH 8 — Pricebook Entries
         * One entry per Product2 + Pricebook2 + ProductSellingModel (shared persistProductPrice, Ids not names). An existing
         * matching entry is REUSED with its price untouched; a different selling model or Price Book gets its own entry.
         * Every entry is read back and its selling model verified before the component counts as done.
         * ══════════════════════════════════════════════════════ */
        const b8Start = Date.now();
        send({ type: "batch_start", batch: 8, name: "Pricebook Entries", total: phase1.linked.length });
        const phase2 = await priceAndVerify(sfClient, phase1.linked);
        for (const p of phase2.priced) {
          if (!hs.pricebookId && p.entry.standardEntry) hs.pricebookId = p.entry.pricebookId;
          const book = p.entry.pricebook;
          if (p.entry.reused) {
            const kept = p.entry.retainedPrice ? ` · existing price ${p.entry.retainedPrice.existing} retained (requested ${p.entry.retainedPrice.requested} not applied)` : "";
            send({ type: "log", batch: 8, level: p.entry.retainedPrice || p.entry.inactive ? "warning" : "info", message: `↺ PBE reused: [${p.kind}] "${p.name}" · ${book} · ${p.model.name} @ ${p.entry.unitPrice}${kept}${p.entry.inactive ? " · entry is inactive in Salesforce" : ""}` });
          } else {
            send({ type: "record_created", batch: 8, sobject: "PricebookEntry", id: p.entry.id, name: p.name });
            send({ type: "log", batch: 8, level: "success", message: `✓ PBE: [${p.kind}] "${p.name}" · ${book} · ${p.model.name} @ ${p.entry.unitPrice}` });
          }
          if (p.entry.standardEntryId) send({ type: "record_created", batch: 8, sobject: "PricebookEntry", id: p.entry.standardEntryId, name: `${p.name} (Standard Price Book)` });
          for (const w of p.warnings.filter(w => !/already exists at|is inactive in Salesforce/.test(w))) send({ type: "log", batch: 8, level: "warning", message: `⚠ "${p.name}": ${w}` });
        }
        for (const f of phase2.failures) send({ type: "log", batch: 8, level: "error", message: `✗ [${f.kind}] "${f.name}" — price entry ${f.stage === "verify" ? "not verified" : "not saved"}: ${f.error}` });
        const commercialFailures = [...phase1.failures, ...phase2.failures];
        send({ type: "batch_complete", batch: 8, name: "Pricebook Entries", count: phase2.priced.length, duration: Date.now() - b8Start });

        /* ══════════════════════════════════════════════════════
         * BATCH 9 — Validation + Deployment
         * Verify root bundle exists and is queryable
         * ══════════════════════════════════════════════════════ */
        const b9Start = Date.now();
        send({ type: "batch_start", batch: 9, name: "Validation + Deploy", total: 1 });

        const rootBundleId = hs.bundleIds[bundle.bundleName];
        let validationCount = 0;

        if (!rootBundleId) {
          send({ type: "log", batch: 9, level: "error", message: "Root bundle ID not found in state — validation failed" });
          send({ type: "batch_error", batch: 9, name: "Validation + Deploy", error: "Root bundle ID missing" });
        } else {
          try {
            const verify = await sfClient.query<{ Id: string; Name: string; Type: string }>(
              `SELECT Id, Name, Type FROM Product2 WHERE Id = '${soqlEscape(rootBundleId)}' LIMIT 1`,
            );
            if (verify.records.length > 0) {
              const rec = verify.records[0];
              send({ type: "log", batch: 9, level: "success", message: `✓ Root bundle verified: ${rec.Name} (Type=${rec.Type ?? "null"}) → ${rec.Id}` });
              validationCount++;
            }

            // Verify relationship count
            const relCount = await sfClient.query<{ Id: string }>(
              `SELECT Id FROM ProductRelatedComponent WHERE ParentProductId = '${soqlEscape(rootBundleId)}' LIMIT 100`,
            ).catch(() => ({ records: [] as { Id: string }[] }));
            send({ type: "log", batch: 9, level: "info", message: `Root bundle has ${relCount.records.length} direct component relationship(s)` });

            const totalLeafs = Object.keys(hs.leafProductIds).length;
            const totalDeps  = Object.keys(hs.depProductIds).length;
            const totalBundles = Object.keys(hs.bundleIds).length;

            send({ type: "log", batch: 9, level: "success", message: `Deployment summary: ${totalBundles} bundle(s) · ${totalLeafs} product(s) · ${totalDeps} dep(s)` });
            validationCount++;

            if (commercialFailures.length) {
              send({ type: "log", batch: 9, level: "error", message: `Selling model / price entry not verified for ${commercialFailures.length} component(s): ${commercialFailures.map(f => `"${f.name}"`).join(", ")} — see batches 7–8.` });
              send({ type: "batch_error", batch: 9, name: "Validation + Deploy", error: `${commercialFailures.length} component(s) are missing a verified Product Selling Model or PricebookEntry` });
            } else {
              send({ type: "log", batch: 9, level: "success", message: `✓ Every component has a verified Product Selling Model link and PricebookEntry (${phase2.priced.length} checked in Salesforce)` });
              send({ type: "batch_complete", batch: 9, name: "Validation + Deploy", count: validationCount, duration: Date.now() - b9Start });
            }
          } catch (err) {
            send({ type: "log", batch: 9, level: "error", message: `Validation error: ${(err as Error).message}` });
            send({ type: "batch_complete", batch: 9, name: "Validation + Deploy", count: 0, duration: Date.now() - b9Start });
          }
        }

        /* ── Pricing data: Salesforce prices and validates bundles from its Price Book Entry decision tables, not from
         * PricebookEntry. New entries are invisible until those tables are refreshed — saving a quote with this bundle then fails
         * "couldn't retrieve the product and price information… refresh the Decision Tables". Same refresh as product save. ── */
        try {
          const allIds = [...Object.values(hs.bundleIds), ...Object.values(hs.leafProductIds), ...Object.values(hs.depProductIds)];
          const api = rampApiFor(sfClient, sfClient.apiVersion);
          const stale = await stalePricingDataFor(api, allIds);
          if (stale.tables.length) {
            send({ type: "log", batch: 9, level: "info", message: `Refreshing Salesforce pricing data (${stale.tables.map(t => t.label ?? t.apiName).join(", ")}) so quotes can find the new prices…` });
            const r = await refreshPricingTables(api, stale.tables, { sleep: ms => new Promise<void>(res => setTimeout(res, ms)), waitMs: 60_000 });
            send({ type: "log", batch: 9, level: r.failed.length || r.pending.length ? "warning" : "success", message: r.failed.length
              ? `Salesforce didn't refresh its pricing data, so quotes can't price this bundle yet: ${describeRefresh(r)}. Refresh the Price Book Entry decision tables (Setup → Decision Tables).`
              : r.pending.length ? `Pricing data is still refreshing in Salesforce (${r.pending.join(", ")}) — quotes can price this bundle once it finishes.` : `✓ Pricing data refreshed: ${describeRefresh(r)}` });
          }
        } catch (err) {
          send({ type: "log", batch: 9, level: "warning", message: `The pricing-data refresh couldn't be checked: ${(err as Error).message}. If a quote says "couldn't retrieve the product and price information", refresh the Price Book Entry decision tables.` });
        }

        /* ══════════════════════════════════════════════════════
         * Done
         * ══════════════════════════════════════════════════════ */
        send({
          type: "complete",
          bundleId: rootBundleId,
          /** true when the root was an existing bundle the user explicitly chose to Continue with. */
          reusedExistingRoot: !!confirmedRootId,
          bundleIds: hs.bundleIds,
          leafProductIds: hs.leafProductIds,
          totalBundles: Object.keys(hs.bundleIds).length,
          totalProducts: Object.keys(hs.leafProductIds).length + Object.keys(hs.depProductIds).length,
          /** Components whose selling model or PricebookEntry could not be created/verified (empty = all verified). */
          commercialIssues: commercialFailures.map(f => ({ name: f.name, kind: f.kind, stage: f.stage, error: f.error })),
        });
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
      } finally {
        // Early exits above already closed the stream; closing twice throws and turns the error the user should see into a network error.
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    },
  });
}
