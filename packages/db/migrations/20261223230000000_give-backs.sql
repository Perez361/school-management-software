-- Up Migration

-- Money the school gave back to a parent itself, in cash or by mobile money,
-- and recorded here (docs/adr/0005). The payment and its receipt stay as they
-- were: a row says how much of it went back, when and how. Undoing a record
-- made by mistake deletes the row (deleted_at); the activity log says why.
--
-- payment_refunds holds the refunds made through Paystack before this. Those
-- payments are marked 'reversed'; no new rows are added.

CREATE TABLE give_backs (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id           uuid NOT NULL,
  payment_id          uuid NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  method              text NOT NULL CHECK (method IN ('cash', 'mobile_money', 'bank_transfer', 'cheque', 'other')),
  given_on            date NOT NULL,
  reason              text NOT NULL CHECK (btrim(reason) <> ''),
  recorded_by_user_id uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  version             bigint NOT NULL DEFAULT 1,
  change_seq          bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, recorded_by_user_id) REFERENCES users (school_id, id)
);
CREATE INDEX give_backs_payment_idx ON give_backs (payment_id) WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('give_backs');

-- How much of each payment the school still has: 0 once all of it was given back.
CREATE VIEW payments_kept WITH (security_invoker = true) AS
SELECT
  p.id AS payment_id,
  p.school_id,
  p.student_id,
  p.invoice_id,
  p.amount_minor - coalesce(g.given_minor, 0) AS kept_minor
FROM payments p
LEFT JOIN (
  SELECT payment_id, sum(amount_minor) AS given_minor
  FROM give_backs WHERE deleted_at IS NULL GROUP BY payment_id
) g ON g.payment_id = p.id
WHERE p.status = 'success' AND p.deleted_at IS NULL;

-- Paid on a bill = what the school still has of the payments on it, less the
-- credit that went from it to other bills, plus the credit used on it.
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
    SELECT invoice_id, kept_minor AS amount_minor FROM payments_kept WHERE invoice_id IS NOT NULL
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
  DELETE FROM give_backs             WHERE school_id = p_school;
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

DROP VIEW payments_kept;
DROP TABLE give_backs;
