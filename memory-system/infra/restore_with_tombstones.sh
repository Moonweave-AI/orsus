#!/usr/bin/env bash
set -euo pipefail

# Restore a PostgreSQL memory database backup AND replay an external tombstone ledger
# plus rebuild projections BEFORE lifting read barriers so previously deleted memories
# can never resurrect (Specification Sections 18.4, 22.4, 26.4).
#
# Usage:
#   ./restore_with_tombstones.sh <dump_file> <tombstone_jsonl_file> [target_db]

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <dump_file> <tombstone_jsonl_file> [target_db]" >&2
  exit 1
fi

DUMP_FILE="$1"
TOMBSTONE_FILE="$2"
TARGET_DB="${3:-${POSTGRES_DB:-agent_memory}}"
PG_PORT="${MEMORY_PG_PORT:-5439}"
if [[ -n "${MEMORY_PG_CONTAINER:-}" ]]; then
  CONTAINER_NAME="${MEMORY_PG_CONTAINER}"
elif docker inspect orsus-memory-pg >/dev/null 2>&1; then
  CONTAINER_NAME="orsus-memory-pg"
else
  DETECTED_CONTAINER="$(docker ps --filter "publish=${PG_PORT}" --format '{{.Names}}' | head -n 1 || true)"
  CONTAINER_NAME="${DETECTED_CONTAINER:-orsus-memory-pg}"
fi
PG_USER="${POSTGRES_USER:-postgres}"

if [[ ! -f "${DUMP_FILE}" ]]; then
  echo "[restore] Error: dump file not found: ${DUMP_FILE}" >&2
  exit 1
fi
if [[ ! -f "${TOMBSTONE_FILE}" ]]; then
  echo "[restore] Error: tombstone file not found: ${TOMBSTONE_FILE}" >&2
  exit 1
fi

echo "[restore] Ensuring target database '${TARGET_DB}' exists with required extensions and roles..."
docker exec -i "${CONTAINER_NAME}" psql -U "${PG_USER}" -d postgres -v ON_ERROR_STOP=1 <<SQL
SELECT format('CREATE DATABASE %I', '${TARGET_DB}')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${TARGET_DB}') \gexec
SQL

# The init script rewrites cluster-wide role settings; concurrent runs fail with "tuple concurrently updated".
docker exec -i "${CONTAINER_NAME}" flock /tmp/orsus-memory-init.lock psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 \
  < "$(cd "$(dirname "$0")" && pwd)/init/01-extensions-and-roles.sql"

echo "[restore] Restoring schema 'memory' into '${TARGET_DB}' from '${DUMP_FILE}'..."
docker exec "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 \
  -c "DROP SCHEMA IF EXISTS memory CASCADE; CREATE SCHEMA memory AUTHORIZATION memory_migrator; GRANT USAGE ON SCHEMA memory TO memory_app, memory_readonly; GRANT ALL ON SCHEMA memory TO memory_migrator;"

docker exec -i "${CONTAINER_NAME}" pg_restore \
  -U "${PG_USER}" \
  -d "${TARGET_DB}" \
  --schema=memory \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  < "${DUMP_FILE}"

echo "[restore] Restoring table ownership to memory_migrator and grants to memory_app/memory_readonly..."
docker exec -i "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'memory' LOOP
    EXECUTE format('ALTER TABLE memory.%I OWNER TO memory_migrator', r.tablename);
    EXECUTE format('REVOKE ALL ON TABLE memory.%I FROM memory_app, memory_readonly', r.tablename);
    EXECUTE format('GRANT %s ON TABLE memory.%I TO memory_app',
      CASE r.tablename
        WHEN 'schema_migrations' THEN 'SELECT'
        WHEN 'context_pack_receipts' THEN 'SELECT, INSERT'
        WHEN 'retain_action_receipts' THEN 'SELECT, INSERT, DELETE'
        WHEN 'retain_window_source_receipts' THEN 'SELECT, INSERT, DELETE'
        WHEN 'fact_closure_witnesses' THEN 'SELECT, INSERT, DELETE'
        WHEN 'trajectory_preconditions' THEN 'SELECT, INSERT, DELETE'
        ELSE 'SELECT, INSERT, UPDATE, DELETE'
      END,
      r.tablename);
    EXECUTE format('GRANT SELECT ON TABLE memory.%I TO memory_readonly', r.tablename);
  END LOOP;
  FOR r IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'memory' LOOP
    EXECUTE format('ALTER SEQUENCE memory.%I OWNER TO memory_migrator', r.sequencename);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE memory.%I TO memory_app', r.sequencename);
  END LOOP;
  FOR r IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'memory'
  LOOP
    EXECUTE format('ALTER FUNCTION memory.%I(%s) OWNER TO memory_migrator', r.proname, r.args);
    EXECUTE format('REVOKE ALL ON FUNCTION memory.%I(%s) FROM PUBLIC, memory_app, memory_readonly', r.proname, r.args);
    EXECUTE format('GRANT EXECUTE ON FUNCTION memory.%I(%s) TO %s', r.proname, r.args,
      CASE WHEN r.proname IN ('revoke_fact_closure_versions', 'guard_fact_projection', 'sync_fact_closure_witnesses',
        'set_fact_assertion_group_marker', 'affected_grouped_fact_assertions',
        'unsupported_grouped_fact_assertions', 'prune_grouped_fact_assertions',
        'purge_trajectory_preconditions', 'check_trajectory_preconditions',
        'materialize_source_passages', 'materialize_source_passages_after_observation') THEN 'memory_app'
           ELSE 'memory_app, memory_readonly' END);
  END LOOP;
END
$$;
SQL

