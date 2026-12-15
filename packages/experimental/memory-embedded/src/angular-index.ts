/**
 * Versioned SQLite angular candidate search using random projections and prefix-ordered B-trees.
 * @see https://www.cs.princeton.edu/courses/archive/spring06/cos592/bib/LSHForest-bawa05.pdf
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { ResolvedEmbeddedAngularSearchSpec } from './config.ts'
import { decodeVectorFloat32Blob, passageTimeSql } from './lexical.ts'
import { colNumber, colString } from './row-parsers.ts'
import type { MentalModelKind, PassageDenseSearchInput } from './types.ts'

// Changing these format constants or the coefficient sequence requires a rebuilt index generation.
/** Fixed signature band count for the version-1 storage format. */
export const ANGULAR_INDEX_BAND_COUNT = 4
const SIGNATURE_BITS = 16
const SIGNATURE_MAX = (1 << SIGNATURE_BITS) - 1
const PROJECTION_SEED = 0x6d2b79f5

/** Schema for angular signatures and their original vector identities. */
export const ANGULAR_INDEX_SCHEMA = `
CREATE TABLE IF NOT EXISTS angular_vector_index_v1 (
  tenant_id          TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  embedding_space_id TEXT NOT NULL,
  vector_kind        TEXT NOT NULL CHECK (vector_kind IN ('fact', 'episode', 'procedure', 'passage', 'memcell', 'mental_model')),
  band               INTEGER NOT NULL CHECK (band >= 0 AND band < ${String(ANGULAR_INDEX_BAND_COUNT)}),
  signature          INTEGER NOT NULL CHECK (signature >= 0 AND signature <= ${String(SIGNATURE_MAX)}),
  object_id          TEXT NOT NULL,
  revision           INTEGER NOT NULL CHECK (revision >= 1),
  chunk_index        INTEGER NOT NULL CHECK (chunk_index >= 0),
  PRIMARY KEY (tenant_id, namespace, embedding_space_id, vector_kind, band, signature, object_id, revision, chunk_index)
) STRICT, WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS angular_vector_index_v1_identity
  ON angular_vector_index_v1 (tenant_id, vector_kind, object_id, revision, chunk_index, embedding_space_id, namespace);
`

/** Original SQLite vector family, partitioned separately in the angular index. */
export type AngularVectorKind = 'fact' | 'episode' | 'procedure' | 'passage' | 'memcell' | 'mental_model'

/** Scoped identity used to load the authoritative vector before cosine scoring. */
export interface AngularVectorKey {
  readonly namespace: string
  readonly kind: AngularVectorKind
  readonly objectId: string
  readonly revision: number
  readonly chunkIndex: number
}

interface AngularSearchInput {
  readonly tenantId: string
  readonly namespaces: readonly string[]
  readonly spaceId: string
  readonly kinds: readonly AngularVectorKind[]
  readonly sourceAtomsOnly?: true | undefined
  readonly sourcePassageView?: Pick<PassageDenseSearchInput,
    'session_id' | 'valid_time' | 'recorded_time_cutoff' | 'source_model_fingerprint'> | undefined
  readonly excludeMentalModelKinds?: readonly MentalModelKind[] | undefined
  readonly sceneDocumentsOnly?: true | undefined
  readonly excludeSceneDocuments?: true | undefined
  readonly queryVector: readonly number[]
  readonly effort: Pick<ResolvedEmbeddedAngularSearchSpec, 'probesPerSide' | 'candidateLimit'> & {
    readonly exactScanMaxVectors?: number | undefined
  }
  readonly candidateAllowed?: ((key: AngularVectorKey) => boolean) | undefined
}

interface ScoredKey {
  readonly key: AngularVectorKey
  prefixLength: number
  hits: number
}

// Cache coefficient data for one active dimension. The cache holds no vector contents or identities.
let cachedPlanes: { readonly dimensions: number; readonly coefficients: Int16Array } | undefined

