import type { SalesforceClient } from "@/lib/salesforce/client";
import { getObjectCountStats } from "@/lib/billing/server/stats";
import { DRO_MODULES } from "@/lib/dro/modules";
import type { DroOverview } from "@/lib/dro/types";
import { actionAvailability } from "./runtime";

/** Home page data: which DRO objects the org has, live record counts + status breakdowns, and whether the orchestration actions exist. */
export async function droOverview(client: SalesforceClient, opts: { fresh?: boolean } = {}): Promise<DroOverview> {
  const [modules, actions] = await Promise.all([getObjectCountStats(client, DRO_MODULES, "dro", opts), actionAvailability(client)]);
  return { success: true, apiVersion: client.apiVersion, actionApiVersion: actions.version, modules, actions: actions.actions, instanceUrl: client.instanceUrl };
}
