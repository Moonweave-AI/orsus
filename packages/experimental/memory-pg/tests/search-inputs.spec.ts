/** What a caller gets for search settings, empty queries, stored vector columns, and canonical payloads. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveDenseVectorColumns } from '../src/dense-search.ts'
import type { PgMemoryEngine } from '../src/engine.ts'
import { canonicalJson } from '../src/hashing.ts'
import { resolveBm25Search, resolveRetrievalTuning } from '../src/repos/retrieval-tuning.ts'
import { createMigratedTestEngine, createTestTenant } from './helpers/pg-test-env.ts'

describe('search settings', () => {
  it.each([
    [{ bm25OverfetchMultiplier: 0 }, 'bm25OverfetchMultiplier'],
    [{ bm25OverfetchFloor: 1.5 }, 'bm25OverfetchFloor'],
    [{ defaultHnswEfSearch: 1_001 }, 'defaultHnswEfSearch'],
  ])('refuses %o', (config, name) => {
    expect(() => resolveRetrievalTuning(config)).toThrow(name)
  })

  it('searches nothing without a scope, a result, or a term', () => {
    const search = (input: { scopeIds?: string[]; topK?: number; query?: string }) =>
      resolveBm25Search({ scopeIds: ['project:a'], topK: 5, query: 'blue', ...input }, text => text)
    expect(search({ scopeIds: [] })).toBeNull()
    expect(search({ topK: 0 })).toBeNull()
    expect(search({ query: '  ' })).toBeNull()
    expect(search({})).toMatchObject({ textQuery: 'blue', recordedAt: null })
  })
})

describe('canonical payloads', () => {
  it('orders keys and refuses values JSON cannot carry', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(RangeError)
    expect(() => canonicalJson(Symbol('x'))).toThrow(TypeError)
  })
})

describe('PostgreSQL search inputs', () => {
  let engine: PgMemoryEngine
  beforeAll(async () => { engine = await createMigratedTestEngine() }, 120_000)
  afterAll(async () => { await engine.close() })

  it('answers an empty query with no passages and no memory cells', async () => {
    const tenant = createTestTenant('empty_query')
    const input = { scopeIds: ['project:a'], topK: 5, query: ' ' }
    expect(await engine.passages.searchPassagesBm25(tenant, input)).toEqual([])
    expect(await engine.v3.searchMemCellsBm25(tenant, input)).toEqual([])
  })

  it('stores a vector of an unregistered space in the column its size selects', async () => {
    const tenant = createTestTenant('columns')
    const columns = (size: number) => engine.conn.withTenantTransaction(tenant, client =>
      resolveDenseVectorColumns(client, tenant.tenantId, 'unregistered', new Array<number>(size).fill(1)))
    expect(await columns(1024)).toMatchObject({ v1024: `[${new Array<number>(1024).fill(1).join(',')}]`, hv2048: null, vRaw: null })
    const halfPrecision = await columns(2048)
    expect([halfPrecision.v1024, halfPrecision.hv2048 === halfPrecision.lit, halfPrecision.vRaw]).toEqual([null, true, null])
    expect(await columns(3)).toMatchObject({ v1024: null, hv2048: null, vRaw: '[1,1,1]' })
  })
})
