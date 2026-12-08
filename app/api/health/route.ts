import { NextResponse } from "next/server";

/**
 * GET /api/health — the load balancer's health check: the server is up and answering. Public (no session needed) and
 * never cached. It deliberately doesn't query the database, so a brief database restart doesn't make the load balancer
 * replace containers that are otherwise healthy.
 */
export function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
