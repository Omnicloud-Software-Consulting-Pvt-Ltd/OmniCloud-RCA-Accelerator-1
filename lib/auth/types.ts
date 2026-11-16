export type AuthStage = "idle" | "popup" | "loading" | "success" | "error";
export type MascotMood = "float" | "thinking" | "success" | "error";

export interface SessionData {
  accessToken: string;
  refreshToken?: string;
  instanceUrl: string;
  userId: string;
  username: string;
  displayName?: string;
  email?: string;
  environment: "sandbox" | "production";
  expiresAt: number;
}

/**
 * The signed-in app user (from GET /api/auth/me) = who is using the app.
 * Distinct from SessionData (which is the Salesforce org connection).
 */
export interface AppUser {
  email: string;
  name: string | null;
  /** "cognito" = signed in through Amazon Cognito; "dev" = AUTH_DEV_BYPASS (local development only). */
  provider: "cognito" | "dev";
}
