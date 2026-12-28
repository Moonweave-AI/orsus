/** Queries stay on the rows they name in a database where every row has the same tenant and nearly every row the same scope. */
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createEmbeddedMemoryStorage, type EmbeddedMemoryStorage, type QualifiedNamespace } from '../src/index.ts'
import { openEmbeddedDatabase } from '../src/schema.ts'

const tenant = 'tenant'
const namespace: QualifiedNamespace = 'project:plans'
const later = '2999-01-01T00:00:00.000Z'

function temporaryDatabase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-plans-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return join(dir, 'memory.sqlite')
}

/** Columns whose values are shared by whole scopes, so that an equality on them alone selects no particular row. */
const SHARED = /^SEARCH .*\((?:(?:tenant_id|namespace|retention_status|target_type)=\?|recorded_at<\?| AND )+\)/

/** Steps that repeat for every row of an outer step and read a whole scope each time. */
function repeatedScopeReads(plan: readonly { id: number; parent: number; detail: string }[]): string[] {
  const byId = new Map(plan.map(step => [step.id, step]))
  const correlated = (step: { parent: number } | undefined): boolean => {
    const parent = step === undefined ? undefined : byId.get(step.parent)
    return parent !== undefined && (parent.detail.startsWith('CORRELATED') || correlated(parent))
  }
  return plan.filter((step) => {
    const first = plan.find(other => other.parent === step.parent && /^(?:SCAN|SEARCH) /.test(other.detail))
    return SHARED.test(step.detail) && (first !== step || correlated(step))
  }).map(step => step.detail)
}

describe('memory query plans', () => {
  const reads: Record<string, (storage: EmbeddedMemoryStorage) => Promise<unknown>> = {
    'passages of the sources of a session': storage => storage.getSourcePassages({
      tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: 'note' }],
      source_time: { kind: 'event', valid_time: { relation: 'any' } }, recorded_time_cutoff: later, limit: 10,
    }),
    'passages that support a fact': storage => storage.getSourcePassages({
      tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: 'note', start: 0, end: 4 }],
      source_time: { kind: 'verified_fact_proof' }, recorded_time_cutoff: later, limit: 10,
    }),
    'passage text search': storage => storage.searchPassagesBm25({
      tenant_id: tenant, namespaces: [namespace], query: 'folder', valid_time: { relation: 'any' }, recorded_time_cutoff: later, limit: 5,
    }),
    'original passage text search': storage => storage.searchPassagesBm25({
      tenant_id: tenant, namespaces: [namespace], query: 'folder', valid_time: { relation: 'any' }, recorded_time_cutoff: later, limit: 5,
      source_atoms_only: true,
    }),
    'conversation unit text search': storage => storage.searchMemCellsBm25({
      tenant_id: tenant, namespaces: [namespace], query: 'folder', valid_time: { relation: 'any' }, recorded_time_cutoff: later, limit: 5,
    }),
    'fact text search': storage => storage.searchBm25({
      tenant_id: tenant, namespaces: [namespace], query: 'folder', valid_time: { relation: 'any' }, recorded_time_cutoff: later, limit: 5,
      factCandidates: 'active',
    }),
    'fact list': storage => storage.listFacts({ tenant_id: tenant, namespaces: [namespace], limit: 5 }),
    'conflicting facts': storage => storage.listFacts({ tenant_id: tenant, namespaces: [namespace], conflict_candidates: true, limit: 5 }),
    'entity names': storage => storage.transactEntityAliases(tenant, namespace),
  }

  it.each(Object.keys(reads))('reads no whole scope per row without table statistics: %s', async (name) => {
    const dbPath = temporaryDatabase()
    const storage = createEmbeddedMemoryStorage({ dbPath })
    onTestFinished(() => { storage.close() })
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    await reads[name]!(storage)
    const statements = prepare.mock.calls.map(([sql]) => sql)
    prepare.mockRestore()
    expect(statements.length).toBeGreaterThan(0)
    storage.runInTransaction((db) => {
      expect(db.prepare("SELECT tbl FROM sqlite_stat1 WHERE tbl IN ('raw_passages', 'observations', 'fact_versions', 'tombstones')").all())
        .toEqual([])
      for (const sql of statements) {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()
          .map(row => ({ id: Number(row['id']), parent: Number(row['parent']), detail: String(row['detail']) }))
        expect(repeatedScopeReads(plan), sql).toEqual([])
      }
    })
  })
})

