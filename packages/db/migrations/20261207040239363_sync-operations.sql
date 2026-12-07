-- Up Migration

-- Changes made on a desktop while offline arrive later as "operations", each
-- with an id the desktop generated. Recording every processed operation lets
-- the server answer a resent operation with the original outcome instead of
-- applying it twice (devices resend after a dropped connection).

CREATE TABLE sync_operations (
  op_id       uuid PRIMARY KEY,                 -- generated on the desktop
  school_id   uuid NOT NULL REFERENCES schools (id),
  user_id     uuid NOT NULL REFERENCES users (id),
  device_id   uuid REFERENCES devices (id),
  op_type     text NOT NULL,                    -- e.g. 'attendance.save', 'result.save'
  status      text NOT NULL CHECK (status IN ('applied', 'conflict', 'rejected')),
  result      jsonb NOT NULL DEFAULT '{}',      -- what the desktop was told
  made_at     timestamptz,                      -- when the change was made on the desktop
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_operations_school_idx ON sync_operations (school_id, received_at);

ALTER TABLE sync_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_operations
  USING (app.rls_bypassed() OR school_id = app.current_school_id())
  WITH CHECK (app.rls_bypassed() OR school_id = app.current_school_id());

-- Purging a school also removes its sync history.
CREATE OR REPLACE FUNCTION app.purge_school(p_school uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, app
  AS $$
BEGIN
  PERFORM set_config('app.purge_school', 'on', true);

  DELETE FROM sync_operations   WHERE school_id = p_school;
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

DROP TABLE sync_operations;
-- app.purge_school keeps working without the table only if it no longer
-- references it; restore the previous body.
CREATE OR REPLACE FUNCTION app.purge_school(p_school uuid) RETURNS void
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
