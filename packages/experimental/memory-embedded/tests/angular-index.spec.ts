/** Angular signature, candidate bounds, and SQLite seek-plan fixtures. */
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  ANGULAR_INDEX_SCHEMA,
  ANGULAR_PROBE_SQL,
  SOURCE_ANGULAR_PROBE_SQL,
  type AngularVectorKind,
  angularSignaturesFromBlob,
  searchAngularCandidates,
  sourcePassageAngularProbes,
} from '../src/angular-index.ts'
import { encodeVectorFloat32Blob } from '../src/lexical.ts'
import { openEmbeddedDatabase } from '../src/schema.ts'

const vector = [1, -0.5, 0.125, -0.25]
const query = {
  tenantId: 'tenant-1',
  namespaces: ['scope-a'],
  spaceId: 'space-a',
  kinds: ['fact'] satisfies readonly AngularVectorKind[],
  queryVector: vector,
  effort: { probesPerSide: 2, candidateLimit: 4 },
}

function sign(values: readonly number[]): readonly number[] {
  return angularSignaturesFromBlob(encodeVectorFloat32Blob(values))
}

function withIndex(run: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(ANGULAR_INDEX_SCHEMA)
    run(db)
  } finally {
    db.close()
  }
}

function insert(
  db: DatabaseSync,
  objectId: string,
  signatures: readonly number[],
  options: {
    readonly tenant?: string
    readonly namespace?: string
    readonly space?: string
    readonly kind?: AngularVectorKind
    readonly revision?: number
    readonly chunkIndex?: number
  } = {},
): void {
  const statement = db.prepare(`INSERT INTO angular_vector_index_v1 (
    tenant_id, namespace, embedding_space_id, vector_kind, band, signature, object_id, revision, chunk_index
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const [band, signature] of signatures.entries()) {
    statement.run(
      options.tenant ?? 'tenant-1', options.namespace ?? 'scope-a', options.space ?? 'space-a',
      options.kind ?? 'fact', band, signature, objectId, options.revision ?? 1, options.chunkIndex ?? 0,
    )
  }
}

describe('SQLite angular index', () => {
  it('reproduces four unsigned labels from float32 bytes and preserves direction under power-of-two scaling', () => {
    const signatures = sign(vector)
    expect(signatures).toHaveLength(4)
    expect(signatures.every(value => Number.isInteger(value) && value >= 0 && value < 2 ** 16)).toBe(true)
    expect(sign(vector.map(value => value * 2))).toEqual(signatures)
    expect(sign(vector.map(value => -value))).not.toEqual(signatures)
    expect(angularSignaturesFromBlob(Uint8Array.of(0, 0, 0))).toEqual([])
    expect(angularSignaturesFromBlob(encodeVectorFloat32Blob([NaN, 1]))).toEqual([])
  })

  it('seeks both signature ranges on the scoped primary key without sorting the partition', () => {
    withIndex((db) => {
      for (const sql of Object.values(ANGULAR_PROBE_SQL)) {
        const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('tenant-1', 'scope-a', 'space-a', 'fact', 0, 32768, 2)
        const plan = rows.map(row => row['detail']).join('\n')
        expect(plan).toMatch(/SEARCH angular_vector_index_v1 USING PRIMARY KEY .*signature[<>]/)
        expect(plan).not.toContain('TEMP B-TREE')
      }
    })
  })

  it('prefers a stronger matching prefix across authorized namespaces and retains full vector identities', () => {
    withIndex((db) => {
      const signatures = sign(vector)
      insert(db, 'exact', signatures, { namespace: 'scope-b', revision: 2, chunkIndex: 1 })
      insert(db, 'exact', signatures, { namespace: 'scope-b', revision: 2, chunkIndex: 2 })
      insert(db, 'near', signatures.map(signature => signature ^ 1))
      insert(db, 'weak', signatures.map(signature => signature ^ (1 << 15)))

      insert(db, 'different-tenant', signatures, { tenant: 'tenant-2' })
      insert(db, 'different-namespace', signatures, { namespace: 'scope-c' })
      insert(db, 'different-space', signatures, { space: 'space-b' })
      insert(db, 'different-kind', signatures, { kind: 'passage' })

      const forward = searchAngularCandidates(db, {
        ...query, namespaces: ['scope-a', 'scope-b'], effort: { probesPerSide: 2, candidateLimit: 3 },
      })
      const reverse = searchAngularCandidates(db, {
        ...query, namespaces: ['scope-b', 'scope-a', 'scope-b'], effort: { probesPerSide: 2, candidateLimit: 3 },
      })
      expect(forward).toEqual([
        { namespace: 'scope-b', kind: 'fact', objectId: 'exact', revision: 2, chunkIndex: 1 },
        { namespace: 'scope-b', kind: 'fact', objectId: 'exact', revision: 2, chunkIndex: 2 },
        { namespace: 'scope-a', kind: 'fact', objectId: 'near', revision: 1, chunkIndex: 0 },
      ])
      expect(reverse).toEqual(forward)
    })
  })

  it('bounds colliding signature buckets and deduplicates the same identity across bands', () => {
    withIndex((db) => {
      const signatures = sign(vector)
      for (let index = 99; index >= 0; index -= 1) {
        insert(db, `collision-${String(index).padStart(2, '0')}`, signatures)
      }
      const narrow = searchAngularCandidates(db, { ...query, effort: { probesPerSide: 2, candidateLimit: 10 } })
      const capped = searchAngularCandidates(db, { ...query, effort: { probesPerSide: 8, candidateLimit: 1 } })
      expect(narrow.map(({ objectId }) => objectId)).toEqual(['collision-00', 'collision-01'])
      expect(capped.map(({ objectId }) => objectId)).toEqual(['collision-00'])
    })
  })

  it('seeks canonical source buckets before limited probes despite exact-signature legacy passages', () => {
    const db = openEmbeddedDatabase({ dbPath: ':memory:' })
    try {
      const signatures = sign(vector)
      for (const id of ['legacy-a', 'legacy-b', 'source-canonical']) {
        insert(db, id, signatures, { kind: 'passage' })
      }
      db.prepare("UPDATE angular_vector_index_v1 SET source_atom = 1 WHERE object_id = 'source-canonical'").run()
      const input = { ...query, kinds: ['passage'] as const, effort: { probesPerSide: 1, candidateLimit: 1 } }
      expect(searchAngularCandidates(db, input).map(key => key.objectId)).toEqual(['legacy-a'])
      expect(searchAngularCandidates(db, { ...input, sourceAtomsOnly: true }).map(key => key.objectId)).toEqual(['source-canonical'])
      const view = sourcePassageAngularProbes({
        session_id: 'session-a', recorded_time_cutoff: '2026-06-02T00:00:00.000Z',
        valid_time: { relation: 'between', from_utc: '2026-06-01T00:00:00.000Z', to_utc: '2026-06-02T00:00:00.000Z' },
        source_model_fingerprint: 'source-encoder:v1:fixture',
      }, vector.length)
      for (const probe of [{ sql: SOURCE_ANGULAR_PROBE_SQL, args: [] }, view]) {
        for (const sql of Object.values(probe.sql)) {
          const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(
            'tenant-1', 'scope-a', 'space-a', 'passage', 0, ...probe.args, 32768, 2,
          )
          const details = plan.map(row => row['detail']).join('\n')
          expect(details).toContain('angular_vector_index_v1_source_passage')
          expect(details).not.toContain('TEMP B-TREE')
        }
      }
    } finally {
      db.close()
    }
  })
})
