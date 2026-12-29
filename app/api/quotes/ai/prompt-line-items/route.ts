import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { searchCatalogProducts } from "@/lib/quotes/catalog/search";
import { resolveProductAttributesBatch } from "@/lib/quotes/catalog/attributes";
import { attributeHintsFromText, findProductsInPrompt } from "@/lib/quotes/ai/promptLineItems";
import type { CatalogProduct } from "@/lib/quotes/types";

/**
 * POST /api/quotes/ai/prompt-line-items { prompt, pricebookId } — read-only. Finds the price book's products named in
 * the prompt, with quantity, discount and any attribute values the prompt names (only the product's real values).
 * The client then adds each one through the normal configure step, where the seller confirms the attributes.
 */
export async function POST(req: NextRequest) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  let prompt: string, pricebookId: string;
  try {
    ({ prompt, pricebookId } = await req.json());
    if (typeof prompt !== "string" || !prompt.trim() || typeof pricebookId !== "string" || !pricebookId) {
      return NextResponse.json({ error: "Describe the products to add, and pick a price book first." }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const catalog: CatalogProduct[] = await searchCatalogProducts(auth.client, pricebookId, "", 2000);
    const items = findProductsInPrompt(prompt.slice(0, 4000), catalog);
    if (items.length === 0) {
      return NextResponse.json({ items: [], message: "No product from this price book was found in the description. Use the product names as they appear in the catalog (for example \"2 Laptop with 16 GB RAM\")." });
    }
    const attrs = await resolveProductAttributesBatch(auth.client, items.map(i => i.product.id));
    return NextResponse.json({
      items: items.map(i => {
        const productAttrs = attrs.get(i.product.id) ?? [];
        const hints = attributeHintsFromText(i.text, productAttrs);
        return { product: i.product, quantity: i.quantity, discountPercent: i.discountPercent, attributeValues: hints.values, notes: hints.notes, attributeCount: productAttrs.length };
      }),
      message: null,
    });
  } catch (err) {
    return sfErrorResponse(err, "Couldn't read the products from the description");
  }
}