function projectionPlanes(dimensions: number): Int16Array {
  if (cachedPlanes?.dimensions === dimensions) return cachedPlanes.coefficients
  const coefficients = new Int16Array(dimensions * SIGNATURE_BITS * ANGULAR_INDEX_BAND_COUNT)
  // Marsaglia xorshift32 with an output scramble. This sequence is part of the v1 disk format.
  let state = PROJECTION_SEED
  for (let index = 0; index < coefficients.length; index += 1) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    const word = Math.imul(state, 0x9e3779bb)
    // Center the sum of four uniform bytes. Integer weights keep the format independent of libm.
    coefficients[index] = (word & 0xff) + ((word >>> 8) & 0xff) + ((word >>> 16) & 0xff) + (word >>> 24) - 510
  }
  cachedPlanes = { dimensions, coefficients }
  return coefficients
}

function angularSignatures(vector: Float32Array): readonly number[] {
  const dimensions = vector.length
  if (dimensions === 0 || !vector.every(Number.isFinite)) return []
  const planes = projectionPlanes(dimensions)
  const signatures: number[] = []
  let coefficientIndex = 0
  for (let band = 0; band < ANGULAR_INDEX_BAND_COUNT; band += 1) {
    let signature = 0
    for (let bit = 0; bit < SIGNATURE_BITS; bit += 1) {
      let dot = 0
      for (let index = 0; index < dimensions; index += 1) {
        dot += (vector[index] ?? 0) * (planes[coefficientIndex] ?? 0)
        coefficientIndex += 1
      }
      signature = (signature << 1) | Number(dot >= 0)
    }
    signatures.push(signature)
  }
  return signatures
}

/**
 * Compute v1 angular signatures from the stored little-endian float32 representation.
 * @param blob - Original vector bytes from a SQLite embedding table.
 * @returns A four-band signature, or an empty array for an invalid vector encoding.
 */
export function angularSignaturesFromBlob(blob: Uint8Array): readonly number[] {
  const vector = decodeVectorFloat32Blob(blob)
  return vector === null ? [] : angularSignatures(Float32Array.from(vector))
}

const PARTITION = `FROM angular_vector_index_v1
    WHERE tenant_id = ? AND namespace = ? AND embedding_space_id = ? AND vector_kind = ? AND band = ?`

function directionalProbes(partition: string) {
  return {
    predecessor: `SELECT signature, object_id, revision, chunk_index ${partition} AND signature < ?
      ORDER BY signature DESC, object_id DESC, revision DESC, chunk_index DESC LIMIT ?`,
    successor: `SELECT signature, object_id, revision, chunk_index ${partition} AND signature >= ?
      ORDER BY signature, object_id, revision, chunk_index LIMIT ?`,
  }
}

/** Predecessor and successor seeks with deterministic tie order matching the table primary key. */
export const ANGULAR_PROBE_SQL = directionalProbes(PARTITION)

const SOURCE_PASSAGE_PARTITION = `FROM angular_vector_index_v1 INDEXED BY angular_vector_index_v1_source_passage
    WHERE tenant_id = ? AND namespace = ? AND embedding_space_id = ? AND vector_kind = ? AND band = ?
      AND source_atom = 1 AND vector_kind = 'passage'`

/** Source-only seeks against the partial angular index for canonical passages. */
export const SOURCE_ANGULAR_PROBE_SQL = directionalProbes(SOURCE_PASSAGE_PARTITION)

/**
 * Build directional source probes with authoritative eligibility applied before each probe limit.
 * @param view - Scope-independent filters evaluated on the authoritative source row.
 * @param dimensions - Dimension of the selected query encoder.
 * @returns SQL in existing angular index order and its bound eligibility values.
 */
