-- Up Migration

-- Every table here belongs to one school. References between school tables use
-- (school_id, id) pairs, so a row can never point at another school's row.

-- ── Academic calendar ───────────────────────────────────────────────────────
-- Replaces the free-text term/year columns on every row in the old app.

CREATE TABLE academic_years (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL REFERENCES schools (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),  -- e.g. '2025/2026'
  starts_on  date,
  ends_on    date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on > starts_on)
);
CREATE UNIQUE INDEX academic_years_name_unique ON academic_years (school_id, name)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('academic_years');

CREATE TABLE terms (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id        uuid NOT NULL,
  academic_year_id uuid NOT NULL,
  name             text NOT NULL CHECK (btrim(name) <> ''),  -- e.g. 'Term 1'
  sequence         smallint NOT NULL CHECK (sequence BETWEEN 1 AND 4),
  starts_on        date,
  ends_on          date,
  is_current       boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  version          bigint NOT NULL DEFAULT 1,
  change_seq       bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on > starts_on)
);
CREATE UNIQUE INDEX terms_sequence_unique ON terms (academic_year_id, sequence)
  WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX terms_one_current ON terms (school_id)
  WHERE is_current AND deleted_at IS NULL;
SELECT app.setup_tenant_table('terms');

-- ── Classes and subjects ────────────────────────────────────────────────────

CREATE TABLE classes (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL REFERENCES schools (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  level      text NOT NULL,
  section    text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id)
);
CREATE UNIQUE INDEX classes_name_unique ON classes (school_id, lower(name))
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('classes');

CREATE TABLE subjects (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL REFERENCES schools (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  code       text NOT NULL CHECK (btrim(code) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id)
);
CREATE UNIQUE INDEX subjects_name_unique ON subjects (school_id, lower(name))
  WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX subjects_code_unique ON subjects (school_id, upper(code))
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('subjects');

CREATE TABLE class_subjects (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL,
  class_id   uuid NOT NULL,
  subject_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id)
);
CREATE UNIQUE INDEX class_subjects_unique ON class_subjects (class_id, subject_id)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('class_subjects');

-- ── People ──────────────────────────────────────────────────────────────────

CREATE TABLE parents (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL REFERENCES schools (id),
  -- Linked parent-app account (users.role = 'parent'); null until the parent signs up.
  user_id    uuid REFERENCES users (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  phone      text NOT NULL,
  email      text,
  address    text,
  photo_url  text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id)
);
CREATE INDEX parents_phone_idx ON parents (school_id, phone);
CREATE INDEX parents_user_idx ON parents (user_id) WHERE user_id IS NOT NULL;
SELECT app.setup_tenant_table('parents');

CREATE TABLE staff (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id        uuid NOT NULL,
  -- Login account, if this staff member can sign in (counts as a seat).
  user_id          uuid,
  staff_no         text NOT NULL CHECK (btrim(staff_no) <> ''),  -- e.g. 'T001'
  name             text NOT NULL CHECK (btrim(name) <> ''),
  job_title        text NOT NULL,  -- free text, e.g. 'Teacher', 'Bursar'
  phone            text,
  email            text,
  subject          text,           -- main subject taught (free text, as today)
  class_id         uuid,           -- class teacher of
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  version          bigint NOT NULL DEFAULT 1,
  change_seq       bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id) ON DELETE SET NULL (class_id)
);
CREATE UNIQUE INDEX staff_no_unique ON staff (school_id, upper(staff_no))
  WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX staff_user_unique ON staff (user_id)
  WHERE user_id IS NOT NULL AND deleted_at IS NULL;
SELECT app.setup_tenant_table('staff');

CREATE TABLE students (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id     uuid NOT NULL,
  student_no    text NOT NULL CHECK (btrim(student_no) <> ''),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  gender        text NOT NULL CHECK (gender IN ('male', 'female')),
  date_of_birth date NOT NULL,
  phone         text,
  address       text,
  photo_url     text,
  class_id      uuid NOT NULL,
  parent_id     uuid,
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'graduated', 'transferred', 'withdrawn')),
  admitted_on   date NOT NULL DEFAULT current_date,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  version       bigint NOT NULL DEFAULT 1,
  change_seq    bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, parent_id) REFERENCES parents (school_id, id) ON DELETE SET NULL (parent_id)
);
CREATE UNIQUE INDEX students_no_unique ON students (school_id, upper(student_no))
  WHERE deleted_at IS NULL;
CREATE INDEX students_class_idx ON students (school_id, class_id) WHERE deleted_at IS NULL;
CREATE INDEX students_parent_idx ON students (school_id, parent_id) WHERE parent_id IS NOT NULL;
SELECT app.setup_tenant_table('students');

-- ── Assessment ──────────────────────────────────────────────────────────────

-- Individual continuous-assessment scores (class exercise, homework, test …).
-- The CA total per subject is calculated from these, as the old app did.
CREATE TABLE ca_score_entries (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id       uuid NOT NULL,
  student_id      uuid NOT NULL,
  subject_id      uuid NOT NULL,
  term_id         uuid NOT NULL,
  assessment_type text NOT NULL CHECK (btrim(assessment_type) <> ''),
  score           numeric(6,2) NOT NULL CHECK (score >= 0),
  max_score       numeric(6,2) NOT NULL CHECK (max_score > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  version         bigint NOT NULL DEFAULT 1,
  change_seq      bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  CHECK (score <= max_score),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id)
);
CREATE INDEX ca_score_entries_lookup ON ca_score_entries (school_id, term_id, subject_id, student_id)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('ca_score_entries');

CREATE TABLE results (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL,
  student_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  term_id    uuid NOT NULL,
  -- Class at the time of the result, so reports stay correct after promotion.
  class_id   uuid NOT NULL,
  ca         numeric(5,2) NOT NULL CHECK (ca BETWEEN 0 AND 100),
  exam       numeric(5,2) NOT NULL CHECK (exam BETWEEN 0 AND 100),
  total      numeric(5,2) NOT NULL CHECK (total BETWEEN 0 AND 100),
  grade      text NOT NULL,
  remark     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id)
);
CREATE UNIQUE INDEX results_unique ON results (student_id, subject_id, term_id)
  WHERE deleted_at IS NULL;
CREATE INDEX results_class_term_idx ON results (school_id, class_id, term_id)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('results');

-- ── Attendance ──────────────────────────────────────────────────────────────

CREATE TABLE attendance (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  school_id  uuid NOT NULL,
  student_id uuid NOT NULL,
  class_id   uuid NOT NULL,
  term_id    uuid NOT NULL,
  date       date NOT NULL,
  status     text NOT NULL DEFAULT 'present'
             CHECK (status IN ('present', 'absent', 'late', 'excused')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version    bigint NOT NULL DEFAULT 1,
  change_seq bigint NOT NULL DEFAULT nextval('app.change_seq'),
  UNIQUE (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, term_id) REFERENCES terms (school_id, id)
);
CREATE UNIQUE INDEX attendance_unique ON attendance (student_id, date)
  WHERE deleted_at IS NULL;
CREATE INDEX attendance_class_date_idx ON attendance (school_id, class_id, date)
  WHERE deleted_at IS NULL;
SELECT app.setup_tenant_table('attendance');

-- Down Migration

DROP TABLE attendance;
DROP TABLE results;
DROP TABLE ca_score_entries;
DROP TABLE students;
DROP TABLE staff;
DROP TABLE parents;
DROP TABLE class_subjects;
DROP TABLE subjects;
DROP TABLE classes;
DROP TABLE terms;
DROP TABLE academic_years;
