-- Spike roles, mirroring architecture §10.6: an owner for DDL, least-privilege runtime roles.
-- Local-only passwords.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'spike_owner') THEN
    CREATE ROLE spike_owner LOGIN PASSWORD 'owner-local-only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'api_rw') THEN
    CREATE ROLE api_rw LOGIN PASSWORD 'api-local-only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'worker_rw') THEN
    CREATE ROLE worker_rw LOGIN PASSWORD 'worker-local-only';
  END IF;
END $$;

GRANT CREATE, CONNECT ON DATABASE postgres TO spike_owner;
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION spike_owner;
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION spike_owner;
GRANT USAGE ON SCHEMA app TO api_rw, worker_rw;
GRANT USAGE ON SCHEMA pgboss TO worker_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE spike_owner IN SCHEMA app
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO api_rw, worker_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE spike_owner IN SCHEMA pgboss
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO worker_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE spike_owner IN SCHEMA pgboss
  GRANT USAGE, SELECT ON SEQUENCES TO worker_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE spike_owner IN SCHEMA pgboss
  GRANT EXECUTE ON FUNCTIONS TO worker_rw;
ALTER ROLE spike_owner SET search_path = app; ALTER ROLE api_rw SET search_path = app; ALTER ROLE worker_rw SET search_path = app;
