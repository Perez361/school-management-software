-- Up Migration
-- Phase 6: parents pay school fees online through Paystack.
--
-- Each school has one payout account: the bank account or mobile money wallet
-- Paystack settles its fees to, set up as a Paystack subaccount (D12). An
-- online payment is a fee_checkout until Paystack confirms it; then it becomes
-- an ordinary row in payments, with a receipt number like cash.

-- Paystack can settle a payment's channel as a bank transfer too.
ALTER TABLE payments DROP CONSTRAINT payments_check;
ALTER TABLE payments ADD CONSTRAINT payments_paystack_method_check
  CHECK (method IN ('mobile_money', 'card', 'bank_transfer') OR paystack_reference IS NULL);

CREATE TABLE school_payout_accounts (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id         uuid NOT NULL REFERENCES schools (id),
  kind              text NOT NULL CHECK (kind IN ('bank', 'mobile_money')),
  bank_code         text NOT NULL,          -- Paystack's settlement bank / MoMo provider code
  bank_name         text NOT NULL,
  account_number    text NOT NULL,
  account_name      text NOT NULL,
  subaccount_code   text UNIQUE,            -- ACCT_… once Paystack has created it
  percentage_charge numeric(5, 2) NOT NULL, -- the platform's share, as set on the subaccount
  is_active         boolean NOT NULL DEFAULT true,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  version           bigint NOT NULL DEFAULT 1,
  change_seq        bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, updated_by) REFERENCES users (school_id, id)
);
CREATE UNIQUE INDEX school_payout_accounts_one_per_school ON school_payout_accounts (school_id)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('school_payout_accounts');

CREATE TABLE fee_checkouts (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id        uuid NOT NULL REFERENCES schools (id),
  invoice_id       uuid NOT NULL,
  student_id       uuid NOT NULL,
  reference        text NOT NULL UNIQUE,   -- Paystack transaction reference (we generate it)
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),      -- goes off the invoice
  fee_minor        bigint NOT NULL CHECK (fee_minor >= 0),        -- Paystack's fee, paid by the parent (D14)
  commission_minor bigint NOT NULL CHECK (commission_minor >= 0), -- the platform's 1.5% (D13)
  charged_minor    bigint NOT NULL CHECK (charged_minor > 0),     -- what the parent pays
  currency         char(3) NOT NULL DEFAULT 'GHS',
  subaccount_code  text NOT NULL,
  payer_email      text NOT NULL,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'success', 'failed', 'abandoned')),
  channel          text,
  paid_at          timestamptz,
  payment_id       uuid,                   -- the payments row made when Paystack confirms it
  started_by       uuid,                   -- the staff member (or, later, parent) who started it
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  version          bigint NOT NULL DEFAULT 1,
  change_seq       bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, invoice_id) REFERENCES student_invoices (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  CHECK (charged_minor = amount_minor + fee_minor)
);
CREATE INDEX fee_checkouts_invoice_idx ON fee_checkouts (invoice_id);
CREATE INDEX fee_checkouts_pending_idx ON fee_checkouts (created_at) WHERE status = 'pending';
SELECT app.setup_tenant_table('fee_checkouts');

CREATE TABLE payment_refunds (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id          uuid NOT NULL REFERENCES schools (id),
  payment_id         uuid NOT NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  reason             text NOT NULL,
  paystack_refund_id text,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  requested_by       uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  version            bigint NOT NULL DEFAULT 1,
  change_seq         bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, requested_by) REFERENCES users (school_id, id)
);
CREATE UNIQUE INDEX payment_refunds_one_per_payment ON payment_refunds (payment_id)
  WHERE status <> 'failed';
SELECT app.setup_tenant_table('payment_refunds');

-- One row per school per day the reconciliation ran: what it compared with
-- Paystack, what it fixed, and what needs a person to look at.
CREATE TABLE fee_reconciliations (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id   uuid NOT NULL REFERENCES schools (id),
  day         date NOT NULL,
  checked     integer NOT NULL DEFAULT 0,
  matched     integer NOT NULL DEFAULT 0,
  fixed       integer NOT NULL DEFAULT 0,
  problems    jsonb NOT NULL DEFAULT '[]',
  ran_at      timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  version     bigint NOT NULL DEFAULT 1,
  change_seq  bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, day)
);
SELECT app.setup_tenant_table('fee_reconciliations');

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

-- Down Migration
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

DROP TABLE fee_reconciliations;
DROP TABLE payment_refunds;
DROP TABLE fee_checkouts;
DROP TABLE school_payout_accounts;
ALTER TABLE payments DROP CONSTRAINT payments_paystack_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_check
  CHECK (method IN ('mobile_money', 'card') OR paystack_reference IS NULL);
