import type { AppUser } from "./types";
import { clearSession } from "./session";

/**
 * Browser-side helpers for the app login (the signed-in user, not the Salesforce connection).
 *
 * The app session itself is an httpOnly cookie the browser can't read; proxy.ts already redirects pages to /login
 * when it's missing. These helpers only show who is signed in and start sign-out.
 *
 * The setup flag answers "has the first-run setup wizard (Salesforce org + Anthropic key) been completed in this
 * browser?" — a synchronous hint for page routing, not a secret.
 */

const SETUP_KEY = "omnicloud_setup_complete";

/** The signed-in app user, or null if the session has ended (the caller should then go to /login). */
export async function fetchAppUser(): Promise<AppUser | null> {
  try {
    const res = await fetch("/api/auth/me", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { user?: AppUser };
    return data.user ?? null;
  } catch {
    return null;
  }
}

/** Clears this browser's local hints, then lets /logout end the app, Salesforce, DocuSign and Cognito sessions. */
export function signOut(): void {
  clearSession();
  clearSetup();
  window.location.assign("/logout");
}

export function markSetupComplete(): void {
  try {
    localStorage.setItem(SETUP_KEY, "1");
  } catch {}
}

export function isSetupComplete(): boolean {
  try {
    return localStorage.getItem(SETUP_KEY) === "1";
  } catch {
    return false;
  }
}

export function clearSetup(): void {
  try {
    localStorage.removeItem(SETUP_KEY);
  } catch {}
}
