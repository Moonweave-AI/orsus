#!/usr/bin/env bash
set -euo pipefail

# Backup PostgreSQL authoritative memory database plus an external tombstone ledger
# so restores from older snapshots can replay subsequent deletions and never resurrect
# tombstoned memories (Specification Sections 18.4, 22.4, 26.4).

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
PG_DB="${POSTGRES_DB:-agent_memory}"
BACKUP_DIR="${1:-$(cd "$(dirname "$0")" && pwd)/backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "${BACKUP_DIR}"

DUMP_FILE="${BACKUP_DIR}/agent_memory_${TIMESTAMP}.dump"
TOMBSTONE_FILE="${BACKUP_DIR}/tombstones_${TIMESTAMP}.jsonl"
MANIFEST_FILE="${BACKUP_DIR}/backup_${TIMESTAMP}.manifest.json"

echo "[backup] Dumping database '${PG_DB}' from container '${CONTAINER_NAME}'..."
docker exec "${CONTAINER_NAME}" pg_dump \
  -U "${PG_USER}" \
  -d "${PG_DB}" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=memory \
  > "${DUMP_FILE}"

echo "[backup] Exporting durable tombstone ledger to '${TOMBSTONE_FILE}'..."
HAS_V9_TOMBSTONES="$(docker exec "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${PG_DB}" -At -c "SELECT to_regclass('memory.v9_tombstones') IS NOT NULL;")"
V9_UNION_SQL=""
if [[ "${HAS_V9_TOMBSTONES}" == "t" ]]; then
  V9_UNION_SQL="UNION ALL
        SELECT
          tenant_id,
          tombstone_id,
          scope_id,
          target_type,
          target_id,
          (to_jsonb(source)->>'target_revision')::bigint AS target_revision,
          deletion_epoch,
          'v9_closure'::text AS authorized_request_id,
          'v9_closure'::text AS reason,
          deleted_at,
          '[]'::jsonb AS closure_fences
        FROM memory.v9_tombstones source"
fi
docker exec "${CONTAINER_NAME}" psql \
  -U "${PG_USER}" \
  -d "${PG_DB}" \
  -At \
  -c "SELECT COALESCE(row_to_json(t)::text, '') FROM (
        SELECT
          tenant_id,
          tombstone_id,
          scope_id,
          target_type,
          target_id,
          target_revision,
          deletion_epoch,
          authorized_request_id,
          reason,
          deleted_at,
          COALESCE(to_jsonb(source)->'closure_fences', '[]'::jsonb) AS closure_fences
        FROM memory.tombstones source
        UNION ALL
        SELECT
          tenant_id,
          tombstone_id,
          scope_id,
          target_type,
          target_id,
          NULL::bigint AS target_revision,
          deletion_epoch,
          authorized_request_id,
          reason,
          deleted_at,
          COALESCE(to_jsonb(source)->'closure_fences', '[]'::jsonb) AS closure_fences
        FROM memory.layer0_tombstones source
        UNION ALL
        SELECT
          tenant_id,
          tombstone_id,
          scope_id,
          target_type,
          target_id,
          NULL::bigint AS target_revision,
          deletion_epoch,
          authorized_request_id,
          reason,
          deleted_at,
          '[]'::jsonb AS closure_fences
        FROM memory.v3_tombstones
        ${V9_UNION_SQL}
        ORDER BY deleted_at ASC, tombstone_id ASC
      ) t;" \
  > "${TOMBSTONE_FILE}"

DUMP_SHA256="$(shasum -a 256 "${DUMP_FILE}" | awk '{print $1}')"
TOMBSTONE_SHA256="$(shasum -a 256 "${TOMBSTONE_FILE}" | awk '{print $1}')"
TOMBSTONE_COUNT="$(wc -l < "${TOMBSTONE_FILE}" | tr -d ' ')"

cat > "${MANIFEST_FILE}" <<EOF
{
  "created_at": "${TIMESTAMP}",
  "database": "${PG_DB}",
  "container": "${CONTAINER_NAME}",
  "dump_file": "$(basename "${DUMP_FILE}")",
  "dump_sha256": "${DUMP_SHA256}",
  "tombstone_file": "$(basename "${TOMBSTONE_FILE}")",
  "tombstone_sha256": "${TOMBSTONE_SHA256}",
  "tombstone_count": ${TOMBSTONE_COUNT}
}
EOF

echo "[backup] Completed:"
echo "  dump:      ${DUMP_FILE} (sha256=${DUMP_SHA256})"
echo "  tombstone: ${TOMBSTONE_FILE} (count=${TOMBSTONE_COUNT}, sha256=${TOMBSTONE_SHA256})"
echo "  manifest:  ${MANIFEST_FILE}"
