import type { Pool } from "pg";
import { getPool, withTransaction } from "@/lib/db/pool";

/**
 * Users and companies. On every sign-in the user's row is found (by Cognito `sub`) or created; on their first sign-in
 * a company is created for them and they become its Owner. Invitations to an existing company come later.
 */

export interface SignedInUser {
  provider: "cognito" | "dev";
  userSub: string;
  email: string;
  name?: string;
}

export interface Account {
  userId: string;
  companyId: string;
  role: "owner" | "admin" | "member";
  /** True when this sign-in created the company (a brand-new customer). */
  newCompany: boolean;
}

// Personal mailbox providers: their domain says nothing about the customer's company.
const PERSONAL_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com",
  "me.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "gmx.com", "mail.com", "localhost",
]);

/** A starting name for a new company, which the Owner can change later: the email domain, or the person's name for a personal mailbox. */
export function defaultCompanyName(user: Pick<SignedInUser, "email" | "name">): string {
  const domain = user.email.split("@")[1]?.trim().toLowerCase() ?? "";
  if (domain && !PERSONAL_EMAIL_DOMAINS.has(domain)) return domain;
  const who = user.name?.trim() || user.email.split("@")[0] || "My";
  return `${who}'s company`;
}

export async function ensureAccount(pool: Pool, user: SignedInUser): Promise<Account> {
  return withTransaction(pool, async (tx) => {
    const { rows: users } = await tx.query<{ id: string }>(
      `INSERT INTO users (auth_provider, auth_subject, email, name)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (auth_provider, auth_subject)
       DO UPDATE SET email = EXCLUDED.email, name = COALESCE(EXCLUDED.name, users.name), last_login_at = now()
       RETURNING id`,
      [user.provider, user.userSub, user.email, user.name ?? null],
    );
    const userId = users[0].id;

    // Lock the user's row so two first sign-ins at the same moment can't both create a company.
    await tx.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);

    const { rows: memberships } = await tx.query<{ company_id: string; role: Account["role"] }>(
      `SELECT company_id, role FROM company_members WHERE user_id = $1
       ORDER BY (role = 'owner') DESC, created_at ASC LIMIT 1`,
      [userId],
    );
    if (memberships[0]) return { userId, companyId: memberships[0].company_id, role: memberships[0].role, newCompany: false };

    const { rows: companies } = await tx.query<{ id: string }>("INSERT INTO companies (name) VALUES ($1) RETURNING id", [defaultCompanyName(user)]);
    const companyId = companies[0].id;
    await tx.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'owner')", [companyId, userId]);
    return { userId, companyId, role: "owner", newCompany: true };
  });
}

/**
 * The account fields for a new app session: the user's and company's IDs when a database is configured, nothing
 * otherwise (local development without DATABASE_URL).
 */
export async function accountForSession(user: SignedInUser): Promise<{ userId?: string; companyId?: string }> {
  const pool = getPool();
  if (!pool) return {};
  const account = await ensureAccount(pool, user);
  return { userId: account.userId, companyId: account.companyId };
}
