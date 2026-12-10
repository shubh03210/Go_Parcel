-- Database roles and extensions (P1-05; architecture §10.6; platform spec §2.1).
-- Run once per environment by an administrator (Supabase: `postgres`; local image: `postgres` too) through
-- scripts/db-bootstrap.ts, which sets the three passwords as session settings first. Safe to re-run: it creates
-- what is missing and resets the passwords to the given values.
--
--   owner      DDL only: migrations, the config seed, the pg-boss schema. Never used at runtime.
--   api_rw     runtime role of the API (DML through grants written by each migration).
--   worker_rw  runtime role of the worker (same, plus pg-boss and the purge/partition rights).

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('owner', current_setting('goparcel.owner_password')),
      ('api_rw', current_setting('goparcel.api_password')),
      ('worker_rw', current_setting('goparcel.worker_password'))
    ) AS t(role_name, pw)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role_name) THEN
      EXECUTE format('CREATE ROLE %I LOGIN NOINHERIT PASSWORD %L', r.role_name, r.pw);
    ELSE
      EXECUTE format('ALTER ROLE %I LOGIN NOINHERIT PASSWORD %L', r.role_name, r.pw);
    END IF;
  END LOOP;

  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO owner', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO api_rw, worker_rw', current_database());

  -- The administrator may act as `owner` (SET only, no inherited rights) so it can create owner's schemas.
  EXECUTE format('GRANT owner TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END;
$$;

-- Schemas exist before the first migration: Prisma's migrate engine fails on Supabase images when it has to
-- create the schema itself ("permission denied for schema extensions", found in P1-05).
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION owner;
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION owner;

-- Unqualified names resolve to the application schema first (Prisma always qualifies them).
ALTER ROLE owner SET search_path = app, extensions;
ALTER ROLE api_rw SET search_path = app, extensions;
ALTER ROLE worker_rw SET search_path = app, pgboss, extensions;

-- Extensions need an administrator on Supabase; the first migration repeats them with IF NOT EXISTS.
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO owner, api_rw, worker_rw;
