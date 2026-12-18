/* oxlint-disable typescript/require-await -- node:sqlite runs synchronously while migration API returns a Promise. */
/**
 * Idempotent, backup-first migrator from legacy Orsus `memory.sqlite` (schema v1–v8)
 * into `@moonweaveai/orsus-experimental-memory-embedded`.
 * Imports scoped facts and their control flags, episodes, procedures, graph edges,
 * entity aliases, and ingestion watermarks. Imported evidence uses the sanitized statement.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/legacy-migration
 */

import { constants, copyFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { EmbeddedMemoryError } from './errors.ts'
import {
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  mintId,
  sha256Hex,
} from './lexical.ts'
import { isPlainRecord, queryAllRows, queryOneRow } from './row-parsers.ts'
import type { EmbeddedMemoryStorage } from './storage.ts'
import { upsertMentalModelInTx } from './v3-memcells.ts'
import type {
  EpisodeRecord,
  EpistemicKind,
  EpistemicStatus,
  FactVersionRecord,
  GraphRelationEdge,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RetentionStatus,
  SourceRef,
} from './types.ts'

/** Options for {@link migrateLegacyMemorySqlite}. */
export interface LegacyMigrationOptions {
  /** Target tenant identifier in Orsus embedded storage (default `'default'`). */
  readonly tenantId?: string | undefined
  /** Force re-running migration even if a receipt for `legacyPath` already exists (default `false`). */
  readonly force?: boolean | undefined
  /** Return a clean empty report instead of throwing when `legacyPath` does not exist (default `false`). */
  readonly ignoreMissing?: boolean | undefined
  /** Explicit ISO timestamp for deterministic tests and backup naming. */
  readonly nowIso?: string | undefined
}

/** Structured summary returned by {@link migrateLegacyMemorySqlite}. */
export interface LegacyMigrationReport {
  readonly legacyPath: string
  readonly backupPath: string | null
  readonly legacySchemaVersion: number
  readonly alreadyMigrated: boolean
  readonly factsMigrated: number
  readonly episodesMigrated: number
  readonly proceduresMigrated: number
  readonly edgesMigrated: number
  readonly aliasesMigrated: number
  readonly watermarksMigrated: number
  readonly migratedAt: string
}

const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PREFIXED_UUID_PART = `(?:[a-z][a-z0-9_-]{1,24}[-_:])?${UUID_PART}`
const UUID_RE = new RegExp(UUID_PART, 'iu')
const UUID_TOKEN_RE = new RegExp(`(?<![A-Za-z0-9])${PREFIXED_UUID_PART}(?![A-Za-z0-9])`, 'giu')
const STRUCTURED_ID_ASSIGN_RE = new RegExp(
  `\\b[A-Za-z][A-Za-z0-9_]{0,24}Id\\s*[=:]\\s*(?:${UUID_PART}|[0-9a-f]{8,})\\b`,
  'giu',
)
const HEX_HASH_RE = /^[0-9a-f]{16,}$/iu
const INTERNAL_URI_MD_RE = /\[([^\]]{1,120})\]\([a-z][a-z0-9+.-]*:\/\/[^)\s]*\)?/giu
const INTERNAL_URI_BARE_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)\]]+/giu
const QUOTED_TITLE_AFTER_UUID_RE = new RegExp(
  `${PREFIXED_UUID_PART}[\\s:：—–\\-]*["“「『]([^"”」』]{1,140})["”」』]`,
  'iu',
)

/**
 * Detect whether a string is or contains an opaque machine identifier (RFC-4122 UUID, long hex hash,
 * or internal URI) that should never surface as readable prose.
 * @param value - Candidate display string.
 * @returns True when the string contains an opaque machine identifier.
 */
export function isOpaqueLegacyIdentifier(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return true
  if (UUID_RE.test(trimmed)) return true
  if (HEX_HASH_RE.test(trimmed)) return true
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed)) return true
  return false
}

/**
 * Strip opaque machine UUIDs, structured `*Id=<hex>` assignments, and internal URI links from
 * legacy statements and summaries using language-agnostic structural patterns.
 * @param text - Legacy statement, episode summary, or procedure text.
 * @returns Clean human-readable text containing zero raw UUIDs or internal URIs.
 */
