/** Explicit observation versions use authorized source rows and exact citation coordinates. */
import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { computeContentSha256 } from '@moonweaveai/orsus-experimental-memory-pg'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { buildObservationRecord } from '../src/observation.ts'
import type { QualifiedNamespace, ValidTimeFilter } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const scope = 'project:original-source'
const other = 'project:other-source'
const before = '2026-07-01T00:00:00.000Z'
const event = '2026-07-02T00:00:00.000Z'
const recorded = '2026-07-03T00:00:00.000Z'
const raw = 'Gauge e\u0301 🥝\r\nmanual check.'
const legacy = 'Gauge é 🥝\nmanual check.'

it.each(['SQLite', 'PostgreSQL'] as const)('hydrates explicit original observations with source and time fences on %s', async (backend) => {
  const pg = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  const local = pg === undefined ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : undefined
  const storage = pg === undefined ? local : new PgStorageAdapter(pg)
  if (storage === undefined) throw new Error('Expected fixture storage')
  onTestFinished(async () => {
    local?.close()
    await pg?.close()
  })
  const tenant = 'raw-observation-' + randomUUID()
  const principal = makePrincipal(tenant, [scope, other])
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(recorded) })
  const ingest = async (namespace: QualifiedNamespace, id: string, options: {
    readonly eventTime?: string | null | undefined
    readonly parent?: string | undefined
    readonly historic?: boolean | undefined
  } = {}) => {
    const observation = buildObservationRecord({
      namespace, session_id: namespace === scope ? 'gauge' : 'isolated-gauge', source_id: 'lab', source_event_id: id, idempotency_key: id,
      original_source_id: 'original-' + id, evidence_family_id: 'family-' + id,
      speaker_id: 'auditor', speaker_role: 'external', content: options.historic === true ? legacy : raw,
      event_time: options.eventTime === undefined ? event : options.eventTime, parent_observation_id: options.parent,
    }, { tenant_id: tenant, namespace, acl_version: principal.acl_version }, {
      uuid: randomUUID(), owner_id: principal.principal_id, received_at: recorded,
      source_kind: 'direct_statement', metadata: { speaker_identity_kind: 'declared' },
    })
    const result = await storage.commitObservation({
      observation: backend === 'SQLite' && options.historic === true ? { ...observation, schema_version: 'observation.v1' } : observation,
      enqueue_segmentation_job: false,
    })
    if (pg !== undefined && options.historic === true) {
      await pg.conn.withTenantTransaction({ tenantId: tenant, scopeSet: [namespace] }, client => client.query(
        `UPDATE memory.observations SET canonical_content_sha256 = NULL, content_sha256 = $3
         WHERE tenant_id = $1 AND observation_id = $2`,
        [tenant, result.observation.observation_id, computeContentSha256(legacy, null)],
      ))
    }
    return result.observation
  }
  const parent = await ingest(scope, 'parent')
  const child = await ingest(scope, 'child', { parent: parent.observation_id })
  const historic = await ingest(scope, 'historic', { historic: true })
  const unknownTime = await ingest(scope, 'unknown-time', { eventTime: null })
  const isolated = await ingest(other, 'isolated')
  const version = (row: { readonly observation_id: string }) => 'O:' + row.observation_id + ':v1'
  const versions = [version(parent), version(child), version(historic), version(unknownTime), version(isolated),
    'O:' + parent.observation_id + ':v2']
  const hydrate = (filter: ValidTimeFilter, cutoff = recorded) =>
    storage.verifyLiveCandidates(tenant, [scope], versions, filter, cutoff)
  const all = await hydrate({ relation: 'any' })
  expect([...all.keys()].sort()).toEqual([version(parent), version(child), version(historic), version(unknownTime)].sort())
  expect(all.get(version(child))).toMatchObject({
    object_kind: 'raw_observation', namespace: scope, text: raw, session_id: 'gauge', sequence: child.sequence,
    speaker_id: 'auditor', speaker_role: 'external', speaker_identity_kind: 'declared', epistemic_role: 'external_quoted',
    valid_from: event, recorded_from: recorded, source_observation_ids: [child.observation_id],
    source_refs: [{
      observation_id: child.observation_id, original_source_id: 'original-child', evidence_family_id: 'family-child',
      start: 0, end: codePointLength(raw), source_content_hash: sha256Hex(raw), source_coordinate_space: 'literal_v2',
    }],
  })
  expect(all.get(version(historic))).toMatchObject({
    text: legacy, source_refs: [{
      start: 0, end: codePointLength(legacy), source_coordinate_space: 'canonical_v1',
      source_content_hash: pg === undefined ? sha256Hex(legacy) : computeContentSha256(legacy, null),
    }],
  })
  expect(all.get(version(unknownTime))?.valid_from).toBeNull()
  for (const filter of [
    { relation: 'at', at_utc: event }, { relation: 'before', to_utc: event },
    { relation: 'between', from_utc: event, to_utc: event },
  ] satisfies ValidTimeFilter[]) {
    expect([...(await hydrate(filter)).keys()].sort()).toEqual([version(parent), version(child), version(historic)].sort())
  }
  expect([...(await hydrate({ relation: 'after', from_utc: recorded })).keys()]).toEqual([version(unknownTime)])
  expect((await hydrate({ relation: 'before', to_utc: before })).size).toBe(0)
  expect((await hydrate({ relation: 'any' }, event)).size).toBe(0)
  expect((await storage.verifyLiveCandidates('other-tenant', [scope], versions, { relation: 'any' }, recorded)).size).toBe(0)

  await pipeline.forget(principal, {
    namespace: scope, request_id: 'withdraw-parent', idempotency_key: 'withdraw-parent',
    target_observation_ids: [parent.observation_id], reason: 'Withdraw the source',
  })
  expect([...(await hydrate({ relation: 'any' })).keys()].sort()).toEqual([version(historic), version(unknownTime)].sort())
  await pipeline.forget(principal, {
    namespace: scope, request_id: 'withdraw-original', idempotency_key: 'withdraw-original',
    target_observation_ids: [unknownTime.original_source_id], reason: 'Withdraw the imported source identity',
  })
  expect([...(await hydrate({ relation: 'any' })).keys()]).toEqual([version(historic)])
  await pipeline.forget(principal, {
    namespace: scope, request_id: 'withdraw-scope', idempotency_key: 'withdraw-scope',
    delete_entire_namespace: true, reason: 'Withdraw sources in this scope',
  })
  expect((await hydrate({ relation: 'any' })).size).toBe(0)
  expect((await storage.verifyLiveCandidates(tenant, [other], versions, { relation: 'any' }, recorded)).has(version(isolated))).toBe(true)
})
