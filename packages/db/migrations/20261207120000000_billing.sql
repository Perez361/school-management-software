-- Up Migration

-- Schools pay for one period of a plan at a time through Paystack checkout
-- (mobile money, card or bank transfer). Paystack's recurring subscriptions
-- can only charge cards, and most schools pay by mobile money, so instead of
-- a Paystack subscription each successful payment extends the school's
-- paid-until date (subscriptions.current_period_end).
--
-- subscriptions keeps one row per school: the current plan, and the date the
-- trial or the last paid period ends. Access is worked out from that date:
-- full until it, read-only for 14 days after it, then locked (data is kept).

-- Plans can also be bought per term (4 months), matching the school year.
ALTER TABLE plans DROP CONSTRAINT plans_billing_interval_check;
ALTER TABLE plans ADD CONSTRAINT plans_billing_interval_check
  CHECK (billing_interval IN ('monthly', 'quarterly', 'termly', 'biannually', 'annually'));

-- Limits for schools on their free trial. Never offered for purchase.
ALTER TABLE plans ADD COLUMN is_trial boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX plans_one_trial ON plans (is_trial) WHERE is_trial;
INSERT INTO plans (code, name, price_minor, billing_interval, seat_limit, device_limit, student_limit, is_active, is_trial)
VALUES ('trial', 'Free trial', 0, 'monthly', 10, 3, NULL, false, true)
ON CONFLICT (code) DO NOTHING;

-- Schools created before billing start on the trial plan until their trial ends.
INSERT INTO subscriptions (school_id, plan_id, status, current_period_end)
SELECT s.id, p.id, 'trialing', coalesce(s.trial_ends_at, now() + interval '30 days')
FROM schools s
CROSS JOIN plans p
WHERE p.is_trial
  AND s.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM subscriptions x WHERE x.school_id = s.id AND x.deleted_at IS NULL);

-- ── Payments schools make to the platform ───────────────────────────────────
-- A row is created when the admin opens checkout ('pending') and completed
-- when Paystack confirms the payment (webhook, or the app checking).

CREATE TABLE subscription_payments (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id    uuid NOT NULL REFERENCES schools (id),
  plan_id      uuid NOT NULL REFERENCES plans (id),
  reference    text NOT NULL UNIQUE,  -- Paystack transaction reference (we generate it)
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency     char(3) NOT NULL DEFAULT 'GHS',
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'success', 'failed', 'abandoned')),
  channel      text,                  -- mobile_money, card, bank, … (from Paystack)
  paid_at      timestamptz,
  period_start timestamptz,           -- the period this payment paid for
  period_end   timestamptz,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      bigint NOT NULL DEFAULT 1,
  change_seq   bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
);
CREATE INDEX subscription_payments_school_idx ON subscription_payments (school_id, created_at);
SELECT app.setup_tenant_table('subscription_payments');

-- ── Paystack webhook events (platform-wide; only webhook code touches them) ─
-- Paystack resends an event until it gets a 200, so each body is processed once.

CREATE TABLE paystack_events (
  id          text PRIMARY KEY,       -- SHA-256 of the raw request body
  event       text NOT NULL,          -- e.g. 'charge.success'
  reference   text,
  payload     jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE paystack_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE paystack_events FORCE ROW LEVEL SECURITY;
CREATE POLICY bypass_only ON paystack_events
  USING (app.rls_bypassed()) WITH CHECK (app.rls_bypassed());

-- Purging a school also removes its subscription payments.
CREATE OR REPLACE FUNCTION app.purge_school(p_school uuid) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, app
  AS $$
BEGIN
  PERFORM set_config('app.purge_school', 'on', true);

  DELETE FROM sync_operations       WHERE school_id = p_school;
  DELETE FROM payments              WHERE school_id = p_school;
  DELETE FROM invoice_lines         WHERE school_id = p_school;
  DELETE FROM student_invoices      WHERE school_id = p_school;
  DELETE FROM fee_items             WHERE school_id = p_school;
  DELETE FROM attendance            WHERE school_id = p_school;
  DELETE FROM results               WHERE school_id = p_school;
  DELETE FROM ca_score_entries      WHERE school_id = p_school;
  DELETE FROM students              WHERE school_id = p_school;
  DELETE FROM staff                 WHERE school_id = p_school;
  DELETE FROM parents               WHERE school_id = p_school;
  DELETE FROM class_subjects        WHERE school_id = p_school;
  DELETE FROM subjects              WHERE school_id = p_school;
  DELETE FROM classes               WHERE school_id = p_school;
  DELETE FROM terms                 WHERE school_id = p_school;
  DELETE FROM academic_years        WHERE school_id = p_school;
  DELETE FROM subscription_payments WHERE school_id = p_school;
  DELETE FROM subscriptions         WHERE school_id = p_school;
  DELETE FROM audit_log             WHERE school_id = p_school;
  DELETE FROM refresh_tokens        WHERE user_id IN (SELECT id FROM users WHERE school_id = p_school);
  DELETE FROM devices               WHERE school_id = p_school;
  DELETE FROM users                 WHERE school_id = p_school;
  DELETE FROM school_counters       WHERE school_id = p_school;
  DELETE FROM schools               WHERE id = p_school;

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

DROP TABLE paystack_events;
DROP TABLE subscription_payments;
DELETE FROM subscriptions WHERE plan_id IN (SELECT id FROM plans WHERE is_trial);
DELETE FROM plans WHERE is_trial;
DROP INDEX plans_one_trial;
ALTER TABLE plans DROP COLUMN is_trial;
UPDATE plans SET billing_interval = 'quarterly' WHERE billing_interval = 'termly';
ALTER TABLE plans DROP CONSTRAINT plans_billing_interval_check;
ALTER TABLE plans ADD CONSTRAINT plans_billing_interval_check
  CHECK (billing_interval IN ('monthly', 'quarterly', 'biannually', 'annually'));
