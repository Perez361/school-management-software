-- Up Migration

-- When a pupil left the school, and a note about it. The status already says
-- how: graduated, transferred or withdrawn. Pupils who graduated before this
-- have no day. Someone at the school has neither: bringing a pupil back clears
-- them (the activity log keeps what they were).
ALTER TABLE students
  ADD COLUMN left_on date,
  ADD COLUMN leaving_note text,
  ADD CONSTRAINT students_leaving_only_when_left
    CHECK (status <> 'active' OR (left_on IS NULL AND leaving_note IS NULL));

-- Down Migration

ALTER TABLE students
  DROP CONSTRAINT students_leaving_only_when_left,
  DROP COLUMN leaving_note,
  DROP COLUMN left_on;
