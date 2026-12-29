import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { activateRecipeTables, pricingSetupHealth } from "@/lib/pricing/pricingSetupHealth";
import { pricingSetupApi } from "@/lib/pricing/server/pricingDiagnosis";
import { SETUP_SELECTION_NOTE, procedureDependencies } from "@/lib/pricing/server/defaultProcedureGuard";

/** GET: can Salesforce load the org's pricing recipe (default procedure + every decision table it maps)? Plus which procedures
 *  the org depends on (never delete or deactivate those) and the note about Setup's own default selection. Read only. */
export async function GET(req: NextRequest) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  try {
    const api = pricingSetupApi(auth.client);
    const [health, dependencies] = await Promise.all([pricingSetupHealth(api), procedureDependencies(api)]);
    return NextResponse.json({ ...health, dependencies, setupSelectionNote: SETUP_SELECTION_NOTE });
  } catch (err) {
    return sfErrorResponse(err, "Couldn't check the org's pricing setup.");
  }
}

/** POST { confirm: true }: activates the decision tables the active pricing recipe maps that aren't Active. Org-wide. */
export async function POST(req: NextRequest) {
  let confirm = false;
  try { confirm = (await req.json())?.confirm === true; } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  if (!confirm) return NextResponse.json({ error: "This changes pricing for every quote in the org. Confirm it explicitly." }, { status: 400 });
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;
  try {
    return NextResponse.json(await activateRecipeTables(pricingSetupApi(auth.client), true));
  } catch (err) {
    return sfErrorResponse(err, "Couldn't activate the pricing decision tables.");
  }
}
