import type { NextRequest } from "next/server";
import { AbpcInputError, abpcRoute, requireSfId } from "@/lib/pricing-rules/attribute-combination/server/context";
import { atLatestVersion } from "@/lib/pricing-rules/formula-pricing/server/latestContext";
import { assignToSelf, deployContext, deployField } from "@/lib/pricing-rules/formula-pricing/server/selectorSetup";
import { deployCombined, planCombined, rollbackCombined } from "@/lib/pricing-rules/formula-pricing/server/combinedProcedure";
import { applyPlan, priceAndSaveQuote, routingStatus, setExcludeDefault, setQuoteProcedure } from "@/lib/pricing-rules/formula-pricing/server/quoteRouting";

export const maxDuration = 300;

/** GET: everything formula pricing on quotes depends on, read from the org (settings, selector field, combined procedures, plan). */
export async function GET(req: NextRequest) {
  return abpcRoute(req, async c => routingStatus(await atLatestVersion(req, c)), "Couldn't read the quote pricing setup.");
}

/**
 * POST { action, ... }:
 *  - "setup-selector"            Quote field + permission set (you) + context attribute (each validated first)
 *  - "preview-combined" { label? } what the next version of THE combined procedure would contain (nothing written)
 *  - "build-combined" { label?, confirm } next version of THE combined procedure (label names it only if none exists)
 *  - "rollback" { versionNumber, confirm } re-activate an earlier version of the combined procedure
 *  - "apply-plan" { confirm }      create/rebuild the quote pricing plan for the active combined procedures
 *  - "exclude-default" { value, confirm }  org-wide Revenue Settings change
 */
export async function POST(req: NextRequest) {
  return abpcRoute(req, async (c, body) => {
    const ctx = await atLatestVersion(req, c);
    const action = String(body.action ?? "");
    const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : undefined;
    if (action === "setup-selector") {
      const fieldCheck = await deployField(ctx.client, true);
      if (!fieldCheck.success) return { ok: false, reports: [fieldCheck], status: await routingStatus(ctx) };
      const field = await deployField(ctx.client, false);
      const assign = await assignToSelf(ctx.client);
      const contextCheck = await deployContext(ctx.client, true);
      const context = contextCheck.success ? await deployContext(ctx.client, false) : contextCheck;
      return { ok: field.success && assign.assigned && context.success, reports: [field, contextCheck, context], assign, status: await routingStatus(ctx) };
    }
    if (action === "preview-combined") { const { xml: _x, ...p } = await planCombined(ctx, label); return p; }
    if (action === "build-combined") {
      if (body.confirm !== true) throw new AbpcInputError("Review the combined procedure and confirm before creating it.");
      const r = await deployCombined(ctx, label);
      return { ...r, status: await routingStatus(ctx) };
    }
    if (action === "rollback") {
      if (body.confirm !== true) throw new AbpcInputError("Confirm before switching quote pricing to an earlier version.");
      const v = Number(body.versionNumber);
      if (!Number.isInteger(v) || v < 1) throw new AbpcInputError("Choose the version to go back to.");
      const r = await rollbackCombined(ctx, v);
      return { ...r, status: await routingStatus(ctx) };
    }
    if (action === "apply-plan") {
      if (body.confirm !== true) throw new AbpcInputError("Confirm before changing the quote pricing plan.");
      const st = await routingStatus(ctx);
      const r = await applyPlan(ctx, st.combined.filter(c => c.active).map(c => c.apiName));
      return { ...r, status: await routingStatus(ctx) };
    }
    if (action === "price-quote") {
      const quoteId = requireSfId(body.quoteId, "Quote");
      if (body.setProcedure !== undefined) await setQuoteProcedure(ctx, quoteId, typeof body.setProcedure === "string" && body.setProcedure ? body.setProcedure : null);
      return priceAndSaveQuote(ctx, quoteId);
    }
    if (action === "exclude-default") {
      const r = await setExcludeDefault(ctx.client, body.value === true, body.confirm === true);
      return { ...r, status: await routingStatus(ctx) };
    }
    throw new AbpcInputError("Unknown action.");
  }, "Couldn't change the quote pricing setup.");
}
