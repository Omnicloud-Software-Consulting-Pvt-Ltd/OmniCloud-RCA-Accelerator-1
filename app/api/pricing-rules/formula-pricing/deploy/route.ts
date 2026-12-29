import type { NextRequest } from "next/server";
import { AbpcInputError, abpcRoute } from "@/lib/pricing-rules/attribute-combination/server/context";
import { formulaWorkspace } from "@/lib/pricing-rules/formula-pricing/server/formulaProcedure";
import { deployCombined } from "@/lib/pricing-rules/formula-pricing/server/combinedProcedure";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";
import { ensureQuoteRouting, type RoutingSetupResult } from "@/lib/pricing-rules/formula-pricing/server/quoteRouting";

export const maxDuration = 300;

/**
 * POST { confirm: true, label? }: applies the saved formulas to THE org's combined formula procedure — a new version of
 * the existing one (validated, deployed inactive, verified, then activated), or version 1 when the org has none (`label`
 * names it only then). Never creates a second combined procedure. Once the version is active, quote routing (field,
 * plan, Exclude Default setting) is set up too, so quotes with these products are priced by it without extra steps.
 */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => {
    if (body.confirm !== true) throw new AbpcInputError("Review the changes and confirm before updating Salesforce.");
    const ctx = await atLatestVersion(req, c);
    const label = typeof body.label === "string" ? body.label : undefined;
    const r = await deployCombined(ctx, label);
    const { plan, ...rest } = r;
    let routing: RoutingSetupResult | null = null;
    if (r.active) {
      try { routing = await ensureQuoteRouting(ctx); }
      catch (err) { routing = { ready: false, steps: [], problems: [err instanceof Error ? err.message : String(err)] }; }
    }
    return { ...rest, routing, procedure: { apiName: plan.apiName, label: plan.label, versionNumber: plan.versionNumber, existing: plan.existing, previousActive: plan.previousActive }, workspace: await formulaWorkspace(ctx) };
  }, "Couldn't update the formula pricing procedure.");
}
