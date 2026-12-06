-- Up Migration

-- ── Per-school counters ─────────────────────────────────────────────────────
-- Human-readable numbers (student no., staff no., receipts, invoices) that
-- count up per school without gaps from concurrent requests.

CREATE TABLE school_counters (
  school_id uuid   NOT NULL REFERENCES schools (id),
  name      text   NOT NULL,  -- e.g. 'student:2026', 'staff', 'receipt', 'invoice:2026'
  value     bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, name)
);
ALTER TABLE school_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON school_counters
  USING (app.rls_bypassed() OR school_id = app.current_school_id())
  WITH CHECK (app.rls_bypassed() OR school_id = app.current_school_id());

-- Returns the next number for (school, counter), starting at 1. Runs with the
-- caller's rights, so row-level security still applies.
CREATE FUNCTION app.next_number(p_school uuid, p_name text) RETURNS bigint
  LANGUAGE sql
  AS $$
    INSERT INTO school_counters (school_id, name, value) VALUES (p_school, p_name, 1)
    ON CONFLICT (school_id, name) DO UPDATE SET value = school_counters.value + 1
    RETURNING value
  $$;

-- ── Purging a school ────────────────────────────────────────────────────────
-- Removes a school and everything it owns, including its audit log. For a
-- school that leaves the platform and asks for deletion, for test schools and
-- for resetting demo data. The app role (sms_app) cannot run it: only the
-- owner login can, deliberately (see @sms/db/admin).

CREATE OR REPLACE FUNCTION app.forbid_audit_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.purge_school', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END
$$;

CREATE FUNCTION app.purge_school(p_school uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, app
  AS $$
BEGIN
  PERFORM set_config('app.purge_school', 'on', true);

  DELETE FROM payments          WHERE school_id = p_school;
  DELETE FROM invoice_lines     WHERE school_id = p_school;
  DELETE FROM student_invoices  WHERE school_id = p_school;
  DELETE FROM fee_items         WHERE school_id = p_school;
  DELETE FROM attendance        WHERE school_id = p_school;
  DELETE FROM results           WHERE school_id = p_school;
  DELETE FROM ca_score_entries  WHERE school_id = p_school;
  DELETE FROM students          WHERE school_id = p_school;
  DELETE FROM staff             WHERE school_id = p_school;
  DELETE FROM parents           WHERE school_id = p_school;
  DELETE FROM class_subjects    WHERE school_id = p_school;
  DELETE FROM subjects          WHERE school_id = p_school;
  DELETE FROM classes           WHERE school_id = p_school;
  DELETE FROM terms             WHERE school_id = p_school;
  DELETE FROM academic_years    WHERE school_id = p_school;
  DELETE FROM subscriptions     WHERE school_id = p_school;
  DELETE FROM audit_log         WHERE school_id = p_school;
  DELETE FROM refresh_tokens    WHERE user_id IN (SELECT id FROM users WHERE school_id = p_school);
  DELETE FROM devices           WHERE school_id = p_school;
  DELETE FROM users             WHERE school_id = p_school;
  DELETE FROM school_counters   WHERE school_id = p_school;
  DELETE FROM schools           WHERE id = p_school;

  PERFORM set_config('app.purge_school', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION app.purge_school(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.purge_school(uuid) FROM sms_app;

-- Down Migration

DROP FUNCTION app.purge_school(uuid);
CREATE OR REPLACE FUNCTION app.forbid_audit_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
DROP FUNCTION app.next_number(uuid, text);
DROP TABLE school_counters;
