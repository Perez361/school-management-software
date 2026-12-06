-- Up Migration

-- ── Schools ─────────────────────────────────────────────────────────────────
-- A school is its own tenant: row-level security compares schools.id.

CREATE TABLE schools (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  -- Short code staff type at sign-in to pick their school, e.g. "ACS".
  code          text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{2,12}$'),
  motto         text,
  address       text,
  phone         text,
  email         text,
  logo_url      text,
  timezone      text NOT NULL DEFAULT 'Africa/Accra',
  currency      char(3) NOT NULL DEFAULT 'GHS',
  status        text NOT NULL DEFAULT 'trial'
                CHECK (status IN ('trial', 'active', 'past_due', 'suspended', 'closed')),
  trial_ends_at timestamptz,
  -- Printed on report cards (today's "next term" settings).
  report_next_term_name      text,
  report_next_term_fee_minor bigint NOT NULL DEFAULT 0 CHECK (report_next_term_fee_minor >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  version       bigint NOT NULL DEFAULT 1,
  change_seq    bigint NOT NULL DEFAULT nextval('app.change_seq')
);

CREATE TRIGGER touch_row BEFORE INSERT OR UPDATE ON schools
  FOR EACH ROW EXECUTE FUNCTION app.touch_row();
ALTER TABLE schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE schools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON schools
  USING (app.rls_bypassed() OR id = app.current_school_id())
  WITH CHECK (app.rls_bypassed() OR id = app.current_school_id());

-- ── Subscription plans (platform-wide, readable by everyone) ────────────────

CREATE TABLE plans (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  code               text NOT NULL UNIQUE,
  name               text NOT NULL,
  price_minor        bigint NOT NULL CHECK (price_minor >= 0),
  currency           char(3) NOT NULL DEFAULT 'GHS',
  -- Paystack plan intervals.
  billing_interval   text NOT NULL
                     CHECK (billing_interval IN ('monthly', 'quarterly', 'biannually', 'annually')),
  seat_limit         integer NOT NULL CHECK (seat_limit > 0),
  device_limit       integer NOT NULL CHECK (device_limit > 0),
  student_limit      integer CHECK (student_limit > 0),  -- null = unlimited
  paystack_plan_code text UNIQUE,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- ── Subscriptions (one current subscription per school) ─────────────────────

CREATE TABLE subscriptions (
  id                         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id                  uuid NOT NULL REFERENCES schools (id),
  plan_id                    uuid NOT NULL REFERENCES plans (id),
  status                     text NOT NULL
                             CHECK (status IN ('trialing', 'active', 'past_due', 'non_renewing', 'cancelled')),
  current_period_end         timestamptz,
  paystack_customer_code     text,
  paystack_subscription_code text UNIQUE,
  paystack_email_token       text,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  deleted_at                 timestamptz,
  version                    bigint NOT NULL DEFAULT 1,
  change_seq                 bigint NOT NULL DEFAULT nextval('app.change_seq')
);
CREATE UNIQUE INDEX subscriptions_one_current ON subscriptions (school_id)
  WHERE deleted_at IS NULL AND status <> 'cancelled';
SELECT app.setup_tenant_table('subscriptions');

-- ── Users ───────────────────────────────────────────────────────────────────
-- Staff accounts belong to one school. Parent accounts are global (a parent
-- can have children in several schools) and platform owners have no school.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id     uuid REFERENCES schools (id),
  role          text NOT NULL
                CHECK (role IN ('platform_owner', 'school_admin', 'teacher', 'accountant', 'parent')),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  email         text,
  phone         text,
  password_hash text,  -- null for parents (they sign in with an SMS code)
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  version       bigint NOT NULL DEFAULT 1,
  change_seq    bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  CONSTRAINT users_school_matches_role
    CHECK ((role IN ('platform_owner', 'parent')) = (school_id IS NULL)),
  CONSTRAINT users_parent_has_phone CHECK (role <> 'parent' OR phone IS NOT NULL),
  CONSTRAINT users_staff_has_password
    CHECK (role = 'parent' OR password_hash IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_unique ON users (school_id, lower(email)) NULLS NOT DISTINCT
  WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX users_parent_phone_unique ON users (phone)
  WHERE role = 'parent' AND deleted_at IS NULL;
SELECT app.setup_tenant_table('users');

-- ── Devices (desktop installs activated for a school) ───────────────────────

CREATE TABLE devices (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id    uuid NOT NULL REFERENCES schools (id),
  name         text NOT NULL,
  platform     text NOT NULL DEFAULT 'windows',
  app_version  text,
  activated_by uuid,
  last_seen_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      bigint NOT NULL DEFAULT 1,
  change_seq   bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, activated_by) REFERENCES users (school_id, id)
);
SELECT app.setup_tenant_table('devices');

-- ── Refresh tokens (only the auth code touches these, with RLS bypassed) ────

CREATE TABLE refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  device_id   uuid REFERENCES devices (id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,  -- SHA-256 of the token; the token itself is never stored
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  replaced_by uuid REFERENCES refresh_tokens (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_only ON refresh_tokens
  USING (app.rls_bypassed()) WITH CHECK (app.rls_bypassed());

-- ── Audit log (append-only) ─────────────────────────────────────────────────

CREATE TABLE audit_log (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid REFERENCES schools (id),  -- null for platform-level actions
  user_id    uuid REFERENCES users (id),
  device_id  uuid REFERENCES devices (id),
  action     text NOT NULL,   -- e.g. 'result.update', 'payment.create'
  entity     text NOT NULL,   -- table name
  entity_id  uuid,
  data       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_school_idx ON audit_log (school_id, created_at);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);

CREATE FUNCTION app.forbid_audit_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.forbid_audit_change();

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING (app.rls_bypassed() OR school_id = app.current_school_id())
  WITH CHECK (app.rls_bypassed() OR school_id = app.current_school_id());

-- Down Migration

DROP TABLE audit_log;
DROP FUNCTION app.forbid_audit_change();
DROP TABLE refresh_tokens;
DROP TABLE devices;
DROP TABLE users;
DROP TABLE subscriptions;
DROP TABLE plans;
DROP TABLE schools;
