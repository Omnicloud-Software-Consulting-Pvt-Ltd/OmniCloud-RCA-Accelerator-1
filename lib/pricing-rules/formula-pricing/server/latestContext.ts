import type { NextRequest } from "next/server";
import { requireSFClient } from "@/lib/salesforce/serverSession";
import { latestApiVersion } from "@/lib/billing/server/billingDocuments";
import type { AbpcContext } from "@/lib/pricing-rules/attribute-combination/server/context";

/**
 * The same context on a client at the connected org's LATEST API version. Pricing-procedure metadata must be retrieved and
 * deployed at one version (newer fields such as usageSubtype don't exist in older ones), so formula routes that read or
 * write metadata use this.
 */
export async function atLatestVersion(req: NextRequest, ctx: AbpcContext): Promise<AbpcContext> {
  const v = await latestApiVersion(ctx.client);
  if (v === ctx.client.apiVersion) return ctx;
  const auth = requireSFClient(req, v);
  return "unauthorized" in auth ? ctx : { ...ctx, client: auth.client };
}