function seedAliases(dbPath: string): void {
  const db = openEmbeddedDatabase({ dbPath })
  const insert = db.prepare(`INSERT INTO entity_aliases (tenant_id, namespace, normalized_alias, entity_type, raw_alias, entity_id, created_at)
    VALUES (?, ?, ?, 'studio_entity', ?, ?, '2026-12-01T00:00:00.000Z')`)
  for (let index = 0; index < 400; index += 1) {
    insert.run(tenant, namespace, `name ${String(index)}`, `Name ${String(index)}`, `entity ${String(index)}`)
  }
  db.close()
}

describe('memory table statistics', () => {
  it('measures the tables that have grown when the database opens again', () => {
    const dbPath = temporaryDatabase()
    seedAliases(dbPath)
    const db = openEmbeddedDatabase({ dbPath })
    onTestFinished(() => { db.close() })
    expect(db.prepare("SELECT count(*) AS indexes FROM sqlite_stat1 WHERE tbl = 'entity_aliases'").get()!['indexes']).toBeGreaterThan(0)
  })

  it('opens a database whose tables cannot be measured', async () => {
    const dbPath = temporaryDatabase()
    seedAliases(dbPath)
    const reader = new DatabaseSync(dbPath)
    const page = Number(reader.prepare("SELECT rootpage FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'entity_aliases'").get()!['rootpage'])
    const size = Number(reader.prepare('PRAGMA page_size').get()!['page_size'])
    reader.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    reader.close()
    const file = openSync(dbPath, 'r+')
    writeSync(file, Buffer.alloc(size, 0xff), 0, size, (page - 1) * size)
    closeSync(file)
    const storage = createEmbeddedMemoryStorage({ dbPath })
    onTestFinished(() => { storage.close() })
    await expect(storage.listFacts({ tenant_id: tenant, namespaces: [namespace], limit: 5 })).resolves.toEqual([])
  })
})

it('gives jobs that long sessions had used up one new set of attempts', () => {
  const dbPath = temporaryDatabase()
  const old = openEmbeddedDatabase({ dbPath })
  const insert = old.prepare(`INSERT INTO jobs (tenant_id, job_id, job_type, idempotency_key, payload_json, status, attempts, max_attempts,
      available_at, last_error, namespace, created_at, updated_at)
    VALUES (?, ?, 'segment', ?, ?, ?, 5, 5, ?, ?, ?, ?, ?)`)
  const at = '2026-12-01T00:00:00.000Z'
  const add = (id: string, status: string, error: string | null, projection = 'retain.v8') => {
    insert.run(tenant, id, id, JSON.stringify({ projection }), status, at, error, namespace, at, at)
  }
  add('expired', 'dead', 'lease_expired')
  add('stalled', 'dead', 'RETAIN_PROJECTION_FAILED')
  add('interrupted', 'running', null)
  add('refused', 'dead', 'MODEL_OUTPUT_REJECTED')
  add('done', 'succeeded', null)
  add('other', 'dead', 'lease_expired', 'other')
  old.exec('UPDATE meta SET schema_version = 22; DELETE FROM schema_migrations WHERE version = 23')
  old.close()
  const db = openEmbeddedDatabase({ dbPath })
  onTestFinished(() => { db.close() })
  expect(db.prepare('SELECT job_id, status, attempts FROM jobs ORDER BY job_id').all().map(row => ({ ...row }))).toEqual([
    { job_id: 'done', status: 'succeeded', attempts: 5 },
    { job_id: 'expired', status: 'pending', attempts: 0 },
    { job_id: 'interrupted', status: 'pending', attempts: 0 },
    { job_id: 'other', status: 'dead', attempts: 5 },
    { job_id: 'refused', status: 'dead', attempts: 5 },
    { job_id: 'stalled', status: 'pending', attempts: 0 },
  ])
})
