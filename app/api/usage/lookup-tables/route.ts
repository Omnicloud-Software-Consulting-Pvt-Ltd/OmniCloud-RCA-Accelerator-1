import type { NextRequest } from "next/server";
import { UsageInputError, usageRoute } from "@/lib/usage/server/route";
import { refreshLookupTables, usageLookupTables } from "@/lib/usage/server/decisionTables";

// GET /api/usage/lookup-tables — the org's active pricing / rating decision tables (PricebookEntry, PriceBookRateCard, RateCardEntry)
// and whether records changed after their last sync (read-only).
export async function GET(req: NextRequest) {
  return usageRoute(req, async client => ({ tables: await usageLookupTables(client) }), "Failed to read the pricing and rating lookup tables");
}

// POST /api/usage/lookup-tables — { names: string[], confirm: true }. Asks Salesforce to refresh those decision tables (standard
// refreshDecisionTable action). Only tables this route lists may be refreshed. Salesforce runs the refresh asynchronously; GET shows
// progress. A refresh rebuilds the table from its current source records — it doesn't change any business record.
export async function POST(req: NextRequest) {
  return usageRoute(req, async (client, body) => {
    if (body.confirm !== true) throw new UsageInputError("Refreshing decision tables must be confirmed explicitly (confirm: true).");
    const names = Array.isArray(body.names) ? body.names.filter((n): n is string => typeof n === "string") : [];
    if (!names.length) throw new UsageInputError("Choose at least one decision table to refresh.");
    const known = new Set((await usageLookupTables(client)).map(t => t.name));
    const unknown = names.filter(n => !known.has(n));
    if (unknown.length) throw new UsageInputError(`Not a pricing / rating lookup table in this org: ${unknown.join(", ")}.`);
    const results = await refreshLookupTables(client, names);
    return { success: results.every(r => r.ok), results, tables: await usageLookupTables(client) };
  }, "Failed to refresh the pricing and rating lookup tables");
}
