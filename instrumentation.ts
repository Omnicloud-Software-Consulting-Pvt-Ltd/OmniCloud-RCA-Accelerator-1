/**
 * Runs once when the server starts, before it handles requests. In production the app refuses to run if login
 * settings or secrets are missing (no fallback secrets); in development it warns instead.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { enforceAuthConfigAtStartup } = await import("./lib/auth/server/startup");
  enforceAuthConfigAtStartup();
}
