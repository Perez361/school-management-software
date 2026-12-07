-- Up Migration
-- Phase 7: report cards and fee statements built in the background.
--
-- report_jobs is both the queue the worker takes jobs from (FOR UPDATE SKIP
-- LOCKED, at most a few running per school) and the list of requested reports
-- the desktop shows. Files live in file storage (Cloudflare R2), not here.
-- Publishing a term's results makes every student's report card for the
-- parents' app (Phase 8).

CREATE TABLE report_jobs (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id    uuid NOT NULL REFERENCES schools (id),
  kind         text NOT NULL CHECK (kind IN ('report_cards', 'fee_statements', 'publish_report_cards')),
  term_id      uuid NOT NULL,
  class_id     uuid,                     -- null: the whole school
  status       text NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued', 'running', 'done', 'failed', 'expired')),
  attempts     integer NOT NULL DEFAULT 0,
  progress     integer NOT NULL DEFAULT 0,  -- students (or invoices) done so far
  total        integer NOT NULL DEFAULT 0,
  file_key     text,                        -- where the PDF is in file storage
  file_name    text,
  file_size    bigint,
  error        text,
  requested_by uuid,
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      bigint NOT NULL DEFAULT 1,
  change_seq   bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, requested_by) REFERENCES users (school_id, id)
);
CREATE INDEX report_jobs_queue_idx ON report_jobs (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX report_jobs_school_idx ON report_jobs (school_id, created_at);
SELECT app.setup_tenant_table('report_jobs');

ALTER TABLE terms ADD COLUMN results_published_at timestamptz;
ALTER TABLE terms ADD COLUMN results_published_by uuid;

-- Each student's report card for a published term (what parents will see).
CREATE TABLE student_report_cards (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id    uuid NOT NULL REFERENCES schools (id),
  student_id   uuid NOT NULL,
  term_id      uuid NOT NULL,
  file_key     text NOT NULL,
  file_size    bigint NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      bigint NOT NULL DEFAULT 1,
  change_seq   bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  UNIQUE (student_id, term_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id)
);
SELECT app.setup_tenant_table('student_report_cards');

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

-- Down Migration
CREATE OR REPLACE FUNCTION app.purge_school(p_school uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, app
  AS $$
BEGIN
  PERFORM set_config('app.purge_school', 'on', true);

  DELETE FROM sync_operations        WHERE school_id = p_school;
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

DROP TABLE student_report_cards;
ALTER TABLE terms DROP COLUMN results_published_by;
ALTER TABLE terms DROP COLUMN results_published_at;
DROP TABLE report_jobs;
