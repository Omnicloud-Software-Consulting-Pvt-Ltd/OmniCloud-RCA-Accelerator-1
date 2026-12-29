"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { useTheme } from "next-themes";
import { loadSession } from "@/lib/auth/session";
import { loadIdentity, isSetupComplete } from "@/lib/auth/identity";
import SharedAttributeWorkspace from "@/components/data/pricing-rules/attribute-shared/SharedAttributeWorkspace";

/**
 * /pricing-rules/attribute-shared — Reusable Attribute Based Pricing Procedure: prompt-driven attribute pricing where every product
 * uses ONE reusable Salesforce pricing procedure. A static route; the Combination card (/pricing-rules/attribute-combination)
 * is separate and unchanged. Same auth gate as the other pricing-rule pages.
 */
export default function SharedAttributePricingPage() {
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme !== "light";
  const [authorized, setAuthorized] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Browser-only checks (localStorage), resolved after mount so state is set asynchronously.
    void Promise.resolve().then(() => {
      if (cancelled) return;
      if (!loadIdentity()) { router.replace("/login"); return; }
      if (!isSetupComplete()) { router.replace("/setup"); return; }
      if (!loadSession()) { router.replace("/setup"); return; }
      setAuthorized(true);
    });
    return () => { cancelled = true; };
  }, [router]);

  const goToDashboard = () => { window.location.href = "/data?module=pricing-rules"; };

  if (!authorized) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#000508" }}>
        <motion.div animate={{ opacity: [0.3, 0.8, 0.3] }} transition={{ duration: 1.6, repeat: Infinity }} style={{ color: "rgba(0,212,255,0.4)", fontSize: 12, fontFamily: "monospace" }}>LOADING…</motion.div>
      </div>
    );
  }

  // The workspace draws the shared Record Form header (Cancel → Pricing Rules · title · steps) and footer itself.
  return (
    <div className="flex flex-col overflow-hidden" style={{ height: "100vh", background: isDark ? "linear-gradient(160deg, #000508 0%, #010918 60%, #000305 100%)" : "linear-gradient(160deg, #D2DDEF 0%, #DCE8F6 60%, #CCDAEC 100%)" }}>
      <SharedAttributeWorkspace isDark={isDark} onBack={goToDashboard} />
    </div>
  );
}
