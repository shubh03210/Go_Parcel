-- Foundation (P1-05; architecture §10.6, §11.5; schema §0, §12; docs/approved/modules/platform.md §2).
-- Runs as `owner`. The roles themselves are created once per environment by scripts/db-bootstrap.ts, which also
-- installs the extensions (it needs an administrator); the IF NOT EXISTS statements below document them and
-- are no-ops once installed.

CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Application schema: owned by `owner`; runtime roles may use it but never create objects in it.
CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO api_rw, worker_rw;

-- pg-boss schema: installed by CD with `owner` (spike report §3); only the worker uses it (architecture §7.6).
CREATE SCHEMA IF NOT EXISTS pgboss;
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE ON SCHEMA pgboss TO worker_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO worker_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT USAGE, SELECT ON SEQUENCES TO worker_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT EXECUTE ON FUNCTIONS TO worker_rw;

-- Functions in `app` are not executable by default; each one is granted explicitly.
ALTER DEFAULT PRIVILEGES IN SCHEMA app REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Shared guard for append-only tables (schema §1.2, platform spec §2.3). Attached to every "append" table.
CREATE FUNCTION app.plt_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END;
$$;