echo "[restore] Setting temporary read barrier and replaying external tombstone ledger..."
{
  cat <<'SQL'
-- Commit the barrier separately so replay failure leaves the database closed to readers.
UPDATE memory.scope_state
SET read_barrier_until = '9999-12-31 23:59:59+00'::timestamptz,
    updated_at = clock_timestamp();

BEGIN;

CREATE TEMP TABLE _incoming_tombstones (doc jsonb NOT NULL) ON COMMIT DROP;
SQL

  python3 -c '
import json, sys, secrets
rows = []
with open(sys.argv[1], "r", encoding="utf-8") as f:
    for line in f:
        line = line.strip()
        if line:
            rows.append(json.loads(line))
chunk_size = 500
for i in range(0, len(rows), chunk_size):
    payload = json.dumps(rows[i:i + chunk_size], ensure_ascii=False)
    tag = "tmb_" + secrets.token_hex(8)
    while f"${tag}$" in payload:
        tag = "tmb_" + secrets.token_hex(8)
    print(f"INSERT INTO _incoming_tombstones (doc) SELECT jsonb_array_elements(${tag}${payload}${tag}$::jsonb);")
' "${TOMBSTONE_FILE}"

  cat <<'SQL'
-- Ensure scope_state control rows exist for scopes created after the backup dump
-- so replaying post-backup tombstones never fails on scope_state foreign keys.
WITH incoming_scopes AS (
  SELECT DISTINCT doc->>'tenant_id' AS tenant_id, doc->>'scope_id' AS scope_id
  FROM _incoming_tombstones
)
INSERT INTO memory.scope_state (
  tenant_id,
  scope_id,
  namespace_kind,
  deletion_epoch,
  read_barrier_until,
  updated_at
)
SELECT
  tenant_id,
  scope_id,
  CASE split_part(scope_id, ':', 1)
    WHEN 'user' THEN 'user'
    WHEN 'project' THEN 'project'
    WHEN 'session' THEN 'session'
    WHEN 'team' THEN 'team'
    WHEN 'agent_private' THEN 'agent_private'
    WHEN 'environment' THEN 'environment'
    ELSE 'project'
  END,
  0,
  '9999-12-31 23:59:59+00'::timestamptz,
  clock_timestamp()
FROM incoming_scopes
ON CONFLICT (tenant_id, scope_id) DO NOTHING;

-- Capture new deletions and newly supplied fences before importing the ledger.
CREATE TEMP TABLE _existing_tombstones (
  tenant_id text,
  scope_id text,
  tombstone_id text,
  target_type text,
  target_id text,
  fences jsonb,
  target_revision bigint
) ON COMMIT DROP;

DO $load_existing_tombstones$
BEGIN
  INSERT INTO _existing_tombstones
  SELECT tenant_id, scope_id, tombstone_id, target_type, target_id,
         COALESCE(to_jsonb(t)->'closure_fences', '[]'::jsonb),
         (to_jsonb(t)->>'target_revision')::bigint
  FROM memory.tombstones t;
  IF to_regclass('memory.layer0_tombstones') IS NOT NULL THEN
    INSERT INTO _existing_tombstones
    SELECT tenant_id, scope_id, tombstone_id, target_type, target_id,
           COALESCE(to_jsonb(lt)->'closure_fences', '[]'::jsonb), NULL::bigint
    FROM memory.layer0_tombstones lt;
  END IF;
  IF to_regclass('memory.v3_tombstones') IS NOT NULL THEN
    INSERT INTO _existing_tombstones
    SELECT tenant_id, scope_id, tombstone_id, target_type, target_id, '[]'::jsonb, NULL::bigint
    FROM memory.v3_tombstones;
  END IF;
  IF to_regclass('memory.v9_tombstones') IS NOT NULL THEN
    INSERT INTO _existing_tombstones
    SELECT tenant_id, scope_id, tombstone_id, target_type, target_id, '[]'::jsonb,
           (to_jsonb(vt)->>'target_revision')::bigint
    FROM memory.v9_tombstones vt;
  END IF;
END $load_existing_tombstones$;

CREATE TEMP TABLE _advanced_closure_scopes ON COMMIT DROP AS
SELECT s.tenant_id, s.scope_id, MAX((i.doc->>'deletion_epoch')::bigint) AS ledger_epoch
FROM _incoming_tombstones i
JOIN memory.scope_state s ON s.tenant_id = i.doc->>'tenant_id' AND s.scope_id = i.doc->>'scope_id'
LEFT JOIN _existing_tombstones t ON t.tenant_id = s.tenant_id AND t.scope_id = s.scope_id
  AND t.tombstone_id = i.doc->>'tombstone_id' AND t.target_type = i.doc->>'target_type' AND t.target_id = i.doc->>'target_id'
  AND t.target_revision IS NOT DISTINCT FROM (i.doc->>'target_revision')::bigint
WHERE t.tombstone_id IS NULL OR (i.doc->>'deletion_epoch')::bigint > s.deletion_epoch
  OR NOT (t.fences @> COALESCE(i.doc->'closure_fences', '[]'::jsonb))
GROUP BY s.tenant_id, s.scope_id;

-- Upsert every core and Layer 0 tombstone from the external durable ledger.
WITH incoming AS (
  SELECT x.*
  FROM _incoming_tombstones t,
  LATERAL jsonb_to_record(t.doc) AS x(
    tenant_id text,
    tombstone_id text,
    scope_id text,
    target_type text,
    target_id text,
    target_revision bigint,
    deletion_epoch bigint,
    authorized_request_id text,
    reason text,
    deleted_at timestamptz
  )
),
ins_core AS (
  INSERT INTO memory.tombstones (
    tenant_id,
    tombstone_id,
    scope_id,
    target_type,
    target_id,
    target_revision,
    deletion_epoch,
    authorized_request_id,
    reason,
    deleted_at
  )
  SELECT
    tenant_id,
    tombstone_id,
    scope_id,
    target_type,
    target_id,
    target_revision,
    deletion_epoch,
    authorized_request_id,
    COALESCE(reason, 'backup_restore_tombstone_replay'),
    COALESCE(deleted_at, clock_timestamp())
  FROM incoming
  WHERE target_type NOT IN ('passage', 'trajectory', 'memcell', 'mental_model', 'v9_episode', 'v9_synthesis')
  ON CONFLICT (tenant_id, tombstone_id) DO NOTHING
),
ins_l0 AS (
  INSERT INTO memory.layer0_tombstones (
    tenant_id,
    tombstone_id,
    scope_id,
    target_type,
    target_id,
    deletion_epoch,
    authorized_request_id,
    reason,
    deleted_at
  )
  SELECT
    tenant_id,
    tombstone_id,
    scope_id,
    target_type,
    target_id,
    deletion_epoch,
    authorized_request_id,
    COALESCE(reason, 'backup_restore_tombstone_replay'),
    COALESCE(deleted_at, clock_timestamp())
  FROM incoming
  WHERE target_type IN ('passage', 'trajectory')
  ON CONFLICT (tenant_id, tombstone_id) DO NOTHING
)
INSERT INTO memory.v3_tombstones (
  tenant_id,
  tombstone_id,
  scope_id,
  target_type,
  target_id,
  deletion_epoch,
  authorized_request_id,
  reason,
  deleted_at
)
SELECT
  tenant_id,
  tombstone_id,
  scope_id,
  target_type,
  target_id,
  deletion_epoch,
  authorized_request_id,
  COALESCE(reason, 'backup_restore_tombstone_replay'),
  COALESCE(deleted_at, clock_timestamp())
FROM incoming
WHERE target_type IN ('memcell', 'mental_model')
ON CONFLICT (tenant_id, tombstone_id) DO NOTHING;

DO $ins_v9$
BEGIN
  IF to_regclass('memory.v9_tombstones') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'memory' AND table_name = 'v9_tombstones' AND column_name = 'target_revision'
    ) THEN
      ALTER TABLE memory.v9_tombstones ADD COLUMN target_revision bigint NULL;
    END IF;
    INSERT INTO memory.v9_tombstones (
      tenant_id,
      tombstone_id,
      scope_id,
      target_type,
      target_id,
      target_revision,
      deletion_epoch,
      deleted_at
    )
    SELECT
      x.tenant_id,
      x.tombstone_id,
      x.scope_id,
      x.target_type,
      x.target_id,
      CASE WHEN x.target_type = 'v9_synthesis' THEN x.target_revision ELSE NULL END,
      x.deletion_epoch,
      COALESCE(x.deleted_at, clock_timestamp())
    FROM _incoming_tombstones t,
    LATERAL jsonb_to_record(t.doc) AS x(
      tenant_id text,
      tombstone_id text,
      scope_id text,
      target_type text,
      target_id text,
      target_revision bigint,
      deletion_epoch bigint,
      deleted_at timestamptz
    )
    WHERE x.target_type IN ('v9_episode', 'v9_synthesis')
    ON CONFLICT (tenant_id, tombstone_id) DO NOTHING;
  ELSIF EXISTS (
    SELECT 1 FROM _incoming_tombstones
    WHERE doc->>'target_type' IN ('v9_episode', 'v9_synthesis')
  ) THEN
    RAISE EXCEPTION 'Cannot replay v9_episode/v9_synthesis tombstones into pre-v9 backup without memory.v9_tombstones';
  END IF;
