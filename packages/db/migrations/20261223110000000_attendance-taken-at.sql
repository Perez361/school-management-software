-- Up Migration

-- When each mark in the register was taken, by the desktop's clock (corrected
-- to the server's). A register taken offline can arrive after a later one from
-- another computer; the one taken later is kept, whichever arrives first.
-- updated_at can't say this: it is when the server saved the row.

ALTER TABLE attendance ADD COLUMN taken_at timestamptz NOT NULL DEFAULT now();

-- Marks already saved: the best known time is when they were last saved. The
-- bookkeeping trigger is off so this doesn't count as a change to every row.
SELECT set_config('app.bypass_rls', 'on', true);
ALTER TABLE attendance DISABLE TRIGGER touch_row;
UPDATE attendance SET taken_at = updated_at;
ALTER TABLE attendance ENABLE TRIGGER touch_row;
SELECT set_config('app.bypass_rls', 'off', true);

-- Down Migration

ALTER TABLE attendance DROP COLUMN taken_at;
