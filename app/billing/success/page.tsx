import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { readAuthConfig } from "@/lib/auth/server/config";
import { getAppSessionFromCookie } from "@/lib/auth/server/session";
import { APP_SESSION_COOKIE } from "@/lib/auth/server/sessionCookie";
import { getSessionStore } from "@/lib/auth/server/sessionStore";
import { getPool } from "@/lib/db/pool";
import { getStripe } from "@/lib/stripe/server";
import { syncSubscription } from "@/lib/subscription/server/billing";
import { buyerRef } from "@/lib/subscription/checkout";
import { isPlanKey, planLabel } from "@/lib/subscription/plans";

/**
 * /billing/success?session_id=… — Stripe Checkout sends the customer here after paying (or starting a trial).
 *
 * Confirms what the customer did, and saves the subscription straight away. The webhook (/api/stripe/webhook) saves
 * it too and is what the app relies on, because a customer can close the tab before reaching this page.
 */
export default async function CheckoutSuccessPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).session_id;
  const sessionId = Array.isArray(raw) ? raw[0] : raw;

  const result = readAuthConfig();
  if (!result.ok) redirect("/login");
  const app = await getAppSessionFromCookie((await cookies()).get(APP_SESSION_COOKIE)?.value, result.config.sessionKey);
  if (!app) redirect("/login");

  const stripe = getStripe();
  let state: "complete" | "pending" | "not-found" = "not-found";
  let plan: string | null = null;
  let email: string | null = null;
  let trialEnds: Date | null = null;

  if (stripe && sessionId && /^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)) {
    try {
      const cs = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["subscription"] });
      // Only show a session that belongs to the signed-in user's company (or the user, without a database).
      if (cs.client_reference_id === buyerRef(app)) {
        state = cs.status === "complete" ? "complete" : "pending";
        const key = cs.metadata?.plan;
        plan = isPlanKey(key) ? planLabel(key) : null;
        email = cs.customer_details?.email ?? null;
        const sub = typeof cs.subscription === "object" ? cs.subscription : null;
        if (sub?.trial_end) trialEnds = new Date(sub.trial_end * 1000);
        if (state === "complete") {
          await getSessionStore().update(app.id, { pendingPlan: undefined });
          // Save the subscription now rather than waiting for the webhook, so the app knows about it straight away.
          const pool = getPool();
          if (pool && sub) await syncSubscription(stripe, pool, sub.id).catch((err) => console.error("[billing] saving the subscription on the success page failed; the webhook will retry", { message: err instanceof Error ? err.message : String(err) }));
        }
      }
    } catch (err) {
      console.error("[billing] reading the Checkout Session failed", { message: err instanceof Error ? err.message : String(err) });
    }
  }

  const title = state === "complete" ? "You're all set" : state === "pending" ? "Payment not finished" : "We couldn't find that payment";
  const body =
    state === "complete"
      ? `Thanks for subscribing${plan ? ` to ${plan}` : ""}.${trialEnds ? ` Your free trial runs until ${trialEnds.toLocaleDateString("en-US", { dateStyle: "long" })}.` : ""}${email ? ` A receipt is on its way to ${email}.` : ""}`
      : state === "pending"
        ? "Your payment hasn't gone through yet. You can go back and try again from the pricing page."
        : "This link doesn't match a payment on your account. If you were charged, contact OmniCloud support.";

  return (
    <main style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: "48px 16px" }}>
      <section
        style={{ maxWidth: 520, width: "100%", border: "1px solid rgba(127,140,160,0.35)", borderRadius: 12, padding: 28 }}
        aria-labelledby="billing-success-title"
      >
        <h1 id="billing-success-title" style={{ fontSize: 22, fontWeight: 700, margin: "0 0 12px" }}>
          {title}
        </h1>
        <p style={{ lineHeight: 1.6, margin: "0 0 20px", opacity: 0.85 }}>{body}</p>
        <a
          href="/dashboard"
          style={{ display: "inline-block", padding: "10px 18px", borderRadius: 8, background: "#1E90FF", color: "#fff", fontWeight: 600, textDecoration: "none" }}
        >
          Go to your dashboard
        </a>
      </section>
    </main>
  );
}
