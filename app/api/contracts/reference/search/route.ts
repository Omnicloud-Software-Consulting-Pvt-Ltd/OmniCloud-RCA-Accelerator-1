import { NextRequest, NextResponse } from "next/server";
import { requireSFClient, sfErrorResponse } from "@/lib/salesforce/serverSession";
import { searchReferencesByName } from "@/lib/quotes/quote/reference";
import type { ReferenceObjectType } from "@/lib/quotes/types";
import { searchContractQuotes } from "@/lib/contracts/contract/quote";

const VALID_TYPES: ReferenceObjectType[] = ["Account", "Pricebook2", "User", "Quote"];

// POST /api/contracts/reference/search — type-ahead "contains" search by name for
// the generic ReferenceLookup component, reusing the same object-agnostic search
// Quote/Order resolve through — no second implementation. Contact is deliberately
// NOT handled here — it goes through the dedicated Account-scoped lookup at
// /api/contracts/contacts/*.
export async function POST(req: NextRequest) {
  const auth = requireSFClient(req);
  if ("unauthorized" in auth) return auth.unauthorized;

  let objectType: ReferenceObjectType, term: string;
  try {
    ({ objectType, term } = await req.json());
    if (!VALID_TYPES.includes(objectType)) return NextResponse.json({ error: "Unsupported reference object type" }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    // Quote: searched by quote number OR name and shown as "00000039 · TEST 15" (names repeat); the extra Account/Price Book
    // fields let the Contract form pre-fill them from the chosen quote.
    if (objectType === "Quote") return NextResponse.json({ success: true, matches: await searchContractQuotes(auth.client, term ?? "") });
    const matches = await searchReferencesByName(auth.client, objectType, term ?? "");
    return NextResponse.json({ success: true, matches });
  } catch (err) {
    return sfErrorResponse(err, "Failed to search reference");
  }
}
