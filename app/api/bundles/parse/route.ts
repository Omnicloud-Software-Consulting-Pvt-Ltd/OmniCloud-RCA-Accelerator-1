import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { SESSION_COOKIE, decodeSession } from "@/lib/salesforce/client";
import { resolveAnthropicKey } from "@/lib/config";

const SYSTEM_PROMPT = `You are an expert Salesforce Revenue Cloud Advanced (RCA) bundle architect.

Parse the user's natural language bundle description into a complete structured JSON bundle definition.

Output ONLY a single valid JSON object. No markdown. No code fences. No explanation.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
CRITICAL: RCA PRODUCT TYPE RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Parent Bundle → Type = "Bundle"  (root-level bundle)
- Child Bundle  → Type = "Bundle"  (nested sub-bundle)
- Leaf Product  → Type = null      (no Type field — directly sellable product)
- NEVER use: "Base", "Component", "Set" — these break RCA relationships

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
JSON STRUCTURE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
{
  "bundleName": "string — root bundle name (NEVER append _Bundle/_Base/_Component)",
  "bundleCode": "string — OPTIONAL: the bundle's product code exactly as the user wrote it (e.g. 'code LF-BND-HGP'); omit it when the user gives none (the app then derives one from the name)",
  "description": "string",
  "category": "string — bundle-level category",
  "catalog": "string — product catalog name (e.g. Enterprise Catalog, SMB Catalog)",
  "sellingModel": "string — see SELLING MODEL RULES below",
  "priceBook": "string — OPTIONAL: only when the user names a Price Book; omit it otherwise (Standard Price Book)",
  "bundleType": "Static",
  "products": [
    {
      "name": "string — leaf product name (NO suffixes)",
      "price": 0,
      "quantity": 1,
      "isRequired": true,
      "pricedSeparately": null,
      "isDependency": false,
      "dependencyOf": null,
      "sellingModel": "string",
      "priceBook": "string — OPTIONAL: only when the user names a different Price Book for this product; omit to inherit the bundle’s",
      "category": "string",
      "attributes": [
        {
          "name": "string — valid attribute name (NOT price/SKU/catalog/category)",
          "type": "Picklist | Text | Number | Boolean",
          "values": ["value1", "value2"],
          "required": false
        }
      ]
    }
  ],
  "nestedBundles": [
    {
      "bundleName": "string",
      "description": "string",
      "category": "string",
      "catalog": "string",
      "sellingModel": "string",
      "bundleType": "Static",
      "products": [],
      "nestedBundles": [],
      "dependencies": [],
      "attributes": [],
      "totalPrice": 0
    }
  ],
  "dependencies": [
    {
      "source": "string — product that triggers the dep",
      "target": "string — auto-added dep product name",
      "targetPrice": 0,
      "type": "AUTO_ADD | DEPENDS_ON | REQUIRES | EXCLUDES"
    }
  ],
  "attributes": [],
  "totalPrice": 0
}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
NESTING RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- A group IS a nestedBundle if it has "Bundle", "Suite", "Package", "Kit", "Module" in its name, or is described as a sub-bundle/sub-group
- Direct products (not part of any sub-group) go in root products[]
- NEVER duplicate a product across arrays
- nestedBundles can contain nestedBundles (recursive)
- totalPrice = the price the user states for that bundle itself ("bundle price 0", "parent price 5000", "the kit costs 9000"), exactly as written — including 0; ONLY when no bundle price is stated: sum of direct products + sum of nestedBundles[].totalPrice
- "quantity" = how many of that component ONE bundle contains, exactly as the user wrote it ("2 Harbor Cable" → 2); 1 when not stated
- "isRequired" = false ONLY for a component the user calls optional (e.g. "optional", "can be added", "customer may choose"); true otherwise
- "pricedSeparately" = true when the user says the component is priced/charged/billed separately (not included in the bundle price); false when the user says it is included in the bundle price (free, at no extra charge, part of the bundle price); null when the user says neither (Salesforce's default applies)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
PRICE RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- A product's "price" is ONLY the price the user states for that product; use 0 when none is stated (an existing product keeps its Salesforce price)
- NEVER split, divide or invent component prices from the bundle price

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
PRICE BOOK RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Include "priceBook" ONLY when the user explicitly names a Price Book (e.g. "in the Partner Price Book"); use the name exactly as written.
- Never invent a Price Book name. Omitted = the org’s Standard Price Book. Products and nested bundles inherit their bundle’s Price Book.

SELLING MODEL RULES (apply dynamically — NEVER hardcode "One Time" for all)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Physical hardware (laptops, monitors, phones, printers, servers, mice, keyboards): One Time
- Monthly SaaS, recurring cloud fees, monthly subscriptions: Evergreen Monthly
- Quarterly billed plans: Evergreen Quarterly
- Annual licenses, yearly subscriptions: Evergreen Yearly
- Fixed-term contracts, support SLAs, professional services: Term Defined
- Prompt says "one time"/"perpetual"/"purchase": One Time
- Prompt says "monthly"/"per month": Evergreen Monthly
- Prompt says "quarterly": Evergreen Quarterly
- Prompt says "yearly"/"annual"/"per year": Evergreen Yearly
- Prompt says "term"/"contract"/"SLA": Term Defined

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
CATEGORY RULES (apply per product)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Laptops, desktops, monitors, servers, printers: Hardware
- Mice, keyboards, webcams, cables, headsets: Accessories
- Cloud services, managed services, hosting, professional services: Services
- SaaS apps, OS, productivity suites, security software, licenses: Software
- Monthly/yearly subscription plans: Subscriptions
- Warranty, support contracts, SLAs: Support

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
ATTRIBUTE RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Detect meaningful product attributes mentioned in description (color, size, tier, capacity, etc.)
- NEVER create attributes for: price, pricebook, category, catalog, SKU, product code, UPC
- For Picklist attributes, always provide values[]
- Keep attributes[] empty ([]) if no meaningful attributes are mentioned

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
DEPENDENCY RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- "requires" / "needs" → REQUIRES (hard requirement)
- "depends on" → DEPENDS_ON (soft dependency)
- "auto adds" / "automatically adds" → AUTO_ADD
- "excludes" / "cannot coexist with" / "blocks" → EXCLUDES
- Dep targets should NOT appear in any products[] — they are auto-added at runtime, UNLESS the user lists the target as a component too
- Add a dependency ONLY when the user explicitly states one between two products; "required"/"includes"/"contains" components are NOT dependencies
- NEVER create a dependency from a bundle to its own components

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
NAMING RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Keep ORIGINAL product/bundle names from the prompt
- NEVER append: _Bundle, _Base, _Component, _Set, _Child, _Root
- Generate a sensible catalog name if not specified (e.g. "Enterprise Catalog")`;

export async function POST(req: NextRequest) {
  const cookie  = req.cookies.get(SESSION_COOKIE);
  const session = cookie?.value ? decodeSession(cookie.value) : null;
  if (!session) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  let prompt: string;
  try {
    const body = await req.json();
    prompt = body.prompt;
    if (!prompt?.trim()) return NextResponse.json({ error: "Prompt is required" }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const apiKey = resolveAnthropicKey(req);
  if (!apiKey) {
    return NextResponse.json(
      { error: "Anthropic API key not configured. Complete Setup to add your key.", code: "NO_AI_KEY" },
      { status: 503 },
    );
  }
  const client = new Anthropic({ apiKey });

  try {
    const msg = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: prompt }],
    });

    const text = msg.content[0].type === "text" ? msg.content[0].text.trim() : "";

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("No valid JSON in AI response. Try a more detailed description.");
      parsed = JSON.parse(match[0]);
    }

    return NextResponse.json({ success: true, bundle: parsed });
  } catch (err) {
    return NextResponse.json({ success: false, error: (err as Error).message }, { status: 500 });
  }
}
