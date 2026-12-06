-- Up Migration

-- Shared building blocks used by every table in later migrations.
--
-- Rules every school-owned ("tenant") table follows:
--   id          uuid, generated with uuidv7() (time-ordered; clients may also
--               generate their own for records created offline)
--   school_id   the owning school; enforced by row-level security
--   version     bumped on every update (conflict detection for sync)
--   change_seq  from one global sequence, set on every insert/update; sync
--               pulls "everything with change_seq > my cursor" (never trusts
--               device clocks)
--   deleted_at  soft delete, so deletions reach other devices through sync

CREATE SCHEMA app;

CREATE SEQUENCE app.change_seq AS bigint;

-- ── Request context ─────────────────────────────────────────────────────────
-- The API sets these per transaction:
--   SET LOCAL app.school_id = '<uuid>'   -- normal requests
--   SET LOCAL app.bypass_rls = 'on'      -- login, webhooks, platform owner,
--                                        -- background jobs, migrations/seed
-- With neither set, school tables return no rows.

CREATE FUNCTION app.current_school_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.school_id', true), '')::uuid $$;

CREATE FUNCTION app.rls_bypassed() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.bypass_rls', true), '') = 'on' $$;

-- ── Row bookkeeping ─────────────────────────────────────────────────────────

CREATE FUNCTION app.touch_row() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.version    := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  NEW.change_seq := nextval('app.change_seq');
  RETURN NEW;
END
$$;

CREATE FUNCTION app.forbid_school_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.school_id IS DISTINCT FROM OLD.school_id THEN
    RAISE EXCEPTION 'school_id cannot be changed (table %, id %)', TG_TABLE_NAME, OLD.id;
  END IF;
  RETURN NEW;
END
$$;

-- Attaches the standard triggers, row-level security policy and sync index to
-- a school-owned table. Call it right after CREATE TABLE.
CREATE FUNCTION app.setup_tenant_table(tbl regclass) RETURNS void
  LANGUAGE plpgsql
  AS $$
DECLARE
  short_name text := split_part(tbl::text, '.', 2);
BEGIN
  IF short_name = '' THEN short_name := tbl::text; END IF;

  EXECUTE format(
    'CREATE TRIGGER touch_row BEFORE INSERT OR UPDATE ON %s
       FOR EACH ROW EXECUTE FUNCTION app.touch_row()', tbl);
  EXECUTE format(
    'CREATE TRIGGER forbid_school_change BEFORE UPDATE OF school_id ON %s
       FOR EACH ROW EXECUTE FUNCTION app.forbid_school_change()', tbl);

  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  -- FORCE: the policy also applies to the table owner (the role the API and
  -- migrations connect as), not only to other roles.
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s
       USING (app.rls_bypassed() OR school_id = app.current_school_id())
       WITH CHECK (app.rls_bypassed() OR school_id = app.current_school_id())', tbl);

  EXECUTE format(
    'CREATE INDEX %I ON %s (school_id, change_seq)', short_name || '_sync_idx', tbl);
END
$$;

-- Down Migration

DROP SCHEMA app CASCADE;
