-- Up Migration
-- Phase 8: the parents' app.
--
-- A parent signs in with their phone number and a code sent by SMS (Arkesel).
-- Their account (users, role 'parent', no school) is matched to the parents
-- records of every school that has their number, so one app shows all their
-- children. Phone numbers are compared in one form: 233XXXXXXXXX.

-- '024 123 4567', '+233 24 123 4567', '00233241234567' → '233241234567'; null if not a Ghana mobile number.
CREATE FUNCTION app.gh_phone(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$
    SELECT CASE
      WHEN d ~ '^00233[0-9]{9}$' THEN substr(d, 3)
      WHEN d ~ '^233[0-9]{9}$' THEN d
      WHEN d ~ '^0[0-9]{9}$' THEN '233' || substr(d, 2)
      WHEN d ~ '^[0-9]{9}$' THEN '233' || d
      ELSE NULL
    END
    FROM (SELECT regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') AS d) AS digits
  $$;
CREATE INDEX parents_gh_phone_idx ON parents (app.gh_phone(phone)) WHERE deleted_at IS NULL;

-- Sign-in codes: only a hash is kept, each lasts 10 minutes and allows a few tries.
CREATE TABLE parent_login_codes (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  phone       text NOT NULL,             -- 233XXXXXXXXX
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX parent_login_codes_phone_idx ON parent_login_codes (phone, created_at);
ALTER TABLE parent_login_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE parent_login_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY bypass_only ON parent_login_codes
  USING (app.rls_bypassed()) WITH CHECK (app.rls_bypassed());

-- Phones that receive push notifications (Expo push tokens), per signed-in parent.
CREATE TABLE push_tokens (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token        text NOT NULL UNIQUE,
  platform     text NOT NULL CHECK (platform IN ('android', 'ios')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_tokens_user_idx ON push_tokens (user_id);
ALTER TABLE push_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY bypass_only ON push_tokens
  USING (app.rls_bypassed()) WITH CHECK (app.rls_bypassed());

-- Notices from the school: PTA meetings, events, emergencies. Sent by
-- administrators to the whole school or one class; emergencies also by SMS.
CREATE TABLE notices (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id   uuid NOT NULL REFERENCES schools (id),
  kind        text NOT NULL CHECK (kind IN ('general', 'pta', 'event', 'emergency')),
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  class_id    uuid,                     -- null: every parent in the school
  sent_by     uuid,
  push_sent   integer NOT NULL DEFAULT 0,
  sms_sent    integer NOT NULL DEFAULT 0,
  sms_failed  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  version     bigint NOT NULL DEFAULT 1,
  change_seq  bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, sent_by) REFERENCES users (school_id, id)
);
CREATE INDEX notices_school_idx ON notices (school_id, created_at);
SELECT app.setup_tenant_table('notices');

CREATE OR REPLACE FUNCTION app.purge_school(p_school uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, app
  AS $$
BEGIN
  PERFORM set_config('app.purge_school', 'on', true);

  DELETE FROM sync_operations        WHERE school_id = p_school;
  DELETE FROM notices                WHERE school_id = p_school;
  DELETE FROM student_report_cards   WHERE school_id = p_school;
  DELETE FROM report_jobs            WHERE school_id = p_school;
  DELETE FROM fee_reconciliations    WHERE school_id = p_school;
  DELETE FROM payment_refunds        WHERE school_id = p_school;
  DELETE FROM fee_checkouts          WHERE school_id = p_school;
  DELETE FROM school_payout_accounts WHERE school_id = p_school;
  DELETE FROM payments               WHERE school_id = p_school;
  DELETE FROM invoice_lines          WHERE school_id = p_school;
  DELETE FROM student_invoices       WHERE school_id = p_school;
  DELETE FROM fee_items              WHERE school_id = p_school;
  DELETE FROM attendance             WHERE school_id = p_school;
  DELETE FROM results                WHERE school_id = p_school;
  DELETE FROM ca_score_entries       WHERE school_id = p_school;
  DELETE FROM students               WHERE school_id = p_school;
  DELETE FROM staff                  WHERE school_id = p_school;
  DELETE FROM parents                WHERE school_id = p_school;
  DELETE FROM class_subjects         WHERE school_id = p_school;
  DELETE FROM subjects               WHERE school_id = p_school;
  DELETE FROM classes                WHERE school_id = p_school;
  DELETE FROM terms                  WHERE school_id = p_school;
  DELETE FROM academic_years         WHERE school_id = p_school;
  DELETE FROM subscription_payments  WHERE school_id = p_school;
  DELETE FROM subscriptions          WHERE school_id = p_school;
  DELETE FROM audit_log              WHERE school_id = p_school;
  DELETE FROM refresh_tokens         WHERE user_id IN (SELECT id FROM users WHERE school_id = p_school);
  DELETE FROM devices                WHERE school_id = p_school;
  DELETE FROM users                  WHERE school_id = p_school;
  DELETE FROM school_counters        WHERE school_id = p_school;
  DELETE FROM schools                WHERE id = p_school;
  -- Parents' accounts are not a school's: they stay for their other children.

  PERFORM set_config('app.purge_school', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION app.purge_school(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.purge_school(uuid) FROM sms_app;

-- Down Migration
CREATE OR REPLACE FUNCTION app.purge_school(p_school uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, app
  AS $$
BEGIN
  PERFORM set_config('app.purge_school', 'on', true);

  DELETE FROM sync_operations        WHERE school_id = p_school;
  DELETE FROM student_report_cards   WHERE school_id = p_school;
  DELETE FROM report_jobs            WHERE school_id = p_school;
  DELETE FROM fee_reconciliations    WHERE school_id = p_school;
  DELETE FROM payment_refunds        WHERE school_id = p_school;
  DELETE FROM fee_checkouts          WHERE school_id = p_school;
  DELETE FROM school_payout_accounts WHERE school_id = p_school;
  DELETE FROM payments               WHERE school_id = p_school;
  DELETE FROM invoice_lines          WHERE school_id = p_school;
  DELETE FROM student_invoices       WHERE school_id = p_school;
  DELETE FROM fee_items              WHERE school_id = p_school;
  DELETE FROM attendance             WHERE school_id = p_school;
  DELETE FROM results                WHERE school_id = p_school;
  DELETE FROM ca_score_entries       WHERE school_id = p_school;
  DELETE FROM students               WHERE school_id = p_school;
  DELETE FROM staff                  WHERE school_id = p_school;
  DELETE FROM parents                WHERE school_id = p_school;
  DELETE FROM class_subjects         WHERE school_id = p_school;
  DELETE FROM subjects               WHERE school_id = p_school;
  DELETE FROM classes                WHERE school_id = p_school;
  DELETE FROM terms                  WHERE school_id = p_school;
  DELETE FROM academic_years         WHERE school_id = p_school;
  DELETE FROM subscription_payments  WHERE school_id = p_school;
  DELETE FROM subscriptions          WHERE school_id = p_school;
  DELETE FROM audit_log              WHERE school_id = p_school;
  DELETE FROM refresh_tokens         WHERE user_id IN (SELECT id FROM users WHERE school_id = p_school);
  DELETE FROM devices                WHERE school_id = p_school;
  DELETE FROM users                  WHERE school_id = p_school;
  DELETE FROM school_counters        WHERE school_id = p_school;
  DELETE FROM schools                WHERE id = p_school;

  PERFORM set_config('app.purge_school', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION app.purge_school(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.purge_school(uuid) FROM sms_app;

DROP TABLE notices;
DROP TABLE push_tokens;
DROP TABLE parent_login_codes;
DROP INDEX parents_gh_phone_idx;
DROP FUNCTION app.gh_phone(text);