END $ins_v9$;

-- Advance the epoch for scopes with new deletion evidence.
UPDATE memory.scope_state s
SET deletion_epoch = GREATEST(s.deletion_epoch, t.ledger_epoch) + 1,
    updated_at = clock_timestamp()
FROM _advanced_closure_scopes t
WHERE s.tenant_id = t.tenant_id AND s.scope_id = t.scope_id;

-- Discard stale Retain plans and receipts before reopening scopes.
DO $retain_plans$
BEGIN
  IF to_regclass('memory.retain_action_receipts') IS NOT NULL THEN
    DELETE FROM memory.retain_action_receipts r
    WHERE EXISTS (
      SELECT 1 FROM memory.retain_checkpoints w
      JOIN memory.scope_state s ON s.tenant_id = w.tenant_id AND s.scope_id = w.namespace
      WHERE r.tenant_id = w.tenant_id AND r.namespace = w.namespace
        AND w.prepared_scope_epoch < s.deletion_epoch
    );
    UPDATE memory.retain_checkpoints w SET prepared_plan = NULL, prepared_scope_epoch = NULL
    FROM memory.scope_state s
    WHERE w.tenant_id = s.tenant_id AND w.namespace = s.scope_id
      AND w.prepared_scope_epoch < s.deletion_epoch;
  END IF;
  IF to_regclass('memory.retain_window_source_receipts') IS NOT NULL THEN
    UPDATE memory.retain_checkpoints c SET source_summary_json = NULL, source_summary_epoch = NULL
    FROM memory.scope_state s
    WHERE c.tenant_id = s.tenant_id AND c.namespace = s.scope_id AND c.source_summary_epoch <> s.deletion_epoch;
    DELETE FROM memory.retain_window_source_receipts r
    USING memory.scope_state s
    WHERE s.tenant_id = r.tenant_id AND s.scope_id = r.namespace AND r.scope_epoch <> s.deletion_epoch;
  END IF;
  IF to_regclass('memory.retain_checkpoints') IS NOT NULL THEN
    IF 2 = (
      SELECT count(*) FROM pg_attribute
      WHERE attrelid = 'memory.retain_checkpoints'::regclass AND NOT attisdropped
        AND attname IN ('unresolved_transition_count', 'window_unresolved_transition_count')
    ) THEN
      UPDATE memory.retain_checkpoints w
      SET unresolved_transition_count = NULL, window_unresolved_transition_count = NULL
      FROM _advanced_closure_scopes s WHERE s.tenant_id = w.tenant_id AND s.scope_id = w.namespace;
    END IF;
    DELETE FROM memory.retain_checkpoints w
    USING memory.tombstones t
    WHERE t.tenant_id = w.tenant_id AND t.scope_id = w.namespace AND t.target_type = 'scope';
  END IF;
END $retain_plans$;

-- Restore exact predecessor bounds before making the snapshot available.
DO $closure_fences$
DECLARE
  restored_scope record;
BEGIN
  IF EXISTS (SELECT 1 FROM _incoming_tombstones WHERE doc->'closure_fences' <> '[]'::jsonb) THEN
    -- Preserve fenced tombstones in a pre-017 snapshot for the next backup and normal migration.
    ALTER TABLE memory.tombstones
      ADD COLUMN IF NOT EXISTS closure_fences jsonb NOT NULL DEFAULT '[]'::jsonb;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'memory.tombstones'::regclass AND conname = 'tombstones_closure_fences_array'
    ) THEN
      ALTER TABLE memory.tombstones ADD CONSTRAINT tombstones_closure_fences_array
        CHECK (jsonb_typeof(closure_fences) = 'array');
    END IF;
    UPDATE memory.tombstones t
    SET closure_fences = COALESCE((
      SELECT jsonb_agg(DISTINCT fence)
      FROM jsonb_array_elements(t.closure_fences || COALESCE(i.doc->'closure_fences', '[]'::jsonb)) AS entry(fence)
    ), '[]'::jsonb)
    FROM _incoming_tombstones i
    WHERE t.tenant_id = i.doc->>'tenant_id' AND t.scope_id = i.doc->>'scope_id'
      AND t.target_id = i.doc->>'target_id' AND t.tombstone_id = i.doc->>'tombstone_id'
      AND t.target_type = 'observation' AND i.doc->>'target_type' = 'observation';
    ALTER TABLE memory.layer0_tombstones
      ADD COLUMN IF NOT EXISTS closure_fences jsonb NOT NULL DEFAULT '[]'::jsonb;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'memory.layer0_tombstones'::regclass AND conname = 'layer0_tombstones_closure_fences_array'
    ) THEN
      ALTER TABLE memory.layer0_tombstones ADD CONSTRAINT layer0_tombstones_closure_fences_array
        CHECK (jsonb_typeof(closure_fences) = 'array');
    END IF;
    UPDATE memory.layer0_tombstones t
    SET closure_fences = COALESCE((
      SELECT jsonb_agg(DISTINCT fence)
      FROM jsonb_array_elements(t.closure_fences || COALESCE(i.doc->'closure_fences', '[]'::jsonb)) AS entry(fence)
    ), '[]'::jsonb)
    FROM _incoming_tombstones i
    WHERE t.tenant_id = i.doc->>'tenant_id' AND t.scope_id = i.doc->>'scope_id'
      AND t.target_id = i.doc->>'target_id' AND t.tombstone_id = i.doc->>'tombstone_id'
      AND t.target_type = 'passage' AND i.doc->>'target_type' = 'passage';
  END IF;
  IF to_regprocedure('memory.revoke_fact_closure_versions(text,text[],text[])') IS NOT NULL THEN
    FOR restored_scope IN
      SELECT doc->>'tenant_id' AS tenant_id, array_agg(DISTINCT doc->>'scope_id') AS scopes,
             array_agg(DISTINCT doc->>'tombstone_id') AS ids
      FROM _incoming_tombstones GROUP BY doc->>'tenant_id'
    LOOP
      PERFORM memory.revoke_fact_closure_versions(restored_scope.tenant_id, restored_scope.scopes, restored_scope.ids);
    END LOOP;
  ELSE
    WITH fences AS (
      SELECT i.doc->>'tenant_id' AS tenant_id, i.doc->>'scope_id' AS scope_id,
             fence.fact_id, fence.prior_revision, min(fence.recorded_cutoff) AS recorded_cutoff
      FROM _incoming_tombstones i
      CROSS JOIN LATERAL jsonb_to_recordset(COALESCE(i.doc->'closure_fences', '[]'::jsonb))
        AS fence(fact_id text, prior_revision bigint, revised_revision bigint, recorded_cutoff timestamptz)
      WHERE i.doc->>'target_type' IN ('observation', 'passage')
        AND fence.prior_revision >= 1 AND fence.revised_revision = fence.prior_revision + 1
        AND isfinite(fence.recorded_cutoff)
        AND NOT EXISTS (
          SELECT 1 FROM memory.fact_versions revised
          WHERE revised.tenant_id = i.doc->>'tenant_id' AND revised.namespace = i.doc->>'scope_id'
            AND revised.fact_id = fence.fact_id AND revised.revision = fence.revised_revision
            AND revised.recorded_from <> fence.recorded_cutoff
        )
      GROUP BY i.doc->>'tenant_id', i.doc->>'scope_id', fence.fact_id, fence.prior_revision
    ),
    bounded AS (
      UPDATE memory.fact_versions f
      SET recorded_to = b.recorded_cutoff, is_latest = false
      FROM fences b
      WHERE f.tenant_id = b.tenant_id AND f.namespace = b.scope_id
        AND f.fact_id = b.fact_id AND f.revision = b.prior_revision
        AND f.recorded_from < b.recorded_cutoff AND (f.recorded_to IS NULL OR f.recorded_to > b.recorded_cutoff)
      RETURNING f.tenant_id, f.namespace, f.fact_id, f.revision, f.recorded_to
    ),
    bounded_documents AS (
      UPDATE memory.search_documents sd SET recorded_to = b.recorded_to
      FROM bounded b
      WHERE sd.tenant_id = b.tenant_id AND sd.scope_id = b.namespace AND sd.object_type = 'fact'
        AND sd.object_id = b.fact_id AND sd.object_revision = b.revision
        AND (sd.recorded_to IS NULL OR sd.recorded_to > b.recorded_to)
    )
    UPDATE memory.embedding_records er SET recorded_to = b.recorded_to
    FROM bounded b
    WHERE er.tenant_id = b.tenant_id AND er.namespace = b.namespace AND er.object_type = 'fact'
      AND er.object_id = b.fact_id AND er.object_revision = b.revision
      AND (er.recorded_to IS NULL OR er.recorded_to > b.recorded_to);
  END IF;
