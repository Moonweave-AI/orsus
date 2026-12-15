/** Exercise adjacent SQLite index migration, vector writes, and deletion replay. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { angularSignaturesFromBlob } from '../src/angular-index.ts'
import { resolveEmbeddedMemoryConfig } from '../src/config.ts'
import { encodeVectorFloat32Blob } from '../src/lexical.ts'
import { EMBEDDED_SCHEMA_VERSION, openEmbeddedDatabase } from '../src/schema.ts'
import { createEmbeddedMemoryStorage, EmbeddedMemoryStorage } from '../src/storage.ts'
import { removeIndexedSearchFixture } from './historical-schema.ts'

const nowIso = '2026-06-10T00:00:00.000Z'
const tenant = 'angular-fixture'
const scope = 'project:angular'
const space = 'fixture-space'
const point = encodeVectorFloat32Blob([1, 0, 0, 0])
const reverse = encodeVectorFloat32Blob([-1, 0, 0, 0])

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'angular-index-fixture-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'current.sqlite')
  const initialized = openEmbeddedDatabase({ dbPath })
  initialized.close()
  return { dir, dbPath }
}

function withDb<T>(dbPath: string, body: (db: DatabaseSync) => T): T {
  const db = openEmbeddedDatabase({ dbPath })
  try { return body(db) } finally { db.close() }
}

function withRawDb<T>(dbPath: string, body: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(dbPath)
  try { return body(db) } finally { db.close() }
}

function addFactVector(db: DatabaseSync, objectId: string, revision: number, chunkIndex: number, namespace = scope) {
  db.prepare(`
    INSERT INTO embedding_records
      (tenant_id, object_kind, object_id, revision, chunk_index, embedding_space_id, namespace,
       dimensions, vector_blob, l2_norm, vector_sha256, created_at)
    VALUES (?, 'fact', ?, ?, ?, ?, ?, 4, ?, 1, 'synthetic-vector', ?)
  `).run(tenant, objectId, revision, chunkIndex, space, namespace, point, nowIso)
}

function downgradeIndexFixture(db: DatabaseSync) {
  removeIndexedSearchFixture(db)
  db.exec(`
    DELETE FROM schema_migrations WHERE version > 10;
    UPDATE meta SET schema_version = 10;
  `)
}

it('backfills every vector table and preserves source identity through reopen, update and deletion', async () => {
  const { dbPath, dir } = await fixture()
  const olderBackupPath = join(dir, 'schema-10.sqlite')
  withRawDb(dbPath, (db) => {
    downgradeIndexFixture(db)
    addFactVector(db, 'fact', 1, 0)
    addFactVector(db, 'fact', 2, 0)
    addFactVector(db, 'fact', 2, 1)
    addFactVector(db, 'older-decoy', 1, 0, 'project:angular-decoys')
    db.prepare(`
      INSERT INTO passage_embeddings
        (tenant_id, passage_id, embedding_space_id, namespace, observation_id, model_fingerprint,
         dimensions, vector_blob, l2_norm, vector_sha256, created_at)
      VALUES (?, 'passage', ?, ?, 'observation', 'model', 4, ?, 1, 'synthetic-vector', ?)
    `).run(tenant, space, scope, point, nowIso)
    db.prepare(`
      INSERT INTO memcell_embeddings
        (tenant_id, memcell_id, embedding_space_id, namespace, model_fingerprint,
         dimensions, vector_blob, l2_norm, vector_sha256, created_at)
      VALUES (?, 'memcell', ?, ?, 'model', 4, ?, 1, 'synthetic-vector', ?)
    `).run(tenant, space, scope, point, nowIso)
    db.prepare(`
      INSERT INTO mental_model_embeddings
        (tenant_id, model_id, embedding_space_id, namespace, dimensions,
         vector_blob, l2_norm, vector_sha256, updated_at)
      VALUES (?, 'model', ?, ?, 4, ?, 1, 'synthetic-vector', ?)
    `).run(tenant, space, scope, point, nowIso)
    db.prepare('VACUUM INTO ?').run(olderBackupPath)
  })

  withDb(dbPath, (db) => {
    expect(db.prepare('SELECT schema_version FROM meta').get()).toMatchObject({ schema_version: EMBEDDED_SCHEMA_VERSION })
    expect(db.prepare(`
      SELECT vector_kind, revision, chunk_index FROM angular_vector_index_v1 WHERE band = 0 AND namespace = ?
      ORDER BY vector_kind, revision, chunk_index
    `).all(scope)).toEqual([
      { vector_kind: 'fact', revision: 1, chunk_index: 0 },
      { vector_kind: 'fact', revision: 2, chunk_index: 0 },
      { vector_kind: 'fact', revision: 2, chunk_index: 1 },
      { vector_kind: 'memcell', revision: 1, chunk_index: 0 },
      { vector_kind: 'mental_model', revision: 1, chunk_index: 0 },
      { vector_kind: 'passage', revision: 1, chunk_index: 0 },
    ])
    addFactVector(db, 'other-scope', 1, 0, 'project:angular-decoys')
    const lookup = `
      SELECT object_id FROM angular_vector_index_v1
      WHERE tenant_id = ? AND namespace = ? AND embedding_space_id = ?
        AND vector_kind = 'fact' AND band = 0 AND signature = ?
      ORDER BY object_id, revision, chunk_index LIMIT 4
    `
    const signature = angularSignaturesFromBlob(point)[0]
    if (signature === undefined) throw new Error('Missing test vector signature')
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + lookup).all(tenant, scope, space, signature)
    expect(plan.some((row) => {
      const detail = row['detail']
      return typeof detail === 'string' && /SEARCH angular_vector_index_v1 USING PRIMARY KEY/i.test(detail)
    })).toBe(true)
    expect(db.prepare(lookup).all(tenant, scope, space, signature)).toEqual([
      { object_id: 'fact' }, { object_id: 'fact' }, { object_id: 'fact' },
    ])
    db.prepare("UPDATE embedding_records SET vector_blob = ? WHERE object_id = 'fact' AND revision = 2 AND chunk_index = 1")
      .run(reverse)
    expect(db.prepare(lookup).all(tenant, scope, space, signature)).toHaveLength(2)
    expect(db.prepare(`
      SELECT signature FROM angular_vector_index_v1
      WHERE object_id = 'fact' AND revision = 2 AND chunk_index = 1 ORDER BY band
    `).all().map(row => row['signature'])).toEqual(angularSignaturesFromBlob(reverse))
  })

  const backupPath = join(dir, 'backup.sqlite')
  const targetPath = join(dir, 'restored.sqlite')
  const olderTargetPath = join(dir, 'restored-10.sqlite')
  const storage = createEmbeddedMemoryStorage({ dbPath })
  try {
    await storage.backupToFile(backupPath)
    await storage.executeDeletionClosure({
      tenant_id: tenant, namespace: scope, request_id: 'withdraw-indexed-fact',
      observation_ids: [], episode_ids: [], fact_ids: ['fact'], delete_entire_namespace: false, now_iso: nowIso,
    })
    const tombstones = await storage.exportTombstones(tenant)
    expect(tombstones).toContainEqual(expect.objectContaining({ target_id: 'fact', target_type: 'fact' }))
    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({ backupPath, targetPath, tombstones, nowIso })
    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath: olderBackupPath, targetPath: olderTargetPath, tombstones, nowIso,
    })
  } finally {
    storage.close()
  }
  for (const file of [dbPath, targetPath, olderTargetPath]) {
    withDb(file, (db) => {
      expect(db.prepare('SELECT schema_version FROM meta').get()).toMatchObject({ schema_version: EMBEDDED_SCHEMA_VERSION })
      expect(db.prepare(`
        SELECT namespace, object_id FROM angular_vector_index_v1
        WHERE vector_kind = 'fact' AND band = 0 ORDER BY object_id
      `).all()).toEqual([
        { namespace: 'project:angular-decoys', object_id: 'older-decoy' },
        ...(file === olderTargetPath ? [] : [{ namespace: 'project:angular-decoys', object_id: 'other-scope' }]),
      ])
    })
  }
})

it('keeps the previous schema and vectors when index initialization fails, then migrates them on retry', async () => {
  const { dbPath } = await fixture()
  withRawDb(dbPath, (db) => {
    downgradeIndexFixture(db)
    addFactVector(db, 'prior', 1, 0)
    db.exec(`
      CREATE TRIGGER orsus_angular_v1_embedding_records_insert AFTER INSERT ON embedding_records
      BEGIN SELECT 1; END
    `)
  })
  expect(() => openEmbeddedDatabase({ dbPath })).toThrow()
  withRawDb(dbPath, (db) => {
    expect(db.prepare('SELECT schema_version FROM meta').get()).toMatchObject({ schema_version: 10 })
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'angular_vector_index_v1'").get()).toBeUndefined()
    expect(db.prepare('SELECT object_id FROM embedding_records').get()).toMatchObject({ object_id: 'prior' })
    db.exec('DROP TRIGGER orsus_angular_v1_embedding_records_insert')
  })
  withDb(dbPath, (db) => {
    expect(db.prepare('SELECT object_id FROM angular_vector_index_v1 WHERE band = 0').get())
      .toMatchObject({ object_id: 'prior' })
  })
})

it('validates angular search effort before opening the database', () => {
  expect(resolveEmbeddedMemoryConfig({ dbPath: ':memory:' }).angularSearch)
    .toEqual({ probesPerSide: 32, candidateLimit: 256, exactScanMaxVectors: 8192 })
  for (const angularSearch of [
    { probesPerSide: 129 }, { probesPerSide: 0 }, { candidateLimit: 4097 }, { candidateLimit: 1.5 },
    { exactScanMaxVectors: -1 }, { exactScanMaxVectors: 65_537 }, { exactScanMaxVectors: 1.5 },
  ]) {
    expect(() => resolveEmbeddedMemoryConfig({ dbPath: ':memory:', angularSearch })).toThrow()
  }
})

it.each([
  ['bad metadata', 5, point, 'Stored embedding bytes do not match the declared dimensions'],
  ['truncated blob', 4, point.slice(0, -1), 'Stored embedding bytes do not match the declared dimensions'],
  ['nonfinite component', 4, encodeVectorFloat32Blob([1, NaN, 0, 0]), 'Stored embedding contains a non-finite Float32 value'],
] as const)('rejects %s without advancing the previous schema or replacing valid vectors', async (_name, dimensions, blob, message) => {
  const { dbPath } = await fixture()
  const updateVector = (db: DatabaseSync, data: Uint8Array, size: number) => db.prepare(`
    UPDATE embedding_records SET vector_blob = ?, dimensions = ? WHERE object_id = 'prior'
  `).run(data, size)
  withRawDb(dbPath, (db) => {
    downgradeIndexFixture(db)
    addFactVector(db, 'prior', 1, 0)
    updateVector(db, blob, dimensions)
  })
  const expected: unknown = expect.objectContaining({
    code: 'EMBEDDING_SPACE_ERROR',
    message,
    details: { sourceTable: 'embedding_records', declaredDimensions: dimensions, byteLength: blob.byteLength },
  })
  expect(() => openEmbeddedDatabase({ dbPath })).toThrow(expected)
  withRawDb(dbPath, (db) => {
    expect(db.prepare('SELECT schema_version FROM meta').get()).toMatchObject({ schema_version: 10 })
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'angular_vector_index_v1'").get()).toBeUndefined()
    expect(db.prepare("SELECT vector_blob, dimensions FROM embedding_records WHERE object_id = 'prior'").get())
      .toMatchObject({ vector_blob: blob, dimensions })
    updateVector(db, point, 4)
  })
  withDb(dbPath, (db) => {
    expect(() => updateVector(db, blob, dimensions)).toThrow(expected)
    expect(db.prepare("SELECT vector_blob, dimensions FROM embedding_records WHERE object_id = 'prior'").get())
      .toMatchObject({ vector_blob: point, dimensions: 4 })
    expect(db.prepare("SELECT signature FROM angular_vector_index_v1 WHERE object_id = 'prior' ORDER BY band").all()
      .map(row => row['signature'])).toEqual(angularSignaturesFromBlob(point))
  })
})
