/**
 * "Reconnect Salesforce" — when the server-side Salesforce session is gone but the app identity/setup are intact, send the user
 * through the setup wizard's Salesforce step and bring them back to the page they were on (skipping the AI-key step).
 */
const RETURN_KEY = "omnicloud_reconnect_return";

export function beginSalesforceReconnect(): string {
  try { sessionStorage.setItem(RETURN_KEY, window.location.pathname + window.location.search); } catch {}
  return "/setup?reconnect=1";
}

/** The page to return to after a successful reconnect (consumed once), or null. */
export function takeReconnectReturn(): string | null {
  try {
    const v = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return v && v.startsWith("/") && !v.startsWith("//") ? v : null;
  } catch { return null; }
}
