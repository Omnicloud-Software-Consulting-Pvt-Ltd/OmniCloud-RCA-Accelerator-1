-- 0001: accounts, app sessions and Stripe billing state.
--
-- Migrations run in file-name order, each in its own transaction (scripts/db/migrate.ts). Never edit a migration that
-- has been applied anywhere shared; add a new numbered file instead.

-- A customer company. Everything paid for (plan, modules, seats) belongs to the company, not to a person.
CREATE TABLE companies (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text        NOT NULL CHECK (length(trim(name)) > 0),
  stripe_customer_id  text        UNIQUE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- A person who signs in to the app. auth_subject is the Cognito `sub` (or the fixed id in dev-bypass mode).
CREATE TABLE users (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_provider  text        NOT NULL CHECK (auth_provider IN ('cognito', 'dev')),
  auth_subject   text        NOT NULL,
  email          text        NOT NULL,
  name           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (auth_provider, auth_subject)
);

-- Who belongs to which company, and what they may do there.
CREATE TABLE company_members (
  company_id  uuid        NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role        text        NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX company_members_user_id_idx ON company_members (user_id);

-- Server-side app sessions (replaces the in-memory store). The cookie holds the session ID; only its SHA-256 hash is
-- stored here, so a copy of this table can't be used to sign in as anyone.
CREATE TABLE app_sessions (
  id_hash       text        PRIMARY KEY,
  user_id       uuid        REFERENCES users (id) ON DELETE CASCADE,
  company_id    uuid        REFERENCES companies (id) ON DELETE SET NULL,
  user_sub      text        NOT NULL,
  email         text        NOT NULL,
  name          text,
  provider      text        NOT NULL CHECK (provider IN ('cognito', 'dev')),
  pending_plan  text,
  created_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL
);
CREATE INDEX app_sessions_last_seen_at_idx ON app_sessions (last_seen_at);
CREATE INDEX app_sessions_user_id_idx ON app_sessions (user_id);

-- A company's Stripe subscription, kept in step by the Stripe webhook. Stripe is the source of truth; this is the
-- copy the app reads to decide access, so a page load never waits on Stripe.
CREATE TABLE subscriptions (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid        NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  stripe_subscription_id  text        NOT NULL UNIQUE,
  plan                    text        NOT NULL,
  status                  text        NOT NULL,
  extra_seats             integer     NOT NULL DEFAULT 0 CHECK (extra_seats >= 0),
  trial_end               timestamptz,
  current_period_end      timestamptz,
  cancel_at_period_end    boolean     NOT NULL DEFAULT false,
  canceled_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscriptions_company_id_idx ON subscriptions (company_id);

-- Stripe webhook events already handled. Stripe can deliver the same event more than once; recording the event ID in
-- the same transaction as its effects means a repeat is ignored.
CREATE TABLE stripe_events (
  id           text        PRIMARY KEY,
  type         text        NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);
