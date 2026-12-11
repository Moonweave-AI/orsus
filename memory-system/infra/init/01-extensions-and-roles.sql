-- Bootstrap required PostgreSQL extensions, dedicated schema, and least-privilege roles.
-- Per specification Section 22.5:
--   1. Migration owner role (`memory_migrator`) owns the `memory` schema and runs DDL.
--   2. Application role (`memory_app`) is NOT a table owner and has NOBYPASSRLS, so
--      FORCE ROW LEVEL SECURITY is always enforced and connection-pool transactions
--      must bind `SET LOCAL app.tenant_id` / `SET LOCAL app.scope_set`.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_search;
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memory_migrator') THEN
    CREATE ROLE memory_migrator
      LOGIN
      PASSWORD 'memory_migrator_dev'
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memory_app') THEN
    CREATE ROLE memory_app
      LOGIN
      PASSWORD 'memory_app_dev'
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memory_readonly') THEN
    CREATE ROLE memory_readonly
      LOGIN
      PASSWORD 'memory_readonly_dev'
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS memory AUTHORIZATION memory_migrator;

GRANT USAGE ON SCHEMA public TO memory_migrator, memory_app, memory_readonly;
GRANT USAGE ON SCHEMA memory TO memory_app, memory_readonly;
GRANT ALL ON SCHEMA memory TO memory_migrator;

ALTER ROLE memory_migrator SET search_path = memory, public;
ALTER ROLE memory_app SET search_path = memory, public;
ALTER ROLE memory_readonly SET search_path = memory, public;
ALTER ROLE memory_migrator SET timezone = 'UTC';
ALTER ROLE memory_app SET timezone = 'UTC';
ALTER ROLE memory_readonly SET timezone = 'UTC';

-- Default privileges for objects created by memory_migrator inside schema memory.
ALTER DEFAULT PRIVILEGES FOR ROLE memory_migrator IN SCHEMA memory
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO memory_app;
ALTER DEFAULT PRIVILEGES FOR ROLE memory_migrator IN SCHEMA memory
  GRANT USAGE, SELECT ON SEQUENCES TO memory_app;
ALTER DEFAULT PRIVILEGES FOR ROLE memory_migrator IN SCHEMA memory
  GRANT SELECT ON TABLES TO memory_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE memory_migrator IN SCHEMA memory
  GRANT EXECUTE ON FUNCTIONS TO memory_app, memory_readonly;

-- Helper functions used by RLS policies. Evaluated strictly against transaction-local
-- `SET LOCAL app.tenant_id` / `SET LOCAL app.scope_set` settings.
CREATE OR REPLACE FUNCTION memory.current_tenant_id()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')
$$;

CREATE OR REPLACE FUNCTION memory.current_scope_set()
RETURNS text[]
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN NULLIF(current_setting('app.scope_set', true), '') IS NULL THEN NULL::text[]
    ELSE string_to_array(current_setting('app.scope_set', true), ',')
  END
$$;

CREATE OR REPLACE FUNCTION memory.scope_allowed(row_scope text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN memory.current_scope_set() IS NULL THEN true
    ELSE row_scope = ANY(memory.current_scope_set())
  END
$$;

ALTER FUNCTION memory.current_tenant_id() OWNER TO memory_migrator;
ALTER FUNCTION memory.current_scope_set() OWNER TO memory_migrator;
ALTER FUNCTION memory.scope_allowed(text) OWNER TO memory_migrator;

GRANT EXECUTE ON FUNCTION memory.current_tenant_id() TO memory_app, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.current_scope_set() TO memory_app, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.scope_allowed(text) TO memory_app, memory_readonly;