END $closure_fences$;

CREATE TEMP TABLE _grouped_fact_revision_losses (
  tenant_id text, scope_id text, fact_id text, revision bigint, PRIMARY KEY (tenant_id, scope_id, fact_id, revision)
) ON COMMIT DROP;

CREATE TEMP TABLE _grouped_fact_dependents (
  tenant_id text, obj_type text, obj_id text, PRIMARY KEY (tenant_id, obj_type, obj_id)
) ON COMMIT DROP;

DO $grouped_assertions$
DECLARE
  restored record;
BEGIN
  IF to_regprocedure('memory.unsupported_grouped_fact_assertions(text,text[])') IS NOT NULL THEN
    FOR restored IN
      SELECT doc->>'tenant_id' AS tenant_id, array_agg(DISTINCT doc->>'scope_id') AS scopes
      FROM _incoming_tombstones GROUP BY doc->>'tenant_id'
    LOOP
      INSERT INTO _grouped_fact_revision_losses
      SELECT restored.tenant_id, f.scope_id, f.fact_id, f.revision
      FROM memory.unsupported_grouped_fact_assertions(restored.tenant_id, restored.scopes) f;
      INSERT INTO _grouped_fact_dependents
      SELECT e.tenant_id, e.child_type, e.child_id FROM _grouped_fact_revision_losses f
      JOIN memory.evidence_edges e ON e.tenant_id = f.tenant_id AND e.scope_id = f.scope_id
        AND e.parent_type = 'fact' AND e.parent_id = f.fact_id AND e.parent_revision = f.revision
      WHERE f.tenant_id = restored.tenant_id ON CONFLICT DO NOTHING;
      PERFORM memory.prune_grouped_fact_assertions(restored.tenant_id, restored.scopes);
    END LOOP;
  END IF;
END $grouped_assertions$;

