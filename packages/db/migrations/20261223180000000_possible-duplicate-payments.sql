-- Up Migration

-- A payment that waited on a computer and looks like one already recorded
-- (same pupil, same amount, same day): perhaps two people entered the same
-- money. It is always saved; this points at the other payment until someone
-- says they are different (then it is cleared) or reverses one of them.

ALTER TABLE payments ADD COLUMN possible_duplicate_of uuid;
ALTER TABLE payments ADD CONSTRAINT payments_possible_duplicate_fkey
  FOREIGN KEY (school_id, possible_duplicate_of) REFERENCES payments (school_id, id);
CREATE INDEX payments_possible_duplicate_idx ON payments (school_id, possible_duplicate_of)
  WHERE possible_duplicate_of IS NOT NULL;

-- Down Migration

ALTER TABLE payments DROP COLUMN possible_duplicate_of;
