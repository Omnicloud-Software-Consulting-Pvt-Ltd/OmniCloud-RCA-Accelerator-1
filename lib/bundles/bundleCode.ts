/**
 * A bundle's "API name" in Salesforce is its Product2.ProductCode. When the user (or Bundle Import) gives no code, the app derives
 * it from the name: "Laptop Bundle" → LAPTOP-BUNDLE, "Laptop Bundle 1" → LAPTOP-BUNDLE-1. Client-safe.
 */
export function bundleCodeFromName(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

/** The code a bundle will be saved with: the given code, else the one derived from its name. */
export function effectiveBundleCode(name: string, code?: string | null): string {
  return code?.trim() || bundleCodeFromName(name);
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Bundle duplicate policy: an existing Product2 is the SAME bundle only when its complete Name is identical (trim / case /
 * repeated spaces ignored) AND its ProductCode is identical to the new bundle's code. Similar names ("Laptop Bundle 1" vs
 * "Laptop Bundle") are different bundles. An existing record with NO ProductCode can't be told apart, so its name alone decides.
 */
export function isSameBundle(existing: { Name: string; ProductCode: string | null }, name: string, code?: string | null): boolean {
  if (!norm(name) || norm(existing.Name) !== norm(name)) return false;
  return !existing.ProductCode?.trim() || norm(existing.ProductCode) === norm(effectiveBundleCode(name, code));
}