-- Compute recursive deletion closure D_closure across observations, episodes, facts,
-- procedures, embeddings, lexical docs, relation edges, and model caches.
WITH RECURSIVE seed AS (
  SELECT tenant_id, target_type AS obj_type, target_id AS obj_id
  FROM memory.tombstones
  WHERE target_type IN ('observation', 'episode', 'fact', 'procedure')
  UNION
  SELECT o.tenant_id, 'observation', o.observation_id
  FROM memory.observations o
  JOIN memory.tombstones t
    ON t.tenant_id = o.tenant_id
   AND t.target_type = 'scope'
   AND t.scope_id = o.namespace
  UNION
  SELECT e.tenant_id, 'episode', e.episode_id
  FROM memory.episodes e
  JOIN memory.tombstones t
    ON t.tenant_id = e.tenant_id
   AND t.target_type = 'scope'
   AND t.scope_id = e.namespace
  UNION
  SELECT f.tenant_id, 'fact', f.fact_id
  FROM memory.fact_versions f
  JOIN memory.tombstones t
    ON t.tenant_id = f.tenant_id
   AND t.target_type = 'scope'
   AND t.scope_id = f.namespace
  UNION
  SELECT p.tenant_id, 'procedure', p.procedure_id
  FROM memory.procedure_versions p
  JOIN memory.tombstones t
    ON t.tenant_id = p.tenant_id
   AND t.target_type = 'scope'
   AND t.scope_id = p.namespace
),
closure(tenant_id, obj_type, obj_id) AS (
  (SELECT tenant_id, obj_type, obj_id FROM seed
    UNION SELECT tenant_id, 'fact', fact_id FROM _grouped_fact_revision_losses
    UNION SELECT tenant_id, obj_type, obj_id FROM _grouped_fact_dependents)
  UNION
  SELECT ee.tenant_id, ee.child_type, ee.child_id
  FROM memory.evidence_edges ee
  JOIN closure c
    ON ee.tenant_id = c.tenant_id
   AND ee.parent_type = c.obj_type
   AND ee.parent_id = c.obj_id
  WHERE c.obj_type <> 'fact'
    OR EXISTS (SELECT 1 FROM seed s WHERE s.tenant_id = c.tenant_id AND s.obj_type = 'fact' AND s.obj_id = c.obj_id)
    OR EXISTS (SELECT 1 FROM _grouped_fact_revision_losses lost WHERE lost.tenant_id = ee.tenant_id AND lost.scope_id = ee.scope_id
      AND lost.fact_id = c.obj_id AND lost.revision = ee.parent_revision)
    OR NOT EXISTS (SELECT 1 FROM memory.fact_versions f WHERE f.tenant_id = ee.tenant_id AND f.namespace = ee.scope_id AND f.fact_id = c.obj_id
      AND COALESCE((to_jsonb(f)->>'assertion_grouped')::boolean, false))
),
-- A revoked required fragment purges the derived fact even if related sources survive.
purged_facts AS (
  SELECT c.tenant_id, c.obj_id AS fact_id
  FROM closure c
  WHERE c.obj_type = 'fact'
    AND (
      EXISTS (SELECT 1 FROM seed s WHERE s.tenant_id = c.tenant_id AND s.obj_type = 'fact' AND s.obj_id = c.obj_id)
      OR (NOT EXISTS (SELECT 1 FROM memory.fact_versions f WHERE f.tenant_id = c.tenant_id AND f.fact_id = c.obj_id
        AND COALESCE((to_jsonb(f)->>'assertion_grouped')::boolean, false))
      AND (EXISTS (
        SELECT 1 FROM memory.evidence_edges ee
        JOIN closure revoked ON revoked.tenant_id = ee.tenant_id
          AND revoked.obj_type = ee.parent_type AND revoked.obj_id = ee.parent_id
        WHERE ee.tenant_id = c.tenant_id
          AND ee.child_type = 'fact' AND ee.child_id = c.obj_id
          AND ee.relation IN ('supports', 'derived_from')
          AND ee.source_offsets @> '{"requiredForDerivation":true}'::jsonb
      )
      OR NOT EXISTS (
        SELECT 1
        FROM memory.evidence_edges ee
        WHERE ee.tenant_id = c.tenant_id
          AND ee.child_type = 'fact'
          AND ee.child_id = c.obj_id
          AND ee.relation IN ('supports', 'derived_from')
          AND NOT EXISTS (
            SELECT 1 FROM closure c2
            WHERE c2.tenant_id = ee.tenant_id
              AND c2.obj_type = ee.parent_type
              AND c2.obj_id = ee.parent_id
          )
      )))
    )
),
survivor_facts AS (
  SELECT c.tenant_id, c.obj_id AS fact_id
  FROM closure c
  WHERE c.obj_type = 'fact'
    AND NOT EXISTS (SELECT 1 FROM memory.fact_versions f WHERE f.tenant_id = c.tenant_id AND f.fact_id = c.obj_id
      AND COALESCE((to_jsonb(f)->>'assertion_grouped')::boolean, false))
    AND NOT EXISTS (
      SELECT 1 FROM purged_facts pf
      WHERE pf.tenant_id = c.tenant_id AND pf.fact_id = c.obj_id
    )
),
survivor_versions AS (
  SELECT f.tenant_id, f.namespace, f.fact_id, f.revision, f.recorded_to, kept.sources,
         kept.sources <> f.source_refs AND kept.sources = '[]'::jsonb AND NOT EXISTS (
           SELECT 1 FROM memory.evidence_edges e
           WHERE e.tenant_id = f.tenant_id AND e.child_type = 'fact'
             AND e.child_id = f.fact_id AND e.child_revision = f.revision AND e.relation IN ('supports', 'derived_from')
             AND NOT EXISTS (
               SELECT 1 FROM closure c WHERE c.tenant_id = e.tenant_id
                 AND ((c.obj_type = e.parent_type AND c.obj_id = e.parent_id)
                   OR (c.obj_type = 'observation' AND c.obj_id = e.original_source_id))
             )
         ) AS purge
  FROM survivor_facts sf JOIN memory.fact_versions f ON f.tenant_id = sf.tenant_id AND f.fact_id = sf.fact_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(ref ORDER BY ordinal), '[]'::jsonb) AS sources
    FROM jsonb_array_elements(f.source_refs) WITH ORDINALITY AS source(ref, ordinal)
    WHERE NOT EXISTS (
      SELECT 1 FROM closure c WHERE c.tenant_id = sf.tenant_id AND c.obj_type = 'observation'
        AND c.obj_id IN (ref->>'observationId', ref->>'originalSourceId')
    )
  ) kept
  WHERE f.retention_status IN ('active', 'archived')
),
affected_fact_projections AS (
  SELECT tenant_id, fact_id, revision FROM survivor_versions WHERE recorded_to IS NULL OR purge
  UNION ALL SELECT f.tenant_id, f.fact_id, f.revision FROM purged_facts pf
    JOIN memory.fact_versions f ON f.tenant_id = pf.tenant_id AND f.fact_id = pf.fact_id
),
del_embeddings AS (
  DELETE FROM memory.embedding_records er
  USING closure c
  WHERE er.tenant_id = c.tenant_id
    AND er.object_type = c.obj_type
    AND er.object_id = c.obj_id
    AND (c.obj_type <> 'fact' OR EXISTS (
      SELECT 1 FROM affected_fact_projections f
      WHERE f.tenant_id = er.tenant_id AND f.fact_id = er.object_id AND f.revision = er.object_revision
    ))
),
del_search_docs AS (
  DELETE FROM memory.search_documents sd
  USING closure c
  WHERE sd.tenant_id = c.tenant_id
    AND sd.object_type = c.obj_type
    AND sd.object_id = c.obj_id
    AND (c.obj_type <> 'fact' OR EXISTS (
      SELECT 1 FROM affected_fact_projections f
      WHERE f.tenant_id = sd.tenant_id AND f.fact_id = sd.object_id AND f.revision = sd.object_revision
    ))
),
del_edges AS (
  DELETE FROM memory.evidence_edges ee
  USING closure c
  WHERE ee.tenant_id = c.tenant_id
    AND (
      (ee.parent_type = c.obj_type AND ee.parent_id = c.obj_id
        AND (c.obj_type <> 'fact'
          OR EXISTS (SELECT 1 FROM purged_facts pf WHERE pf.tenant_id = ee.tenant_id AND pf.fact_id = ee.parent_id)
          OR EXISTS (SELECT 1 FROM _grouped_fact_revision_losses lost WHERE lost.tenant_id = ee.tenant_id AND lost.scope_id = ee.scope_id
            AND lost.fact_id = ee.parent_id AND lost.revision = ee.parent_revision)
          OR NOT EXISTS (SELECT 1 FROM memory.fact_versions f WHERE f.tenant_id = ee.tenant_id AND f.namespace = ee.scope_id
            AND f.fact_id = ee.parent_id AND COALESCE((to_jsonb(f)->>'assertion_grouped')::boolean, false))))
      OR (ee.child_type = c.obj_type AND ee.child_id = c.obj_id
        AND (c.obj_type <> 'fact' OR EXISTS (
          SELECT 1 FROM purged_facts pf WHERE pf.tenant_id = ee.tenant_id AND pf.fact_id = ee.child_id
        )))
    )
),
purge_obs AS (
  UPDATE memory.observations o
  SET content = NULL,
      object_uri = NULL,
      retention_status = 'purged',
      metadata = jsonb_build_object('purged_by_restore_replay', true)
  FROM closure c
  WHERE c.obj_type = 'observation'
    AND o.tenant_id = c.tenant_id
    AND o.observation_id = c.obj_id
),
del_working_state AS (
  DELETE FROM memory.working_state ws
  WHERE EXISTS (
    SELECT 1 FROM closure c
    JOIN memory.observations o ON o.tenant_id = c.tenant_id AND o.observation_id = c.obj_id
    WHERE c.obj_type = 'observation'
      AND o.tenant_id = ws.tenant_id AND o.namespace = ws.namespace AND o.session_id = ws.session_id
  ) OR EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = ws.tenant_id AND t.scope_id = ws.namespace AND t.target_type = 'scope'
  )
),
del_passage_embeddings AS (
  DELETE FROM memory.passage_embeddings pe
  WHERE EXISTS (
    SELECT 1 FROM closure c
    WHERE c.obj_type = 'observation'
      AND pe.tenant_id = c.tenant_id
      AND pe.observation_id = c.obj_id
  ) OR EXISTS (
    SELECT 1 FROM memory.layer0_tombstones lt
    WHERE lt.tenant_id = pe.tenant_id
      AND lt.target_type = 'passage'
      AND lt.target_id = pe.passage_id
  ) OR EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = pe.tenant_id
      AND t.target_type = 'scope'
      AND t.scope_id = pe.namespace
  )
),
purge_passages AS (
  UPDATE memory.raw_passages rp
  SET text = '',
      indexed_text = '',
      search_text_code = '',
      resolved_time_anchors = '[]'::jsonb,
      retention_status = 'purged'
  WHERE EXISTS (
    SELECT 1 FROM closure c
    WHERE c.obj_type = 'observation'
      AND rp.tenant_id = c.tenant_id
      AND rp.observation_id = c.obj_id
  ) OR EXISTS (
    SELECT 1 FROM memory.layer0_tombstones lt
    WHERE lt.tenant_id = rp.tenant_id
      AND lt.target_type = 'passage'
      AND lt.target_id = rp.passage_id
  ) OR EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = rp.tenant_id
      AND t.target_type = 'scope'
      AND t.scope_id = rp.namespace
  )
  RETURNING rp.tenant_id, rp.passage_id
),
del_relations AS (
  DELETE FROM memory.relation_edges re
  WHERE EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = re.tenant_id AND t.target_type = 'scope'
      AND t.scope_id = re.namespace
  ) OR EXISTS (
    SELECT 1 FROM closure c
    WHERE re.tenant_id = c.tenant_id
      AND ((re.source_type = c.obj_type AND re.source_id = c.obj_id)
        OR (re.target_type = c.obj_type AND re.target_id = c.obj_id)
        OR (c.obj_type = 'fact' AND re.evidence_ref->>'fact_id' = c.obj_id))
  ) OR EXISTS (
    SELECT 1 FROM jsonb_path_query(re.evidence_ref, '$.source_refs[*]') AS src(ref)
    WHERE EXISTS (
      SELECT 1 FROM closure c
      WHERE c.tenant_id = re.tenant_id
        AND ((c.obj_type = 'observation' AND c.obj_id = src.ref->>'observation_id')
          OR c.obj_id = src.ref->>'original_source_id')
    ) OR EXISTS (
      SELECT 1 FROM memory.layer0_tombstones t
      WHERE t.tenant_id = re.tenant_id AND t.target_type = 'passage'
        AND t.target_id = src.ref->>'passage_id'
    ) OR EXISTS (
      SELECT 1 FROM purge_passages p
      WHERE p.tenant_id = re.tenant_id AND p.passage_id = src.ref->>'passage_id'
    )
  )
),
purge_trajectories AS (
  UPDATE memory.trajectories tr
  SET goal = '[PURGED]',
      state_before = '',
      action_taken = '',
      state_after = '',
      pitfall_or_constraint = NULL,
      search_text = '',
      search_text_code = '',
      preconditions = ARRAY[]::text[],
      retention_status = 'purged'
  WHERE EXISTS (
    SELECT 1 FROM closure c
    WHERE (c.obj_type = 'observation' AND tr.tenant_id = c.tenant_id AND tr.observation_id = c.obj_id)
       OR (c.obj_type = 'episode' AND tr.tenant_id = c.tenant_id AND tr.episode_id = c.obj_id)
  ) OR EXISTS (
    SELECT 1 FROM memory.layer0_tombstones lt
    WHERE lt.tenant_id = tr.tenant_id
      AND lt.target_type = 'trajectory'
      AND lt.target_id = tr.trajectory_id
  ) OR EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = tr.tenant_id
      AND t.target_type = 'scope'
      AND t.scope_id = tr.namespace
  )
  RETURNING tr.tenant_id, tr.trajectory_id
),
purged_memcells AS (
  SELECT mc.tenant_id, mc.memcell_id
  FROM memory.memcells mc
  WHERE EXISTS (
    SELECT 1 FROM closure c
    WHERE c.obj_type = 'observation'
      AND mc.tenant_id = c.tenant_id
      AND c.obj_id = ANY(mc.observation_ids)
  ) OR EXISTS (
    SELECT 1 FROM memory.v3_tombstones vt
    WHERE vt.tenant_id = mc.tenant_id
      AND vt.target_type = 'memcell'
      AND vt.target_id = mc.memcell_id
  ) OR EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = mc.tenant_id
      AND t.target_type = 'scope'
      AND t.scope_id = mc.namespace
  )
),
del_memcell_embeddings AS (
  DELETE FROM memory.memcell_embeddings me
  USING purged_memcells pmc
  WHERE me.tenant_id = pmc.tenant_id
    AND me.memcell_id = pmc.memcell_id
),
purge_memcells AS (
  UPDATE memory.memcells mc
  SET text = '',
      search_text_code = '',
      retention_status = 'purged'
  FROM purged_memcells pmc
  WHERE mc.tenant_id = pmc.tenant_id
    AND mc.memcell_id = pmc.memcell_id
),
purged_mental_models AS (
  SELECT mm.tenant_id, mm.model_id
  FROM memory.mental_models mm
  WHERE EXISTS (
    SELECT 1 FROM closure c
    WHERE (c.obj_type = 'observation' AND mm.tenant_id = c.tenant_id AND c.obj_id = ANY(mm.source_observation_ids))
       OR (c.obj_type = 'fact' AND mm.tenant_id = c.tenant_id AND c.obj_id = ANY(mm.source_fact_ids))
  ) OR EXISTS (
    SELECT 1 FROM purged_memcells pmc
    WHERE mm.tenant_id = pmc.tenant_id
      AND pmc.memcell_id = ANY(mm.source_memcell_ids)
  ) OR EXISTS (
    SELECT 1 FROM memory.v3_tombstones vt
    WHERE vt.tenant_id = mm.tenant_id
      AND vt.target_type = 'mental_model'
      AND vt.target_id = mm.model_id
  ) OR EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = mm.tenant_id
      AND t.target_type = 'scope'
      AND t.scope_id = mm.namespace
  )
),
del_mental_model_embeddings AS (
  DELETE FROM memory.mental_model_embeddings mme
  USING purged_mental_models pmm
  WHERE mme.tenant_id = pmm.tenant_id
    AND mme.model_id = pmm.model_id
),
purge_mental_models AS (
  UPDATE memory.mental_models mm
  SET title = '[PURGED]',
      content = '',
      search_text = '',
      search_text_code = '',
      centroid_vector = NULL,
      cluster_count = 1,
      dirty = true,
      retention_status = 'purged'
  FROM purged_mental_models pmm
  WHERE mm.tenant_id = pmm.tenant_id
    AND mm.model_id = pmm.model_id
),
purge_ep AS (
  UPDATE memory.episodes e
  SET summary = '[PURGED]',
      title = '[PURGED]',
      retention_status = 'purged'
  FROM closure c
  WHERE c.obj_type = 'episode'
    AND e.tenant_id = c.tenant_id
    AND e.episode_id = c.obj_id
),
purge_fact AS (
  UPDATE memory.fact_versions f
  SET statement = '[PURGED]',
      value = 'null'::jsonb,
      source_refs = '[]'::jsonb,
      epistemic_status = 'invalidated',
      retention_status = 'purged',
      is_latest = false,
      recorded_to = COALESCE(f.recorded_to, GREATEST(clock_timestamp(), f.recorded_from + interval '1 microsecond'))
  FROM purged_facts pf
  WHERE f.tenant_id = pf.tenant_id
    AND f.fact_id = pf.fact_id
),
mark_survivors AS (
  UPDATE memory.fact_versions f
  SET source_refs = v.sources,
      statement = CASE WHEN v.purge THEN '[PURGED]' ELSE f.statement END,
      value = CASE WHEN v.purge THEN 'null'::jsonb ELSE f.value END,
      retention_status = CASE WHEN v.purge THEN 'purged' ELSE f.retention_status END,
      epistemic_status = CASE WHEN v.purge THEN 'invalidated'
        WHEN f.recorded_to IS NULL THEN 'pending_revalidation' ELSE f.epistemic_status END,
      is_latest = CASE WHEN v.purge THEN false ELSE f.is_latest END,
      recorded_to = CASE WHEN v.purge THEN
        COALESCE(f.recorded_to, GREATEST(clock_timestamp(), f.recorded_from + interval '1 microsecond')) ELSE f.recorded_to END
  FROM survivor_versions v
  WHERE f.tenant_id = v.tenant_id AND f.namespace = v.namespace AND f.fact_id = v.fact_id AND f.revision = v.revision
    AND (f.recorded_to IS NULL OR f.source_refs <> v.sources)
  RETURNING f.tenant_id, f.namespace, f.fact_id, f.revision, f.retention_status
),
mark_retired_survivor_versions AS (
  UPDATE memory.memory_object_versions mov SET retention_status = 'purged', content_hash = NULL
  FROM mark_survivors f WHERE f.retention_status = 'purged' AND mov.tenant_id = f.tenant_id AND mov.scope_id = f.namespace
    AND mov.object_type = 'fact' AND mov.object_id = f.fact_id AND mov.object_revision = f.revision
),
deleted_cache_sources AS (
  SELECT tenant_id, obj_id FROM closure
  UNION ALL SELECT tenant_id, passage_id FROM purge_passages
  UNION ALL SELECT tenant_id, trajectory_id FROM purge_trajectories
  UNION ALL SELECT tenant_id, memcell_id FROM purged_memcells
  UNION ALL SELECT tenant_id, model_id FROM purged_mental_models
),
purge_model_cache AS (
  DELETE FROM memory.model_runs mr
  WHERE EXISTS (
    SELECT 1 FROM deleted_cache_sources c, unnest(mr.input_source_ids) AS src(raw_id)
    WHERE mr.tenant_id = c.tenant_id
      AND (
        c.obj_id = src.raw_id
        OR c.obj_id = split_part(src.raw_id, ':', 1)
        OR c.obj_id = substring(src.raw_id FROM '^(?:F|E|O|P|L0|T|MC|MM):(.+):v[0-9]+$')
      )
  )
)
SELECT count(*) AS closure_objects_processed FROM closure;