export function sourcePassageAngularProbes(view: NonNullable<AngularSearchInput['sourcePassageView']>, dimensions: number): {
  readonly sql: typeof SOURCE_ANGULAR_PROBE_SQL
  readonly partition: string
  readonly args: readonly SQLInputValue[]
} {
  const time = passageTimeSql(
    'rp.recorded_at', 'COALESCE(rp.event_time, rp.recorded_at)', 'COALESCE(rp.event_time, rp.recorded_at)',
    view.valid_time, view.recorded_time_cutoff,
  )
  const partition = `${SOURCE_PASSAGE_PARTITION} AND EXISTS (
    SELECT 1 FROM raw_passages rp
    JOIN observations o ON o.tenant_id = rp.tenant_id AND o.namespace = rp.namespace
      AND o.observation_id = rp.observation_id
    JOIN passage_embeddings e ON e.tenant_id = rp.tenant_id AND e.namespace = rp.namespace
      AND e.passage_id = rp.passage_id AND e.embedding_space_id = angular_vector_index_v1.embedding_space_id
    WHERE rp.tenant_id = angular_vector_index_v1.tenant_id
      AND rp.namespace = angular_vector_index_v1.namespace AND rp.passage_id = angular_vector_index_v1.object_id
      AND rp.source_atom = 1 AND rp.retention_status = 'active'
      AND o.parent_observation_id IS NULL AND o.retention_status = 'active'
      AND e.observation_id = rp.observation_id AND e.dimensions = ?
      AND substr(e.model_fingerprint, 1, length('source-encoder:v1:')) = 'source-encoder:v1:'
      ${view.source_model_fingerprint === undefined ? '' : 'AND e.model_fingerprint = ?'}
      ${view.session_id === undefined ? '' : 'AND rp.session_id = ?'}
      ${time.clause}
      AND NOT EXISTS (SELECT 1 FROM tombstones t WHERE t.tenant_id = rp.tenant_id
        AND t.target_id IN (rp.namespace, rp.observation_id, o.original_source_id, rp.passage_id))
      AND NOT EXISTS (SELECT 1 FROM layer0_tombstones t WHERE t.tenant_id = rp.tenant_id
        AND t.target_type = 'passage' AND t.target_id = rp.passage_id)
  )`
  return {
    sql: directionalProbes(partition),
    partition,
    args: [dimensions,
      ...(view.source_model_fingerprint === undefined ? [] : [view.source_model_fingerprint]),
      ...(view.session_id === undefined ? [] : [view.session_id]),
      ...time.values],
  }
}

const MENTAL_MODEL_PARTITION = `${PARTITION} AND EXISTS (
    SELECT 1 FROM mental_models mm
    WHERE mm.tenant_id = angular_vector_index_v1.tenant_id AND mm.namespace = angular_vector_index_v1.namespace
      AND mm.model_id = angular_vector_index_v1.object_id AND mm.retention_status = 'active'
      AND mm.model_kind NOT IN (SELECT value FROM json_each(?))
      AND (? = 0 OR (mm.model_key GLOB 'topic:scene:*' AND mm.dirty = 0))
      AND (? = 0 OR mm.model_key NOT GLOB 'topic:scene:*')
  )`

const MENTAL_MODEL_ANGULAR_PROBE_SQL = directionalProbes(MENTAL_MODEL_PARTITION)

function compareText(a: string, b: string): number {
  return a < b ? -1 : Number(a > b)
}

function compareScored(a: ScoredKey, b: ScoredKey): number {
  return b.prefixLength - a.prefixLength
    || b.hits - a.hits
    || compareText(a.key.namespace, b.key.namespace)
    || compareText(a.key.kind, b.key.kind)
    || compareText(a.key.objectId, b.key.objectId)
    || a.key.revision - b.key.revision
    || a.key.chunkIndex - b.key.chunkIndex
}

/**
 * Select approximate candidates with B-tree prefix seeks inside authorized partitions.
 * Each band returns at most twice the configured per-side row count per namespace and kind.
 * The returned union has at most the configured candidate limit across all partitions.
 * Optional eligibility filters only identities from the bounded probes before the final candidate cap.
 * Callers load the original rows and rank authorized vectors by exact cosine.
 * @param db - Open SQLite handle with the v1 angular index.
 * @param input - Authorized partitions, query vector, and resolved search limits.
 * @returns Original vector identities. Their order uses signature agreement.
 */
