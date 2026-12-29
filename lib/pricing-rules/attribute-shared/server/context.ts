import path from "node:path";
import type { NextRequest } from "next/server";
import { abpcRoute, type AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";
import { AbpcStore } from "@/lib/pricing-rules/attribute-combination/server/store";

/**
 * Shared Attribute Pricing: the same prompt → rules → Salesforce attribute adjustment engine as the Attribute-Based Pricing
 * Procedure Combination, with ONE reusable Salesforce pricing procedure for every product instead of one per product.
 * Its procedures live in their own store (.data/attribute-shared), so the two cards never see or change each other's.
 */
let store: AbpcStore | null = null;
export const sharedStore = () => (store ??= new AbpcStore(process.env.ATTRIBUTE_SHARED_DATA_DIR || path.join(process.cwd(), ".data", "attribute-shared")));

/** Same auth, org identity and error handling as the Combination routes, with this card's store. */
export function sharedRoute(req: NextRequest, run: (ctx: AbpcContext, body: Record<string, unknown>) => Promise<unknown>, fallback: string) {
  return abpcRoute(req, (ctx, body) => run({ ...ctx, store: sharedStore() }, body), fallback);
}