DO $scrub_closure_facts$
BEGIN
  IF to_regprocedure('memory.revoke_fact_closure_versions(text,text[],text[])') IS NOT NULL THEN
    UPDATE memory.fact_versions SET closure_source_refs = '[]'::jsonb, closure_dependency_ids = '{}'::text[]
    WHERE retention_status = 'purged' AND closure_source_refs <> '[]'::jsonb;
  END IF;
END $scrub_closure_facts$;

-- Reset projection offsets so downstream indexes rebuild cleanly from post-replay state.
UPDATE memory.projection_offsets
SET contiguous_position = 0,
    completed_positions = '{}'::bigint[],
    failed_positions = '{}'::bigint[],
    last_error = 'reset_after_restore_tombstone_replay',
    updated_at = clock_timestamp();

-- Older dumps may predate operational fact controls.
DO $$
BEGIN
  IF to_regclass('memory.fact_controls') IS NOT NULL THEN
    DELETE FROM memory.fact_controls c
    WHERE NOT EXISTS (
      SELECT 1 FROM memory.fact_versions f
      WHERE f.tenant_id = c.tenant_id AND f.namespace = c.scope_id AND f.fact_id = c.fact_id
        AND f.retention_status IN ('active', 'archived')
    );
  END IF;
  IF to_regclass('memory.memory_entity_incidences') IS NOT NULL THEN
    UPDATE memory.memory_entity_incidences mei
    SET retention_status = 'purged', recorded_to = COALESCE(recorded_to, clock_timestamp())
    WHERE retention_status <> 'purged'
      AND (
        EXISTS (
          SELECT 1 FROM memory.tombstones t
          WHERE t.tenant_id = mei.tenant_id
            AND ((t.target_type = 'scope' AND t.scope_id = mei.namespace)
              OR (t.target_type = 'fact' AND t.target_id = mei.fact_id))
        )
        OR NOT EXISTS (
          SELECT 1 FROM memory.fact_versions f
          WHERE f.tenant_id = mei.tenant_id AND f.namespace = mei.namespace
            AND f.fact_id = mei.fact_id AND f.revision = mei.revision
            AND f.retention_status IN ('active', 'archived') AND f.epistemic_status <> 'invalidated'
        )
      );
  END IF;
  IF to_regclass('memory.v9_episodes') IS NOT NULL THEN
    DELETE FROM memory.v9_episode_embeddings ee
    USING memory.v9_episodes e
    WHERE ee.tenant_id = e.tenant_id AND ee.episode_id = e.episode_id
      AND (
        EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = e.tenant_id AND t.target_type = 'scope' AND t.scope_id = e.namespace)
        OR EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = e.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id)
        OR NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(e.support_groups_json) AS g(grp)
          WHERE jsonb_typeof(grp) = 'array' AND jsonb_array_length(grp) > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(grp) AS r(ref)
              WHERE NOT EXISTS (
                SELECT 1 FROM memory.observations o
                WHERE o.tenant_id = e.tenant_id AND o.namespace = e.namespace
                  AND o.observation_id = r.ref->>'observationId' AND o.retention_status IN ('active', 'archived')
              ) OR (
                r.ref->>'passageId' IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM memory.raw_passages rp
                  WHERE rp.tenant_id = e.tenant_id AND rp.namespace = e.namespace
                    AND rp.passage_id = r.ref->>'passageId' AND rp.retention_status = 'active'
                )
              )
            )
        )
      );
    UPDATE memory.v9_episodes e
    SET narrative_text = '[PURGED]', search_text_code = '', support_groups_json = '[]'::jsonb,
        retention_status = 'purged', recorded_to = COALESCE(recorded_to, clock_timestamp())
    WHERE e.retention_status <> 'purged'
      AND (
        EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = e.tenant_id AND t.target_type = 'scope' AND t.scope_id = e.namespace)
        OR EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = e.tenant_id AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id)
        OR (jsonb_array_length(e.support_groups_json) > 0 AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(e.support_groups_json) AS g(grp)
          WHERE jsonb_typeof(grp) = 'array' AND jsonb_array_length(grp) > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(grp) AS r(ref)
              WHERE NOT EXISTS (
                SELECT 1 FROM memory.observations o
                WHERE o.tenant_id = e.tenant_id AND o.namespace = e.namespace
                  AND o.observation_id = r.ref->>'observationId' AND o.retention_status IN ('active', 'archived')
              ) OR (
                r.ref->>'passageId' IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM memory.raw_passages rp
                  WHERE rp.tenant_id = e.tenant_id AND rp.namespace = e.namespace
                    AND rp.passage_id = r.ref->>'passageId' AND rp.retention_status = 'active'
                )
              )
            )
        ))
      );
  END IF;
  IF to_regclass('memory.v9_syntheses') IS NOT NULL THEN
    DELETE FROM memory.v9_synthesis_embeddings se
    USING memory.v9_syntheses s
    WHERE se.tenant_id = s.tenant_id AND se.synthesis_id = s.synthesis_id AND se.revision = s.revision
      AND (
        EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = s.tenant_id AND t.target_type = 'scope' AND t.scope_id = s.namespace)
        OR EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = s.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = s.revision))
        OR (jsonb_array_length(s.support_groups_json) > 0 AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.support_groups_json) AS g(grp), jsonb_array_elements(grp) AS r(ref)
          WHERE NOT EXISTS (
            SELECT 1 FROM memory.observations o
            WHERE o.tenant_id = s.tenant_id AND o.namespace = s.namespace
              AND o.observation_id = COALESCE(r.ref->>'observationId', r.ref->>'observation_id') AND o.retention_status IN ('active', 'archived')
          ) OR (
            COALESCE(r.ref->>'passageId', r.ref->>'passage_id') IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM memory.raw_passages rp
              WHERE rp.tenant_id = s.tenant_id AND rp.namespace = s.namespace
                AND rp.passage_id = COALESCE(r.ref->>'passageId', r.ref->>'passage_id') AND rp.retention_status = 'active'
            )
          )
        ))
      );
    -- Align with runtime D_closure DNF semantics: purge when zero live support groups remain;
    -- when at least one group survives, clear summary_text and mark dirty for clean Phase 3 rebuild.
    UPDATE memory.v9_syntheses s
    SET summary_text = '[PURGED]', search_text_code = '', support_groups_json = '[]'::jsonb,
        dirty = true, is_latest = false, retention_status = 'purged',
        recorded_to = COALESCE(recorded_to, clock_timestamp())
    WHERE s.retention_status <> 'purged'
      AND (
        EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = s.tenant_id AND t.target_type = 'scope' AND t.scope_id = s.namespace)
        OR EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = s.tenant_id AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = s.revision))
        OR (jsonb_array_length(s.support_groups_json) > 0 AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.support_groups_json) AS g(grp)
          WHERE jsonb_typeof(grp) = 'array' AND jsonb_array_length(grp) > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(grp) AS r(ref)
              WHERE NOT EXISTS (
                SELECT 1 FROM memory.observations o
                WHERE o.tenant_id = s.tenant_id AND o.namespace = s.namespace
                  AND o.observation_id = COALESCE(r.ref->>'observationId', r.ref->>'observation_id') AND o.retention_status IN ('active', 'archived')
              ) OR (
                COALESCE(r.ref->>'passageId', r.ref->>'passage_id') IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM memory.raw_passages rp
                  WHERE rp.tenant_id = s.tenant_id AND rp.namespace = s.namespace
                    AND rp.passage_id = COALESCE(r.ref->>'passageId', r.ref->>'passage_id') AND rp.retention_status = 'active'
                )
              )
            )
        ))
      );
    UPDATE memory.v9_syntheses s
    SET summary_text = '', search_text_code = '', dirty = true,
        support_groups_json = COALESCE((
          SELECT jsonb_agg(grp)
          FROM jsonb_array_elements(s.support_groups_json) AS g(grp)
          WHERE jsonb_typeof(grp) = 'array' AND jsonb_array_length(grp) > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(grp) AS r(ref)
              WHERE NOT EXISTS (
                SELECT 1 FROM memory.observations o
                WHERE o.tenant_id = s.tenant_id AND o.namespace = s.namespace
                  AND o.observation_id = COALESCE(r.ref->>'observationId', r.ref->>'observation_id') AND o.retention_status IN ('active', 'archived')
              ) OR (
                COALESCE(r.ref->>'passageId', r.ref->>'passage_id') IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM memory.raw_passages rp
                  WHERE rp.tenant_id = s.tenant_id AND rp.namespace = s.namespace
                    AND rp.passage_id = COALESCE(r.ref->>'passageId', r.ref->>'passage_id') AND rp.retention_status = 'active'
                )
              )
            )
        ), '[]'::jsonb)
    WHERE s.retention_status <> 'purged'
      AND jsonb_array_length(s.support_groups_json) > 0
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(s.support_groups_json) AS g(grp), jsonb_array_elements(grp) AS r(ref)
        WHERE NOT EXISTS (
          SELECT 1 FROM memory.observations o
          WHERE o.tenant_id = s.tenant_id AND o.namespace = s.namespace
            AND o.observation_id = COALESCE(r.ref->>'observationId', r.ref->>'observation_id') AND o.retention_status IN ('active', 'archived')
        ) OR (
          COALESCE(r.ref->>'passageId', r.ref->>'passage_id') IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM memory.raw_passages rp
            WHERE rp.tenant_id = s.tenant_id AND rp.namespace = s.namespace
              AND rp.passage_id = COALESCE(r.ref->>'passageId', r.ref->>'passage_id') AND rp.retention_status = 'active'
          )
        )
      );
  END IF;
END
$$;

COMMIT;
SQL
} | docker exec -i "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1

echo "[restore] Rebuilding ParadeDB BM25 and pgvector indexes..."
docker exec "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 \
  -c "REINDEX SCHEMA memory;"

docker exec "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 \
  -c "UPDATE memory.scope_state SET read_barrier_until = NULL, updated_at = clock_timestamp();"

echo "[restore] Restore + tombstone replay + index rebuild completed for '${TARGET_DB}'."
