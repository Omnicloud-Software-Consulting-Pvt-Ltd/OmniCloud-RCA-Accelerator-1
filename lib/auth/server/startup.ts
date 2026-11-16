import { checkAuthConfigAtStartup } from "./config";

/**
 * Node.js server start (instrumentation.ts). Next.js reports an error thrown at start-up but keeps serving (every
 * request answers 500), so production exits explicitly: the container fails to start instead of running broken.
 */
export function enforceAuthConfigAtStartup(): void {
  try {
    checkAuthConfigAtStartup();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
