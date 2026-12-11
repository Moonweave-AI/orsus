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

docker exec -i "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 \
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
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE memory.%I TO memory_app', r.tablename);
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
    EXECUTE format('REVOKE ALL ON FUNCTION memory.%I(%s) FROM PUBLIC', r.proname, r.args);
    EXECUTE format('GRANT EXECUTE ON FUNCTION memory.%I(%s) TO memory_app, memory_readonly', r.proname, r.args);
  END LOOP;
END
$$;
SQL

echo "[restore] Setting temporary read barrier and replaying external tombstone ledger..."
{
  cat <<'SQL'
BEGIN;

-- Raise read barrier across all scopes while tombstone replay executes.
UPDATE memory.scope_state
SET read_barrier_until = clock_timestamp() + interval '10 minutes',
    updated_at = clock_timestamp();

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
  clock_timestamp() + interval '10 minutes',
  clock_timestamp()
FROM incoming_scopes
ON CONFLICT (tenant_id, scope_id) DO NOTHING;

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
  WHERE target_type NOT IN ('passage', 'trajectory', 'memcell', 'mental_model')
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

-- Advance scope deletion_epoch to at least the replayed tombstone epoch + 1.
UPDATE memory.scope_state s
SET deletion_epoch = GREATEST(s.deletion_epoch, t.max_epoch) + 1,
    updated_at = clock_timestamp()
FROM (
  SELECT tenant_id, scope_id, MAX(deletion_epoch) AS max_epoch
  FROM (
    SELECT tenant_id, scope_id, deletion_epoch FROM memory.tombstones
    UNION ALL
    SELECT tenant_id, scope_id, deletion_epoch FROM memory.layer0_tombstones
    UNION ALL
    SELECT tenant_id, scope_id, deletion_epoch FROM memory.v3_tombstones
  ) all_tombstones
  GROUP BY tenant_id, scope_id
) t
WHERE s.tenant_id = t.tenant_id AND s.scope_id = t.scope_id;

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
  SELECT tenant_id, obj_type, obj_id FROM seed
  UNION
  SELECT ee.tenant_id, ee.child_type, ee.child_id
  FROM memory.evidence_edges ee
  JOIN closure c
    ON ee.tenant_id = c.tenant_id
   AND ee.parent_type = c.obj_type
   AND ee.parent_id = c.obj_id
),
-- Facts that have NO surviving independent evidence outside the deletion closure
-- are purged; facts with surviving independent sources are marked for revalidation.
purged_facts AS (
  SELECT c.tenant_id, c.obj_id AS fact_id
  FROM closure c
  WHERE c.obj_type = 'fact'
    AND NOT EXISTS (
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
    )
),
survivor_facts AS (
  SELECT c.tenant_id, c.obj_id AS fact_id
  FROM closure c
  WHERE c.obj_type = 'fact'
    AND NOT EXISTS (
      SELECT 1 FROM purged_facts pf
      WHERE pf.tenant_id = c.tenant_id AND pf.fact_id = c.obj_id
    )
),
del_embeddings AS (
  DELETE FROM memory.embedding_records er
  USING closure c
  WHERE er.tenant_id = c.tenant_id
    AND er.object_type = c.obj_type
    AND er.object_id = c.obj_id
),
del_search_docs AS (
  DELETE FROM memory.search_documents sd
  USING closure c
  WHERE sd.tenant_id = c.tenant_id
    AND sd.object_type = c.obj_type
    AND sd.object_id = c.obj_id
),
del_relations AS (
  DELETE FROM memory.relation_edges re
  USING closure c
  WHERE re.tenant_id = c.tenant_id
    AND (
      (re.source_type = c.obj_type AND re.source_id = c.obj_id)
      OR (re.target_type = c.obj_type AND re.target_id = c.obj_id)
    )
),
del_edges AS (
  DELETE FROM memory.evidence_edges ee
  USING closure c
  WHERE ee.tenant_id = c.tenant_id
    AND (
      (ee.parent_type = c.obj_type AND ee.parent_id = c.obj_id)
      OR (ee.child_type = c.obj_type AND ee.child_id = c.obj_id)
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
      epistemic_status = 'invalidated',
      retention_status = 'purged',
      recorded_to = COALESCE(f.recorded_to, clock_timestamp())
  FROM purged_facts pf
  WHERE f.tenant_id = pf.tenant_id
    AND f.fact_id = pf.fact_id
),
mark_survivors AS (
  UPDATE memory.fact_versions f
  SET epistemic_status = 'pending_revalidation'
  FROM survivor_facts sf
  WHERE f.tenant_id = sf.tenant_id
    AND f.fact_id = sf.fact_id
    AND f.recorded_to IS NULL
),
purge_model_cache AS (
  DELETE FROM memory.model_runs mr
  WHERE EXISTS (
    SELECT 1 FROM closure c
    WHERE mr.tenant_id = c.tenant_id
      AND c.obj_id = ANY(mr.input_source_ids)
  )
)
SELECT count(*) AS closure_objects_processed FROM closure;

-- Reset projection offsets so downstream indexes rebuild cleanly from post-replay state.
UPDATE memory.projection_offsets
SET contiguous_position = 0,
    completed_positions = '{}'::bigint[],
    failed_positions = '{}'::bigint[],
    last_error = 'reset_after_restore_tombstone_replay',
    updated_at = clock_timestamp();

-- Lift read barriers now that tombstone closure is applied.
UPDATE memory.scope_state
SET read_barrier_until = NULL,
    updated_at = clock_timestamp();

COMMIT;
SQL
} | docker exec -i "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1

echo "[restore] Rebuilding ParadeDB BM25 and pgvector indexes..."
docker exec "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${TARGET_DB}" -v ON_ERROR_STOP=1 \
  -c "REINDEX SCHEMA memory;"

echo "[restore] Restore + tombstone replay + index rebuild completed for '${TARGET_DB}'."
