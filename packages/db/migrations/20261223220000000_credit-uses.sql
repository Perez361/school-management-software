-- Up Migration

-- Using a pupil's credit to pay another of their bills. The payment the credit
-- came from, and its receipt, stay as they were: a row here says how much of it
-- pays which bill. Taking it off again deletes the row (deleted_at); the
-- activity log says who did it and why.

CREATE TABLE credit_uses (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id       uuid NOT NULL,
  payment_id      uuid NOT NULL,  -- where the credit came from
  invoice_id      uuid NOT NULL,  -- the bill it pays
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  used_by_user_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  version         bigint NOT NULL DEFAULT 1,
  change_seq      bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, invoice_id) REFERENCES student_invoices (school_id, id),
  FOREIGN KEY (school_id, used_by_user_id) REFERENCES users (school_id, id)
);
CREATE INDEX credit_uses_payment_idx ON credit_uses (payment_id) WHERE deleted_at IS NULL;
CREATE INDEX credit_uses_invoice_idx ON credit_uses (invoice_id) WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('credit_uses');

-- The credit that is paying a bill now. It counts only while the school has the
-- money: not once the payment it came from was reversed or refunded.
CREATE VIEW credit_in_use WITH (security_invoker = true) AS
SELECT
  u.id,
  u.school_id,
  u.invoice_id,
  u.amount_minor,
  u.created_at AS used_at,
  p.id         AS payment_id,
  p.receipt_no,
  p.invoice_id AS from_invoice_id  -- null when the payment is on no bill
FROM credit_uses u
JOIN payments p ON p.id = u.payment_id
WHERE u.deleted_at IS NULL AND p.status = 'success' AND p.deleted_at IS NULL;

-- Paid on a bill = the payments on it, less the credit that went from it to
-- other bills, plus the credit used on it. So each pesewa is on one bill.
CREATE OR REPLACE VIEW invoice_balances WITH (security_invoker = true) AS
SELECT
  i.id         AS invoice_id,
  i.school_id,
  i.student_id,
  i.term_id,
  coalesce(l.total_minor, 0)                              AS total_minor,
  coalesce(p.paid_minor, 0)                               AS paid_minor,
  coalesce(l.total_minor, 0) - coalesce(p.paid_minor, 0)  AS balance_minor
FROM student_invoices i
LEFT JOIN (
  SELECT invoice_id, sum(amount_minor) AS total_minor
  FROM invoice_lines WHERE deleted_at IS NULL GROUP BY invoice_id
) l ON l.invoice_id = i.id
LEFT JOIN (
  SELECT invoice_id, sum(amount_minor) AS paid_minor
  FROM (
    SELECT invoice_id, amount_minor
    FROM payments WHERE status = 'success' AND deleted_at IS NULL AND invoice_id IS NOT NULL
    UNION ALL
    SELECT invoice_id, amount_minor FROM credit_in_use
    UNION ALL
    SELECT from_invoice_id, -amount_minor FROM credit_in_use WHERE from_invoice_id IS NOT NULL
  ) money
  GROUP BY invoice_id
) p ON p.invoice_id = i.id
WHERE i.deleted_at IS NULL AND i.status <> 'void';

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
  DELETE FROM credit_uses            WHERE school_id = p_school;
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

CREATE OR REPLACE VIEW invoice_balances WITH (security_invoker = true) AS
SELECT
  i.id         AS invoice_id,
  i.school_id,
  i.student_id,
  i.term_id,
  coalesce(l.total_minor, 0)                              AS total_minor,
  coalesce(p.paid_minor, 0)                               AS paid_minor,
  coalesce(l.total_minor, 0) - coalesce(p.paid_minor, 0)  AS balance_minor
FROM student_invoices i
LEFT JOIN (
  SELECT invoice_id, sum(amount_minor) AS total_minor
  FROM invoice_lines WHERE deleted_at IS NULL GROUP BY invoice_id
) l ON l.invoice_id = i.id
LEFT JOIN (
  SELECT invoice_id, sum(amount_minor) AS paid_minor
  FROM payments WHERE status = 'success' AND deleted_at IS NULL AND invoice_id IS NOT NULL
  GROUP BY invoice_id
) p ON p.invoice_id = i.id
WHERE i.deleted_at IS NULL AND i.status <> 'void';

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

DROP VIEW credit_in_use;
DROP TABLE credit_uses;