export function sanitizeLegacyMemoryText(text: string): string {
  const withoutLinks = text
    .replace(INTERNAL_URI_MD_RE, '$1')
    .replace(INTERNAL_URI_BARE_RE, '')
  const cleaned = withoutLinks
    .replace(STRUCTURED_ID_ASSIGN_RE, '')
    .replace(UUID_TOKEN_RE, '')
    .replace(/\(\s*[,，、;；:：-]*\s*\)/gu, '')
    .replace(/\s*[,，、]\s*(?=[,，、。！？.!?]|$)/gu, '')
    .replace(/[ \t]+([.,;!?。，、！？])/gu, '$1')
    .replace(/^[\s:：—–\-·,，、]+/u, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()
  if (cleaned.length > 0) return cleaned
  const fallback = text.replace(UUID_TOKEN_RE, '').replace(/\s{2,}/gu, ' ').trim()
  return fallback.length > 0 ? fallback : 'Legacy memory record'
}

function extractEmbeddedRefMeta(text: string): { readonly label: string } | null {
  const match = QUOTED_TITLE_AFTER_UUID_RE.exec(text)
  const labelRaw = match?.[1]?.trim()
  if (labelRaw === undefined || labelRaw.length === 0 || isOpaqueLegacyIdentifier(labelRaw)) return null
  return { label: labelRaw }
}

function msToIso(value: unknown, fallbackIso: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  return fallbackIso
}

function nullableMsToIso(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  return null
}

function mapLegacyNamespace(scopeLayer: string | null, scopeId: string | null, resident: string): QualifiedNamespace {
  const id = scopeId !== null && scopeId.length > 0 ? scopeId : resident
  if (id.length === 0) throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Legacy memory has no scope identifier')
  switch (scopeLayer) {
    case 'session':
      return `session:${id}`
    case 'project':
      return `project:${id}`
    case 'space':
      return `team:${id}`
    case 'global':
      return `user:${id}`
    case 'agent':
    case null:
      return `agent_private:${id}`
    default:
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Unrecognized legacy memory scope')
  }
}

/** Earlier imports rewrote opaque scope IDs and used the environment prefix for global memory. */
function previousNamespace(namespace: QualifiedNamespace): string {
  const separator = namespace.indexOf(':')
  const prefix = namespace.startsWith('user:') ? 'environment' : namespace.slice(0, separator)
  const id = namespace.slice(separator + 1).trim().replaceAll(/\s+/gu, '_').replaceAll(':', '_')
  return `${prefix}:${id}`
}

function mapLegacyRelation(raw: string): GraphRelationEdge['relation'] {
  const normalized = raw.trim().toLowerCase()
  switch (normalized) {
    case 'mentions':
    case 'supports':
    case 'contradicts':
    case 'supersedes':
    case 'derived_from':
    case 'same_source':
    case 'related_to':
      return normalized
    default:
      return 'related_to'
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
}

function tableColumns(db: DatabaseSync, table: string): ReadonlySet<string> {
  if (!hasTable(db, table)) return new Set()
  const rows = queryAllRows(db, `PRAGMA table_info(${table})`)
  return new Set(rows.map(r => String(r['name'])))
}

function strVal(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function nullableStrVal(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numVal(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optionalLegacyJson(value: unknown): unknown {
  if (typeof value !== 'string' || value === '' || value === '[]' || value === '{}') return undefined
  try {
    return JSON.parse(value)
  } catch (error: unknown) {
    // The old reader treats malformed optional tags, metadata and aliases as absent.
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/** An import cites the preserved declaration, without presenting it as original conversation text. */
function prepareLegacyEvidence(db: DatabaseSync, tenantId: string) {
  const insertObservation = db.prepare(`
    INSERT INTO observations (
      tenant_id, observation_id, namespace, owner_id, session_id, sequence, source_id, source_event_id,
      dedup_key, event_time, received_at, time_basis, time_quality, speaker_id, speaker_role, source_kind,
      modality, content, content_sha256, canonical_content_sha256, original_source_id, evidence_family_id,
      idempotency_key, metadata_json
    ) VALUES (?, ?, ?, ?, ?, 1, 'orsus-bridge', ?, ?, ?, ?, 'event_timestamp', 'delayed_import',
      'legacy_memory_sqlite', 'external', 'imported_record', 'text', ?, ?, ?, ?, ?, ?, ?)`)
  const insertEvidence = db.prepare(`
    INSERT INTO evidence_edges (
      tenant_id, edge_id, namespace, parent_type, parent_id, child_type, child_id,
      relation, original_source_id, evidence_family_id, created_at
    ) VALUES (?, ?, ?, 'observation', ?, 'fact', ?, 'supports', ?, ?, ?)`)
  return (source: {
    readonly id: string
    readonly namespace: QualifiedNamespace
    readonly owner: string
    readonly key: string
    readonly family: string
    readonly valid: string
    readonly recorded: string
    readonly text: string
    readonly digest: string
    readonly factId?: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }): void => {
    const { id, namespace, owner, key, family, valid, recorded, text, digest, factId, metadata } = source
    const canonical = text.normalize('NFC').replace(/\r\n?/gu, '\n')
    insertObservation.run(tenantId, id, namespace, owner, key, key, key, valid, recorded, text, digest,
      sha256Hex(JSON.stringify([canonical, null])), key, family, key,
      JSON.stringify({ ...metadata, orsus_write_origin: 'legacy_memory_sqlite' }))
    if (factId !== undefined) {
      insertEvidence.run(tenantId, mintId('evid'), namespace, id, factId, key, family, recorded)
    }
  }
}

/**
 * Migrate an existing Orsus legacy `memory.sqlite` (v1–v8) database into an
 * {@link EmbeddedMemoryStorage} instance.
 *
 * Safety guarantees:
 * 1. Earlier receipts allow one metadata repair of matching imported rows. Current receipts skip repeated imports.
 * 2. A first import saves a timestamped `<legacyPath>.bak.<ts>` copy before reading the legacy file.
 * 3. Runs all target writes atomically inside a single `BEGIN IMMEDIATE` transaction.
 * 4. Strips raw UUIDs and `Task <uuid>` prefixes from migrated statements, summaries, and procedures.
 *
 * @param legacyPath - Filesystem path to legacy `memory.sqlite`.
 * @param target - Open {@link EmbeddedMemoryStorage} target instance.
 * @param options - Optional tenant ID, force flag, missing-file handling, and clock override.
 * @returns Migration summary with backup path and exact migrated counts.
 */
export async function migrateLegacyMemorySqlite(
  legacyPath: string,
  target: EmbeddedMemoryStorage,
  options: LegacyMigrationOptions = {},
): Promise<LegacyMigrationReport> {
  const normalizedPath = resolve(legacyPath)
  const tenantId = options.tenantId ?? 'default'
  const nowIso = options.nowIso ?? new Date().toISOString()

  let prior: LegacyMigrationReport | undefined
  if (options.force !== true) {
    const existing = target.runInTransaction(db =>
      queryOneRow(
        db,
        'SELECT backup_path, migrated_at, summary_json FROM legacy_migration_receipts WHERE legacy_path = ?',
        normalizedPath,
      ),
    )
    if (existing !== undefined) {
      const parsedRaw: unknown = JSON.parse(strVal(existing['summary_json'], '{}'))
      const parsed = isPlainRecord(parsedRaw) ? parsedRaw : {}
      prior = {
        legacyPath: normalizedPath,
        backupPath: strVal(existing['backup_path']),
        legacySchemaVersion: numVal(parsed['legacySchemaVersion'], 0),
        alreadyMigrated: true,
        factsMigrated: numVal(parsed['factsMigrated'], 0),
        episodesMigrated: numVal(parsed['episodesMigrated'], 0),
        proceduresMigrated: numVal(parsed['proceduresMigrated'], 0),
        edgesMigrated: numVal(parsed['edgesMigrated'], 0),
        aliasesMigrated: numVal(parsed['aliasesMigrated'], 0),
        watermarksMigrated: numVal(parsed['watermarksMigrated'], 0),
        migratedAt: strVal(existing['migrated_at'], nowIso),
      }
      if (numVal(parsed['migrationRevision']) >= 2) return prior
    }
  }

  if (!existsSync(normalizedPath)) {
    if (options.ignoreMissing === true) {
      return {
        legacyPath: normalizedPath,
        backupPath: null,
        legacySchemaVersion: 0,
        alreadyMigrated: false,
        factsMigrated: 0,
        episodesMigrated: 0,
        proceduresMigrated: 0,
        edgesMigrated: 0,
        aliasesMigrated: 0,
        watermarksMigrated: 0,
        migratedAt: nowIso,
      }
    }
    throw new EmbeddedMemoryError('NOT_FOUND', `Legacy memory.sqlite file does not exist: ${normalizedPath}`, {
      legacyPath: normalizedPath,
    })
  }

  const stamp = nowIso.replaceAll(/[^0-9]/gu, '').slice(0, 14) || String(Date.now())
  const basePath = `${normalizedPath}.bak.${stamp}`
  const backupPath = prior?.backupPath ?? (existsSync(basePath) ? `${basePath}.${mintId('copy')}` : basePath)
  if (prior === undefined) {
    for (const suffix of ['', '-wal', '-shm']) {
      if (suffix !== '' && !existsSync(normalizedPath + suffix)) continue
      copyFileSync(normalizedPath + suffix, backupPath + suffix, constants.COPYFILE_EXCL)
    }
  }

  const original = `${normalizedPath}.bak.${prior?.migratedAt.replaceAll(/[^0-9]/gu, '').slice(0, 14) ?? ''}`
  const readPath = prior !== undefined && original === backupPath && existsSync(original) ? original : normalizedPath
  const legacyDb = new DatabaseSync(readPath, { readOnly: true })
  try {
    legacyDb.exec('BEGIN')
    let legacySchemaVersion = 0
    if (hasTable(legacyDb, 'meta')) {
      const metaRow = queryOneRow(legacyDb, 'SELECT schema_version FROM meta WHERE singleton = 1')
      legacySchemaVersion = numVal(metaRow?.['schema_version'], 0)
    }
    if (legacySchemaVersion < 1 || legacySchemaVersion > 8) {
      throw new EmbeddedMemoryError(
        'VALIDATION_FAILED',
        `Unsupported legacy memory.sqlite schema_version ${String(legacySchemaVersion)} (expected 1..8)`,
        { legacyPath: normalizedPath, legacySchemaVersion },
      )
    }

    const factCols = tableColumns(legacyDb, 'facts')
    const factRows = hasTable(legacyDb, 'facts')
      ? queryAllRows(legacyDb, 'SELECT * FROM facts ORDER BY created_at ASC, id ASC')
      : []

    const factEntitiesByFactId = new Map<string, string[]>()
    if (hasTable(legacyDb, 'fact_entities')) {
      const feRows = queryAllRows(legacyDb, 'SELECT fact_id, entity FROM fact_entities ORDER BY fact_id ASC, position ASC')
      for (const r of feRows) {
        const fid = strVal(r['fact_id'])
        const ent = strVal(r['entity'])
        const list = factEntitiesByFactId.get(fid)
        if (list !== undefined) list.push(ent)
        else factEntitiesByFactId.set(fid, [ent])
      }
    }

    const epRows = hasTable(legacyDb, 'episodes')
      ? queryAllRows(legacyDb, 'SELECT * FROM episodes ORDER BY created_at ASC, id ASC')
      : []

    const procRows = hasTable(legacyDb, 'procedures')
      ? queryAllRows(legacyDb, 'SELECT * FROM procedures ORDER BY created_at ASC, id ASC')
      : []

    const edgeRows = hasTable(legacyDb, 'memory_edges')
      ? queryAllRows(legacyDb, 'SELECT * FROM memory_edges ORDER BY recorded_at ASC, id ASC')
      : []

    const aliasRows = hasTable(legacyDb, 'entity_aliases')
      ? queryAllRows(legacyDb, 'SELECT * FROM entity_aliases')
      : []

    const summaryRows = hasTable(legacyDb, 'entity_summaries')
      ? queryAllRows(legacyDb, 'SELECT * FROM entity_summaries')
      : []

    // Legacy summaries carry a scope identifier without a layer. Never publish an ambiguous one to a Space.
    const summaryScopes = new Map<string, QualifiedNamespace | null>()
    if (summaryRows.length > 0) {
      for (const rows of [factRows, epRows, procRows, edgeRows, aliasRows]) {
        for (const row of rows) {
          const id = strVal(row['scope_id'])
          if (id.length === 0) continue
          const ns = mapLegacyNamespace(rows === aliasRows ? 'space' : nullableStrVal(row['scope_layer']), id, id)
          const previous = summaryScopes.get(id)
          summaryScopes.set(id, previous === undefined || previous === ns ? ns : null)
        }
      }
    }

    const legacyEntityRows = hasTable(legacyDb, 'entities')
      ? queryAllRows(legacyDb, 'SELECT resident, name, aliases FROM entities')
      : []

    const watermarkRows = prior === undefined && hasTable(legacyDb, 'memory_ingestion_watermarks')
      ? queryAllRows(legacyDb, 'SELECT * FROM memory_ingestion_watermarks')
      : []

    // Identify which fact IDs were superseded by a successor fact.
    const supersededFactIds = new Set<string>()
    if (factCols.has('supersedes_fact_id')) {
      for (const r of factRows) {
        const sup = nullableStrVal(r['supersedes_fact_id'])
        if (sup !== null) supersededFactIds.add(sup)
      }
    }

    const report = target.runInTransaction((db) => {
      const insertScope = db.prepare(`INSERT OR IGNORE INTO scope_state (
        tenant_id, namespace, deletion_epoch, acl_version, read_barrier_until, ingestion_enabled, next_log_position, updated_at
      ) VALUES (?, ?, 0, 1, NULL, 1, 0, ?)`)
      const knownScopes = new Set<QualifiedNamespace>()
      const ensureScope = (ns: QualifiedNamespace): void => {
        if (knownScopes.has(ns)) return
        insertScope.run(tenantId, ns, nowIso)
        knownScopes.add(ns)
      }

      const revoked = db.prepare(`SELECT 1 FROM tombstones WHERE tenant_id = ?
        AND target_id IN (?, ?, ?, ?) LIMIT 1`)
      const isRevoked = (ns: QualifiedNamespace, id: string | null = null, sourceId: string | null = null): boolean =>
        revoked.get(tenantId, ns, prior === undefined ? null : previousNamespace(ns), id, sourceId) !== undefined

      // doc_key is unindexed in FTS5. Only a repair can replace a previously indexed row.
      const previousFtsRows = new Map<string, number>()
      if (prior !== undefined) {
        for (const row of db.prepare('SELECT rowid, doc_key FROM memory_fts WHERE tenant_id = ?').iterate(tenantId)) {
          previousFtsRows.set(strVal(row['doc_key']), numVal(row['rowid']))
        }
      }
      const deleteFts = db.prepare('DELETE FROM memory_fts WHERE rowid = ?')
      const insertFts = db.prepare(`INSERT INTO memory_fts (
        doc_key, tenant_id, namespace, object_kind, object_id, revision, chunk_start, chunk_end, cjk_text, code_text
      ) VALUES (?, ?, ?, ?, ?, ?, '', '', ?, ?)`)
      const upsertFts = (
        ns: QualifiedNamespace,
        kind: 'fact' | 'episode' | 'procedure',
        objectId: string,
        revision: number,
        text: string,
      ): void => {
        const docKey = `${kind}:${objectId}:v${String(revision)}`
        const rowId = previousFtsRows.get(docKey)
        if (rowId !== undefined) deleteFts.run(rowId)
        const cjk = buildCjkLexicalIndexText(text, target.getResolvedSpec().ftsTokenizer)
        const code = buildCodeIdentifierIndexText(text)
        if (cjk.length === 0 && code.length === 0) return
        insertFts.run(docKey, tenantId, ns, kind, objectId, revision, cjk, code)
      }

      const insertEvidence = prepareLegacyEvidence(db, tenantId)
      const pauseFact = db.prepare(`INSERT OR IGNORE INTO fact_controls (tenant_id, namespace, fact_id, paused, updated_at)
        VALUES (?, ?, ?, 1, ?)`)
      const canRepairFact = db.prepare(`
        SELECT 1 FROM fact_versions f
        WHERE tenant_id = ? AND fact_id = ? AND revision = 1 AND namespace = ?
          AND statement = ? AND recorded_from = ? AND recorded_to IS NULL
          AND retention_status IN ('active', 'archived')
          AND json_extract(record_json, '$.qualifiers.migrated_from') = 'legacy_memory_sqlite'
          AND json_extract(record_json, '$.qualifiers.legacy_trust') = ?
          AND json_array_length(record_json, '$.source_refs') = 0
          AND NOT EXISTS (SELECT 1 FROM fact_versions newer
            WHERE newer.tenant_id = f.tenant_id AND newer.fact_id = f.fact_id AND newer.revision > 1)`)
      const insertFact = db.prepare(`
        INSERT INTO fact_versions (
          tenant_id, fact_id, revision, namespace, slot_key, proposition_key, cardinality,
          subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
          valid_from, valid_to, recorded_from, recorded_to, supersedes_fact_id, mandatory_constraint,
          embedding_space_id, needs_revalidation, record_json, is_latest
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 0, ?, ?)
        ON CONFLICT (tenant_id, fact_id, revision) DO UPDATE SET
          namespace = excluded.namespace, slot_key = excluded.slot_key, proposition_key = excluded.proposition_key,
          epistemic_kind = excluded.epistemic_kind, retention_status = excluded.retention_status,
          record_json = excluded.record_json, is_latest = excluded.is_latest WHERE ?`)
      let factsMigrated = 0
      for (const r of factRows) {
        const factId = strVal(r['id'])
        const resident = strVal(r['resident'], 'default')
        const scopeLayer = factCols.has('scope_layer') ? nullableStrVal(r['scope_layer']) : null
        const scopeId = factCols.has('scope_id') ? nullableStrVal(r['scope_id']) : null
        const namespace = mapLegacyNamespace(scopeLayer, scopeId, resident)
        const observationId = `obs_legacy_${sha256Hex(factId)}`
        if (isRevoked(namespace, factId, observationId)) continue

        const rawStatement = strVal(r['statement'])
        const embeddedRef = extractEmbeddedRefMeta(rawStatement)
        const cleanStatement = sanitizeLegacyMemoryText(rawStatement)

        const rawEntity = (factCols.has('entity') ? nullableStrVal(r['entity']) : null)
          ?? factEntitiesByFactId.get(factId)?.[0]
          ?? embeddedRef?.label
          ?? resident
        const subjectId = isOpaqueLegacyIdentifier(rawEntity)
          ? (embeddedRef?.label ?? 'legacy_entity')
          : sanitizeLegacyMemoryText(rawEntity)
        const rawPredicate = (factCols.has('predicate') ? nullableStrVal(r['predicate']) : null) ?? 'statement'
        const predicate = isOpaqueLegacyIdentifier(rawPredicate) ? 'statement' : rawPredicate.trim()

        const trust = strVal(r['trust'], 'internal')
        const epistemicKind: EpistemicKind =
          trust === 'verified' ? 'observed_fact' : trust === 'internal' ? 'reported_fact' : 'inference'
        const invalidAtIso = nullableMsToIso(r['invalid_at'])
        const epistemicStatus: EpistemicStatus = invalidAtIso !== null
          ? (supersededFactIds.has(factId) ? 'superseded' : 'invalidated')
          : (trust === 'untrusted' ? 'hypothesis' : 'supported')

        const archivedAt = nullableMsToIso(r['archived_at'])
        const pausedAt = factCols.has('paused_at') ? r['paused_at'] : null
        const retentionStatus: RetentionStatus = archivedAt == null ? 'active' : 'archived'

        const pinned = factCols.has('pinned') && numVal(r['pinned'], 0) === 1
        const validFromIso = msToIso(r['valid_from'], nowIso)
        const recordedFromIso = msToIso(r['created_at'], validFromIso)
        if (prior !== undefined && canRepairFact.get(tenantId, factId, previousNamespace(namespace),
          cleanStatement, recordedFromIso, trust) === undefined) continue
        ensureScope(namespace)
        const supersedesFactId = factCols.has('supersedes_fact_id') ? nullableStrVal(r['supersedes_fact_id']) : null
        const kind = factCols.has('kind') ? strVal(r['kind'], 'fact') : 'fact'
        const conflictKey = factCols.has('conflict_key') ? nullableStrVal(r['conflict_key']) : null
        const slotSeed = conflictKey ?? `${subjectId}|${predicate}|${factId}`
        const slotKey = `slot_${sha256Hex(`${namespace}:${slotSeed}`).slice(0, 24)}`
        const propKey = `prop_${sha256Hex(`${slotKey}:${cleanStatement}`).slice(0, 24)}`

        const sourceSession = strVal(r['source_session'], 'session')
        const sourceSeq = numVal(r['source_seq'])
        const family = `legacy:${sourceSession}:${String(sourceSeq)}`
        const sourceKey = `legacy:fact:${factId}`
        const sourceRef: SourceRef = {
          observation_id: observationId,
          original_source_id: sourceKey,
          evidence_family_id: family,
          start: 0,
          end: Array.from(cleanStatement).length,
          source_content_hash: sha256Hex(cleanStatement),
          source_coordinate_space: 'literal_v2',
        }
        const tags = optionalLegacyJson(r['tags_json'])
        const metadata = optionalLegacyJson(r['metadata_json'])
        const qualifiers: Record<string, unknown> = {
          migrated_from: 'legacy_memory_sqlite',
          legacy_schema_version: legacySchemaVersion,
          legacy_trust: trust,
          trust,
          memory_kind: kind,
          source_session: sourceSession,
          source_seq: sourceSeq,
          entities: factEntitiesByFactId.get(factId)?.filter(name => !isOpaqueLegacyIdentifier(name))
            .map(sanitizeLegacyMemoryText) ?? [subjectId],
          tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '') : [],
          ...(isPlainRecord(metadata) ? {
            metadata: Object.fromEntries(Object.entries(metadata).filter(([, value]) =>
              typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')),
          } : {}),
          ...(archivedAt === null ? {} : { legacy_archived_at: archivedAt }),
          ...(factCols.has('access_count') ? { legacy_access_count: numVal(r['access_count']) } : {}),
          ...(embeddedRef === null ? {} : { embedded_reference: embeddedRef }),
        }

        const record: FactVersionRecord = {
          fact_id: factId,
          revision: 1,
          tenant_id: tenantId,
          namespace,
          slot_key: slotKey,
          proposition_key: propKey,
          cardinality: conflictKey !== null ? 'single' : 'multiple',
          subject_id: subjectId,
          predicate,
          value: cleanStatement,
          qualifiers,
          polarity: 'positive',
          modality: pinned ? 'must' : 'fact',
          category: kind,
          epistemic_kind: epistemicKind,
          epistemic_status: epistemicStatus,
          retention_status: retentionStatus,
          statement: cleanStatement,
          valid_from: validFromIso,
          valid_to: invalidAtIso,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          recorded_from: recordedFromIso,
          recorded_to: null,
          source_refs: [sourceRef],
          independent_evidence_families: [family],
          fact_confidence: null,
          confidence_kind: 'not_calibrated',
          supersedes_fact_id: supersedesFactId,
          mandatory_constraint: pinned,
          model_run_id: null,
          embedding_space_id: null,
        }

        const inserted = insertFact.run(
          tenantId,
          record.fact_id,
          record.namespace,
          record.slot_key,
          record.proposition_key,
          record.cardinality,
          record.subject_id,
          record.predicate,
          record.epistemic_kind,
          record.epistemic_status,
          record.retention_status,
          record.statement,
          record.valid_from,
          record.valid_to,
          record.recorded_from,
          record.supersedes_fact_id,
          record.mandatory_constraint ? 1 : 0,
          JSON.stringify(record),
          Number(record.valid_to === null),
          Number(prior !== undefined),
        )
        if (inserted.changes === 0) continue
        insertEvidence({
          id: observationId, namespace, owner: resident, key: sourceKey, family, valid: validFromIso,
          recorded: recordedFromIso, text: cleanStatement, digest: sourceRef.source_content_hash, factId,
        })
        if (pausedAt != null) pauseFact.run(tenantId, namespace, factId, msToIso(pausedAt, nowIso))
        upsertFts(namespace, 'fact', record.fact_id, 1, `${record.subject_id} ${record.predicate} ${record.statement}`)
        factsMigrated += 1
      }

      let episodesMigrated = 0
      const epCols = tableColumns(legacyDb, 'episodes')
      for (const r of epRows) {
        const episodeId = strVal(r['id'])
        const resident = strVal(r['resident'], 'default')
        const scopeLayer = epCols.has('scope_layer') ? nullableStrVal(r['scope_layer']) : null
        const scopeId = epCols.has('scope_id') ? nullableStrVal(r['scope_id']) : null
        const namespace = mapLegacyNamespace(scopeLayer, scopeId, resident)
        if (isRevoked(namespace, episodeId)) continue
        ensureScope(namespace)

        const cleanSummary = sanitizeLegacyMemoryText(strVal(r['summary']))
        const createdAtIso = msToIso(r['created_at'], nowIso)
        const fromSeq = numVal(r['from_seq'], 0)
        const toSeq = Math.max(fromSeq, numVal(r['to_seq'], fromSeq))
        const title = cleanSummary.slice(0, 80)

        const episode: EpisodeRecord = {
          episode_id: episodeId,
          revision: 1,
          tenant_id: tenantId,
          namespace,
          session_id: strVal(r['session'], 'legacy_session'),
          span_id: `legacy_span_${episodeId}`,
          start_seq: fromSeq,
          end_seq: toSeq,
          observation_ids: [],
          title,
          prediction_cue_title: title,
          summary: cleanSummary,
          summary_claims: [],
          entities: [],
          key_identifiers: [],
          time_anchors: [],
          unresolved: [],
          search_text: cleanSummary,
          content_hash: sha256Hex(cleanSummary),
          processing_status: 'consolidated',
          retention_status: 'active',
          embedding_space_id: null,
          chunks: [],
          multimodal_refs: [],
          fsrs_state: null,
          model_run_ids: [],
          event_start_time: createdAtIso,
          event_end_time: createdAtIso,
          created_at: createdAtIso,
        }

        if (prior !== undefined) {
          if (previousNamespace(namespace) === namespace || db.prepare(`
            UPDATE episodes SET namespace = ?, record_json = json_set(record_json, '$.namespace', ?)
            WHERE tenant_id = ? AND namespace = ? AND episode_id = ? AND revision = 1 AND retention_status = 'active'
            AND json_extract(record_json, '$.span_id') = ? AND json_extract(record_json, '$.content_hash') = ?`)
            .run(namespace, namespace, tenantId, previousNamespace(namespace), episodeId,
              episode.span_id, episode.content_hash).changes === 0) continue
        } else if (db.prepare(
          `INSERT INTO episodes (
             tenant_id, episode_id, revision, namespace, session_id, retention_status, embedding_space_id, created_at, record_json
           ) VALUES (?, ?, 1, ?, ?, 'active', NULL, ?, ?)
           ON CONFLICT (tenant_id, episode_id, revision) DO NOTHING`,
        ).run(tenantId, episode.episode_id, namespace, episode.session_id, createdAtIso, JSON.stringify(episode)).changes === 0) continue
        upsertFts(namespace, 'episode', episode.episode_id, 1, cleanSummary)
        episodesMigrated += 1
      }

      let proceduresMigrated = 0
      const procCols = tableColumns(legacyDb, 'procedures')
      for (const r of procRows) {
        const procId = strVal(r['id'])
        const resident = strVal(r['resident'], 'default')
        const scopeLayer = procCols.has('scope_layer') ? nullableStrVal(r['scope_layer']) : null
        const scopeId = procCols.has('scope_id') ? nullableStrVal(r['scope_id']) : null
        const namespace = mapLegacyNamespace(scopeLayer, scopeId, resident)
        if (isRevoked(namespace, procId)) continue
        ensureScope(namespace)

        const trust = strVal(r['trust'], 'internal')
        const isVerified = trust === 'verified'
        const createdAtIso = msToIso(r['created_at'], nowIso)
        const updatedAtIso = nullableMsToIso(r['last_outcome_at']) ?? createdAtIso
        const goalType = sanitizeLegacyMemoryText(strVal(r['name'], 'legacy_procedure'))
        const cleanDesc = sanitizeLegacyMemoryText(strVal(r['description']))
        const cleanSkill = sanitizeLegacyMemoryText(strVal(r['skill']))

        const proc: ProceduralMemoryRecord = {
          procedure_id: procId,
          revision: 1,
          tenant_id: tenantId,
          namespace,
          goal_type: goalType,
          preconditions: cleanDesc.length > 0 ? [cleanDesc] : [],
          environment_fingerprint: 'orsus_legacy_migrated',
          tool_contract: {},
          steps: cleanSkill.length > 0 ? [cleanSkill] : [goalType],
          postconditions: [],
          failure_signals: [],
          recovery: [],
          support_runs: [],
          counterexamples: [],
          validation_status: isVerified ? 'sandbox_validated' : 'candidate',
          validated_by_principal_id: isVerified ? 'legacy_migration_verified' : null,
          cost_estimate: { estimated_tokens: 0, estimated_ms: 0, source: 'legacy_migration' },
          policy_requirements: [],
          retention_status: 'active',
          created_at: createdAtIso,
          updated_at: updatedAtIso,
        }

        if (prior !== undefined) {
          if (previousNamespace(namespace) === namespace || db.prepare(`
            UPDATE procedure_versions SET namespace = ?, record_json = json_set(record_json, '$.namespace', ?)
            WHERE tenant_id = ? AND namespace = ? AND procedure_id = ? AND retention_status = 'active'
            AND environment_fingerprint = ? AND goal_type = ?`)
            .run(namespace, namespace, tenantId, previousNamespace(namespace), procId,
              proc.environment_fingerprint, goalType).changes === 0) continue
        } else if (db.prepare(
          `INSERT INTO procedure_versions (
             tenant_id, procedure_id, revision, namespace, goal_type, environment_fingerprint,
             validation_status, validated_by_principal_id, retention_status, record_json, updated_at
           ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'active', ?, ?)
           ON CONFLICT (tenant_id, procedure_id, revision) DO NOTHING`,
        ).run(
          tenantId,
          proc.procedure_id,
          namespace,
          proc.goal_type,
          proc.environment_fingerprint,
          proc.validation_status,
          proc.validated_by_principal_id,
          JSON.stringify(proc),
          updatedAtIso,
        ).changes === 0) continue
        upsertFts(namespace, 'procedure', proc.procedure_id, 1, `${proc.goal_type} ${cleanDesc} ${cleanSkill}`)
        proceduresMigrated += 1
      }

      let edgesMigrated = 0
      for (const r of edgeRows) {
        const edgeId = strVal(r['id'])
        const resident = strVal(r['resident'], 'default')
        const namespace = mapLegacyNamespace(nullableStrVal(r['scope_layer']), nullableStrVal(r['scope_id']), resident)
        ensureScope(namespace)
        const rawSource = strVal(r['source_entity'])
        const rawTarget = strVal(r['target_entity'])
        const sourceId = isOpaqueLegacyIdentifier(rawSource) ? `entity_${sha256Hex(rawSource).slice(0, 12)}` : sanitizeLegacyMemoryText(rawSource)
        const targetId = isOpaqueLegacyIdentifier(rawTarget) ? `entity_${sha256Hex(rawTarget).slice(0, 12)}` : sanitizeLegacyMemoryText(rawTarget)
        const label = sanitizeLegacyMemoryText(strVal(r['relation']))
        const factId = nullableStrVal(r['fact_id'])
        if (isRevoked(namespace, factId)) continue
        if (factId !== null && db.prepare(
          `SELECT 1 FROM fact_versions WHERE tenant_id = ? AND namespace = ? AND fact_id = ?
           AND retention_status NOT IN ('purged', 'tombstoned') LIMIT 1`,
        ).get(tenantId, namespace, factId) === undefined) continue
        const recordedFrom = msToIso(r['recorded_at'], nowIso)
        if (prior !== undefined) {
          if (previousNamespace(namespace) !== namespace) {
            db.prepare(`UPDATE relation_edges SET namespace = ?, edge_json = json_set(edge_json, '$.namespace', ?)
              WHERE tenant_id = ? AND namespace = ? AND edge_id = ? AND recorded_from = ? AND retention_status = 'active'`)
              .run(namespace, namespace, tenantId, previousNamespace(namespace), edgeId, recordedFrom)
          }
          continue
        }
        const invalidatedAt = nullableMsToIso(r['invalidated_at'])
        const invalidationRecordedAt = nullableMsToIso(r['invalidation_recorded_at'])
        const edge: GraphRelationEdge = {
          edge_id: edgeId,
          tenant_id: tenantId,
          namespace,
          source_id: sourceId,
          target_id: targetId,
          relation: mapLegacyRelation(label),
          label,
          ...(factId === null ? {} : { fact_id: factId }),
          ...(r['multi_valued'] === undefined ? {} : { multi_valued: numVal(r['multi_valued'], 0) === 1 }),
          ...(invalidatedAt === null ? {} : {
            invalidated_at: invalidatedAt,
            invalidation_recorded_at: invalidationRecordedAt ?? recordedFrom,
          }),
          valid_from: msToIso(r['valid_from'], nowIso),
          valid_to: nullableMsToIso(r['valid_to']),
          recorded_from: recordedFrom,
          recorded_to: null,
          epistemic_status: 'supported',
          retention_status: 'active',
          source_refs: [],
          weight: numVal(r['weight'], 1),
        }
        const inserted = db.prepare(
          `INSERT INTO relation_edges (
             tenant_id, edge_id, namespace, source_id, target_id, relation, epistemic_status,
             retention_status, valid_from, valid_to, recorded_from, recorded_to, weight, edge_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, ?, ?)
           ON CONFLICT (tenant_id, edge_id) DO NOTHING`,
        ).run(
          tenantId,
          edge.edge_id,
          namespace,
          edge.source_id,
          edge.target_id,
          edge.relation,
          edge.epistemic_status,
          edge.valid_from,
          edge.valid_to,
          edge.recorded_from,
          edge.weight,
          JSON.stringify(edge),
        )
        edgesMigrated += Number(inserted.changes)
      }

      let aliasesMigrated = 0
      const insertAlias = db.prepare(
        `INSERT OR IGNORE INTO entity_aliases (
           tenant_id, namespace, entity_id, normalized_alias, raw_alias, entity_type, created_at
         ) VALUES (?, ?, ?, ?, ?, 'legacy_entity', ?)`,
      )
      for (const r of aliasRows) {
        const scopeId = strVal(r['scope_id'], 'default')
        const namespace = mapLegacyNamespace('space', scopeId, scopeId)
        if (isRevoked(namespace)) continue
        ensureScope(namespace)
        const canonical = sanitizeLegacyMemoryText(strVal(r['canonical_name']))
        const aliasName = sanitizeLegacyMemoryText(strVal(r['alias_name']))
        const aliasKey = strVal(r['alias_key'], aliasName.toLowerCase())
        if (prior !== undefined) {
          const old = previousNamespace(mapLegacyNamespace('agent', scopeId, scopeId))
          const previousAlias = db.prepare(`DELETE FROM entity_aliases WHERE tenant_id = ? AND namespace = ?
            AND entity_id = ? AND normalized_alias = ? AND raw_alias = ? AND entity_type = 'legacy_entity' AND created_at = ?`)
          if (previousAlias.run(tenantId, old, canonical, aliasKey, aliasName, strVal(r['created_at'])).changes === 0) continue
        }
        const res = insertAlias.run(tenantId, namespace, canonical, aliasKey, aliasName, strVal(r['created_at'], nowIso))
        if (Number(res.changes) > 0) aliasesMigrated += 1
      }
      for (const r of legacyEntityRows) {
        const resident = strVal(r['resident'], 'default')
        const namespace = mapLegacyNamespace('agent', resident, resident)
        if (isRevoked(namespace) || prior !== undefined && previousNamespace(namespace) === namespace) continue
        ensureScope(namespace)
        const canonical = sanitizeLegacyMemoryText(strVal(r['name']))
        const parsedAliases = optionalLegacyJson(r['aliases'])
        if (Array.isArray(parsedAliases)) {
          for (const a of parsedAliases) {
            if (typeof a !== 'string' || a.trim().length === 0) continue
            const cleanAlias = sanitizeLegacyMemoryText(a)
            if (prior !== undefined) {
              const previousAlias = db.prepare(`DELETE FROM entity_aliases WHERE tenant_id = ? AND namespace = ?
                AND entity_id = ? AND raw_alias = ? AND entity_type = 'legacy_entity' AND created_at = ?`)
              if (previousAlias.run(tenantId, previousNamespace(namespace), canonical, cleanAlias, prior.migratedAt).changes === 0) continue
            }
            const res = insertAlias.run(tenantId, namespace, canonical, cleanAlias.toLowerCase(), cleanAlias, nowIso)
            if (Number(res.changes) > 0) aliasesMigrated += 1
          }
        }
      }

      let watermarksMigrated = 0
      for (const r of watermarkRows) {
        const sourceKind = strVal(r['source_kind'])
        const sourceId = strVal(r['source_id'])
        db.prepare(
          `INSERT INTO audit_log (tenant_id, audit_id, namespace, actor_id, action_type, target_id, detail_json, created_at)
           VALUES (?, ?, NULL, 'legacy_migration', 'legacy_ingestion_watermark', ?, ?, ?)`,
        ).run(
          tenantId,
          mintId('aud'),
          `${sourceKind}:${sourceId}`,
          JSON.stringify({
            source_kind: sourceKind,
            source_id: sourceId,
            revision: strVal(r['revision']),
            ingested_at: strVal(r['ingested_at']),
          }),
          nowIso,
        )
        watermarksMigrated += 1
      }

      for (const row of summaryRows) {
        const scopeId = strVal(row['scope_id'])
        const namespace = summaryScopes.get(scopeId)
        const name = strVal(row['entity_name']).trim()
        const summary = strVal(row['summary']).trim()
        if (!namespace || isOpaqueLegacyIdentifier(name) || summary.length === 0) continue
        const modelKey = `entity:studio:${sha256Hex(name.normalize('NFKC').trim().toLowerCase())}`
        const key = `legacy:entity:${sha256Hex(JSON.stringify([namespace, modelKey]))}`
        const observationId = `obs_${key}`
        if (isRevoked(namespace, observationId) || db.prepare(`
          SELECT 1 FROM mental_models WHERE tenant_id = ? AND namespace = ? AND model_key = ?
          UNION ALL SELECT 1 FROM scope_state WHERE tenant_id = ? AND namespace = ? AND deletion_epoch > 0`)
          .get(tenantId, namespace, modelKey, tenantId, namespace) !== undefined) continue
        ensureScope(namespace)
        const content = sanitizeLegacyMemoryText(summary)
        const updatedAt = msToIso(row['updated_at'], nowIso)
        const digest = sha256Hex(content)
        insertEvidence({
          id: observationId, namespace, owner: scopeId, key, family: key, valid: updatedAt, recorded: updatedAt,
          text: content, digest,
          metadata: { entity_type: strVal(row['entity_type']), mention_count: numVal(row['mention_count'], 1) },
        })
        upsertMentalModelInTx(db, target.getResolvedSpec(), {
          tenant_id: tenantId, namespace, model_id: mintId('mm'), model_key: modelKey, model_kind: 'entity',
          title: name, content, content_hash: digest, updated_at: updatedAt, version: 1, dirty: false,
          source_fact_ids: [], source_memcell_ids: [], source_observation_ids: [observationId], embedding_space_id: '',
        })
      }

      const finalReport: LegacyMigrationReport = prior ?? {
        legacyPath: normalizedPath,
        backupPath,
        legacySchemaVersion,
        alreadyMigrated: false,
        factsMigrated,
        episodesMigrated,
        proceduresMigrated,
        edgesMigrated,
        aliasesMigrated,
        watermarksMigrated,
        migratedAt: nowIso,
      }

      db.prepare(
        `INSERT INTO legacy_migration_receipts (legacy_path, backup_path, migrated_at, summary_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (legacy_path)
         DO UPDATE SET backup_path = excluded.backup_path, migrated_at = excluded.migrated_at, summary_json = excluded.summary_json`,
      ).run(normalizedPath, backupPath, finalReport.migratedAt, JSON.stringify({ ...finalReport, migrationRevision: 2 }))

      return finalReport
    })

    return report
  } finally {
    legacyDb.close()
  }
}
