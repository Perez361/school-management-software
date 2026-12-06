-- Up Migration

-- Fees replace the old single Payment table, which mixed what was owed and what
-- was paid in one row. Now: fee items → invoices (what is owed) → payments
-- (what was paid). Balances are calculated, never stored, so they can't drift.
-- All money is in minor units (pesewas): GHS 1,500.00 is stored as 150000.

CREATE TABLE fee_items (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id    uuid NOT NULL,
  term_id      uuid NOT NULL,
  class_id     uuid,  -- null = applies to every class
  name         text NOT NULL CHECK (btrim(name) <> ''),  -- 'Tuition', 'PTA', 'Feeding' …
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      bigint NOT NULL DEFAULT 1,
  change_seq   bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id)
);
CREATE INDEX fee_items_term_idx ON fee_items (school_id, term_id) WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('fee_items');

CREATE TABLE student_invoices (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL,
  student_id uuid NOT NULL,
  term_id    uuid NOT NULL,
  invoice_no text NOT NULL,
  status     text NOT NULL DEFAULT 'issued' CHECK (status IN ('draft', 'issued', 'void')),
  issued_at  timestamptz,
  due_on     date,
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id)
);
CREATE UNIQUE INDEX student_invoices_no_unique ON student_invoices (school_id, invoice_no);
CREATE INDEX student_invoices_student_idx ON student_invoices (school_id, student_id, term_id)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('student_invoices');

CREATE TABLE invoice_lines (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id    uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  fee_item_id  uuid,
  description  text NOT NULL CHECK (btrim(description) <> ''),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      bigint NOT NULL DEFAULT 1,
  change_seq   bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, invoice_id) REFERENCES student_invoices (school_id, id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, fee_item_id) REFERENCES fee_items (school_id, id)
);
CREATE INDEX invoice_lines_invoice_idx ON invoice_lines (invoice_id) WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('invoice_lines');

CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id           uuid NOT NULL,
  student_id          uuid NOT NULL,
  invoice_id          uuid,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  currency            char(3) NOT NULL DEFAULT 'GHS',
  method              text NOT NULL
                      CHECK (method IN ('cash', 'mobile_money', 'card', 'bank_transfer', 'cheque', 'other')),
  status              text NOT NULL DEFAULT 'success'
                      CHECK (status IN ('pending', 'success', 'failed', 'reversed')),
  -- Cash recorded on a desktop while offline: receipt is provisional until synced.
  is_provisional      boolean NOT NULL DEFAULT false,
  receipt_no          text,
  paystack_reference  text UNIQUE,
  recorded_by_user_id uuid,
  paid_at             timestamptz NOT NULL DEFAULT now(),
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  version             bigint NOT NULL DEFAULT 1,
  change_seq          bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, invoice_id) REFERENCES student_invoices (school_id, id),
  FOREIGN KEY (school_id, recorded_by_user_id) REFERENCES users (school_id, id),
  CHECK (method IN ('mobile_money', 'card') OR paystack_reference IS NULL)
);
CREATE UNIQUE INDEX payments_receipt_unique ON payments (school_id, receipt_no)
  WHERE receipt_no IS NOT NULL;
CREATE INDEX payments_student_idx ON payments (school_id, student_id) WHERE deleted_at IS NULL;
CREATE INDEX payments_invoice_idx ON payments (invoice_id) WHERE invoice_id IS NOT NULL;
SELECT app.setup_tenant_table('payments');

-- Balance per invoice. security_invoker makes the view apply the caller's
-- row-level security, so it only ever shows the current school's invoices.
CREATE VIEW invoice_balances WITH (security_invoker = true) AS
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

-- Down Migration

DROP VIEW invoice_balances;
DROP TABLE payments;
DROP TABLE invoice_lines;
DROP TABLE student_invoices;
DROP TABLE fee_items;
