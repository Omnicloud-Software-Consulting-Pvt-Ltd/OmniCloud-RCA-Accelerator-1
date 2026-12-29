import type { NextRequest } from "next/server";
import { droRoute, requireId } from "@/lib/dro/server/route";
import { readDesign } from "@/lib/dro/server/design";

// GET /api/dro/design[?groupId=] — READ-ONLY: step definition groups, steps, dependency definitions and scenarios, the dependency
// graph's execution layers / loops, and the app's design checks (incl. whether each step's flow exists).
export async function GET(req: NextRequest) {
  const g = req.nextUrl.searchParams.get("groupId");
  return droRoute(req, async client => ({ success: true, ...(await readDesign(client, g ? requireId(g, "groupId") : null)) }), "Failed to load the orchestration design");
}