export function searchAngularCandidates(db: DatabaseSync, input: AngularSearchInput): readonly AngularVectorKey[] {
  if (input.namespaces.length === 0 || input.kinds.length === 0) return []
  const signatures = angularSignatures(Float32Array.from(input.queryVector))
  if (signatures.length === 0) return []
  const { probesPerSide, candidateLimit, exactScanMaxVectors = 0 } = input.effort
  const excludedKinds = input.excludeMentalModelKinds ?? []
  const modelFilter = excludedKinds.length > 0 || input.sceneDocumentsOnly === true || input.excludeSceneDocuments === true
  const sourceProbes = input.sourcePassageView === undefined ? undefined
    : sourcePassageAngularProbes(input.sourcePassageView, input.queryVector.length)
  const modelFilters = modelFilter
    ? [JSON.stringify(excludedKinds), Number(input.sceneDocumentsOnly === true), Number(input.excludeSceneDocuments === true)]
    : []
  const filterArgs = sourceProbes?.args ?? modelFilters
  const partitionSql = sourceProbes?.partition ?? (modelFilter ? MENTAL_MODEL_PARTITION
    : input.sourceAtomsOnly === true ? SOURCE_PASSAGE_PARTITION : PARTITION)
  const namespaces = [...new Set(input.namespaces)]
  const kinds = [...new Set(input.kinds)]
  const eligible = input.candidateAllowed

  if (exactScanMaxVectors > 0) {
    const countStmt = db.prepare(`SELECT COUNT(*) AS cnt ${partitionSql}`)
    let totalCount = 0
    for (const namespace of namespaces) {
      for (const kind of kinds) {
        const row = countStmt.get(input.tenantId, namespace, input.spaceId, kind, 0, ...filterArgs)
        totalCount += colNumber(row?.['cnt'], 0)
        if (totalCount > exactScanMaxVectors) break
      }
      if (totalCount > exactScanMaxVectors) break
    }
    if (totalCount <= exactScanMaxVectors) {
      const scanStmt = db.prepare(`SELECT object_id, revision, chunk_index ${partitionSql}`)
      const allKeys: AngularVectorKey[] = []
      for (const namespace of namespaces) {
        for (const kind of kinds) {
          for (const row of scanStmt.iterate(input.tenantId, namespace, input.spaceId, kind, 0, ...filterArgs)) {
            const key: AngularVectorKey = {
              namespace,
              kind,
              objectId: colString(row['object_id']),
              revision: colNumber(row['revision'], 1),
              chunkIndex: colNumber(row['chunk_index'], 0),
            }
            if (eligible === undefined || eligible(key)) allKeys.push(key)
          }
        }
      }
      return allKeys
    }
  }

  const sql = sourceProbes?.sql ?? (modelFilter ? MENTAL_MODEL_ANGULAR_PROBE_SQL
    : input.sourceAtomsOnly === true ? SOURCE_ANGULAR_PROBE_SQL : ANGULAR_PROBE_SQL)
  const probes = [db.prepare(sql.predecessor), db.prepare(sql.successor)]
  let shortlist: ScoredKey[] = []

  for (const namespace of namespaces) {
    for (const kind of kinds) {
      const partition = new Map<string, ScoredKey>()
      for (const [band, signature] of signatures.entries()) {
        for (const probe of probes) {
          const rows = probe.iterate(input.tenantId, namespace, input.spaceId, kind, band, ...filterArgs, signature, probesPerSide)
          for (const row of rows) {
            const objectId = colString(row['object_id'])
            const revision = colNumber(row['revision'], 1)
            const chunkIndex = colNumber(row['chunk_index'], 0)
            const identity = JSON.stringify([objectId, revision, chunkIndex])
            const rowSignature = colNumber(row['signature'], 0)
            const prefixLength = Math.clz32(signature ^ rowSignature) - (32 - SIGNATURE_BITS)
            const prior = partition.get(identity)
            if (prior !== undefined) {
              prior.prefixLength = Math.max(prior.prefixLength, prefixLength)
              prior.hits += 1
            } else {
              partition.set(identity, { key: { namespace, kind, objectId, revision, chunkIndex }, prefixLength, hits: 1 })
            }
          }
        }
      }
      const partitionKeys = [...partition.values()]
      const accepted = eligible === undefined ? partitionKeys : partitionKeys.filter(({ key }) => eligible(key))
      shortlist = [...shortlist, ...accepted].sort(compareScored).slice(0, candidateLimit)
    }
  }
  return shortlist.map(({ key }) => key)
}
