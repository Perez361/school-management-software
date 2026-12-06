-- Up Migration

-- Neon's owner role (neondb_owner) has BYPASSRLS, so row-level security never
-- applies to it, even with FORCE ROW LEVEL SECURITY. The app therefore runs
-- every transaction as `sms_app`, a role without that privilege:
--
--   BEGIN; SET LOCAL ROLE sms_app; SET LOCAL app.school_id = '…'; …; COMMIT;
--
-- packages/db does this for every query (withSchool / withBypass), so the
-- connection string can stay the owner's while the rules still apply.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'sms_app') THEN
    CREATE ROLE sms_app NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- Let the connecting role switch to sms_app (SET), without inheriting its rights.
GRANT sms_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;

GRANT USAGE ON SCHEMA public, app TO sms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sms_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO sms_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO sms_app;

-- The migration log is not the app's business.
REVOKE ALL ON pgmigrations FROM sms_app;
-- The audit log can be added to, never changed (the trigger also blocks this).
REVOKE UPDATE, DELETE ON audit_log FROM sms_app;

-- Tables, sequences and functions created by later migrations get the same rights.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT USAGE, SELECT ON SEQUENCES TO sms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT EXECUTE ON FUNCTIONS TO sms_app;

-- Down Migration

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM sms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA app REVOKE USAGE, SELECT ON SEQUENCES FROM sms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA app REVOKE EXECUTE ON FUNCTIONS FROM sms_app;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sms_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM sms_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM sms_app;
REVOKE ALL ON SCHEMA public, app FROM sms_app;
REVOKE sms_app FROM CURRENT_USER;
DROP ROLE sms_app;
