/** Retain receipts preserve storage-assigned identities and exact revisions across retries. */
import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { createPgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createLatch, getTestPgConfig } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import type { AtomicConsolidationCommitInput, CompleteMemoryStoragePort } from '../src/ports.ts'
import type { FactVersionRecord, SourceRef } from '../src/types.ts'
import { computePropositionKey, computeSlotKey, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace = 'project:retain-action-receipts'
const firstTime = '2026-10-22T01:00:00.000Z'
const secondTime = '2026-10-22T02:00:00.000Z'
const thirdTime = '2026-10-22T03:00:00.000Z'
const backends = ['SQLite', 'PostgreSQL'] as const

async function fixture(backend: (typeof backends)[number]) {
  const engine = backend === 'PostgreSQL' ? createPgMemoryEngine(getTestPgConfig()) : undefined
  if (engine !== undefined) {
    onTestFinished(() => engine.close())
    await engine.migrate()
  }
  const adapter = engine === undefined ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : new PgStorageAdapter(engine)
  if (engine === undefined && 'close' in adapter) onTestFinished(() => { adapter.close() })
  const { pipeline, storage } = createTestPipeline({
    storage: adapter,
    now: () => new Date(thirdTime),
  })
  const tenant = 'retain-receipts-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  async function source(event: string): Promise<SourceRef> {
    const receipt = await pipeline.ingest(principal, {
      namespace, idempotency_key: event, source_event_id: event, session_id: 'receipt', source_id: 'fixture',
      speaker_id: 'owner', speaker_role: 'user', content: event, event_time: firstTime,
    })
    return { observation_id: receipt.observation_id, start: 0, end: Array.from(event).length, source_content_hash: receipt.content_sha256 }
  }
  const original = await source('distinct source one')
  const additional = await source('distinct source two')
  const scope = await storage.getScopeState(tenant, namespace)

  function request(
    key: string, evidence: SourceRef, at: string,
    options?: {
      readonly factId?: string
      readonly policy?: 'create_distinct'
      readonly cardinality?: 'single' | 'multiple'
      readonly prior?: FactVersionRecord
    },
  ): AtomicConsolidationCommitInput {
    const prior = options?.prior
    const value = prior === undefined ? 'online' : 'offline'
    const slot = computeSlotKey(tenant, namespace, 'terminal', 'status', {})
    return {
      tenant_id: tenant, namespace, episode_id: null, pipeline_version: pipeline.config.pipeline_version,
      expected_scope_epoch: scope.deletion_epoch, retain_action_key: key, source_observation_ids: [evidence.observation_id],
      now_iso: at,
      actions: [{
        ...(options?.factId === undefined ? {} : { new_fact_id: options.factId }),
        ...(options?.policy === undefined ? {} : { on_equivalent_exists: options.policy }),
        slot_key: slot, proposition_key: computePropositionKey(slot, value, 'positive', 'asserted'),
        independent_families: [evidence.observation_id], model_run_id: null,
        action: {
          kind: prior === undefined ? 'new' : 'update', target_fact_id: prior?.fact_id ?? null,
          ...(prior === undefined ? {} : { expected_target_revision: prior.revision, change_type: 'supersedes' }),
          relation_to_prior: prior === undefined ? 'independent' : 'temporally_supersedes',
          source_refs: [evidence], valid_from: at, valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
          reason_code: prior === undefined ? 'new_evidence' : 'state_change', brief_justification: 'fixture', uncertainty: 'low',
          proposition: {
            subject_id: 'terminal', predicate: 'status', value, statement: value, polarity: 'positive', modality: 'asserted',
            qualifiers: {}, category: 'fixture', cardinality: options?.cardinality ?? 'multiple', epistemic_kind: 'reported_fact',
          },
        },
      }],
    }
  }
  return { engine, pipeline, storage, tenant, principal, scope, original, additional, request, source }
}

async function commit(storage: CompleteMemoryStoragePort, input: AtomicConsolidationCommitInput): Promise<FactVersionRecord> {
  const rows = await storage.commitConsolidation(input)
  const [row] = rows
  if (rows.length !== 1 || row === undefined) throw new Error('Expected one committed fact version')
  return row
}

it.each(backends)('retains reserved identities for two equivalent propositions on %s', async (backend) => {
  const { storage, original, additional, request } = await fixture(backend)
  const one = request('first', original, firstTime, { factId: 'first-distinct', policy: 'create_distinct' })
  const two = request('second', additional, secondTime, { factId: 'second-distinct', policy: 'create_distinct' })
  const first = await commit(storage, one)
  const second = await commit(storage, two)
  expect(first).toMatchObject({ fact_id: 'first-distinct', revision: 1, qualifiers: {} })
  expect(second).toMatchObject({
    fact_id: 'second-distinct', revision: 1, slot_key: first.slot_key, proposition_key: first.proposition_key, qualifiers: {},
    source_refs: [{ observation_id: additional.observation_id }],
  })
  expect(await commit(storage, one)).toMatchObject({ fact_id: first.fact_id, revision: first.revision })
  expect(await storage.commitConsolidation({ ...one, retain_action_key: 'empty', actions: [] })).toEqual([])
})

it.each(backends)('replays the exact closed revision and fences stale or revoked actions on %s', async (backend) => {
  const { engine, storage, pipeline, principal, original, additional, request } = await fixture(backend)
  const input = request('old-add', original, firstTime)
  const first = await commit(storage, input)
  const replacement = await commit(storage, request('old-update', additional, secondTime, { prior: first }))
  expect(replacement).toMatchObject({ valid_from: secondTime, valid_to: null })
  const reopened = engine === undefined ? storage : new PgStorageAdapter(engine)
  const replayed = await commit(reopened, input)
  expect(replayed).toMatchObject({ fact_id: first.fact_id, revision: first.revision, recorded_to: secondTime })
  await expect(reopened.commitConsolidation(request('stale', original, thirdTime, { prior: replayed })))
    .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

  await pipeline.forget(principal, {
    namespace, request_id: 'delete-source', idempotency_key: 'delete-source',
    target_observation_ids: [original.observation_id], reason: 'fixture source withdrawal',
  })
  await expect(reopened.commitConsolidation(input)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
})

it.each(backends)('records a corroboration after its predecessor under a reversed recording clock on %s', async (backend) => {
  const { engine, storage, pipeline, principal, tenant, original, request, source } = await fixture(backend)
  const base = await commit(storage, request('before-corroboration', original, secondTime))
  const evidence = { ...await source('A 🚉 corroborates.'), start: 2, end: 3, required_for_derivation: true as const }
  const input = request('later-corroboration', evidence, firstTime)
  const [entry] = input.actions
  if (entry === undefined) throw new Error('Expected a proposed corroboration')
  const reinforce: AtomicConsolidationCommitInput = {
    ...input,
    actions: [{
      ...entry,
      action: { ...entry.action, kind: 'reinforce', target_fact_id: base.fact_id, expected_target_revision: 1 },
    }],
  }
  const transition = '2026-10-22T02:00:00.001Z'
  const corroborated = await commit(storage, reinforce)
  expect(corroborated).toMatchObject({
    fact_id: base.fact_id, revision: 2, recorded_from: transition, valid_from: base.valid_from,
    source_refs: [original, {
      observation_id: evidence.observation_id, start: 2, end: 3, source_content_hash: evidence.source_content_hash,
    }],
  })
  expect(corroborated.source_refs[1]?.required_for_derivation).toBeUndefined()
  expect(await commit(storage, reinforce)).toMatchObject({ fact_id: base.fact_id, revision: 2 })
  await expect(storage.commitConsolidation({ ...reinforce, retain_action_key: 'stale-corroboration' }))
    .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

  const asKnown = (recorded_time_cutoff: string) => storage.listFacts({
    tenant_id: tenant, namespaces: [namespace], fact_id: base.fact_id,
    valid_time: { relation: 'at', at_utc: secondTime }, recorded_time_cutoff,
  })
  expect(await asKnown(secondTime)).toMatchObject([{ revision: 1, source_refs: [original], recorded_to: transition }])
  expect(await asKnown(transition)).toMatchObject([{ revision: 2, source_refs: [original, { observation_id: evidence.observation_id }] }])

  await pipeline.forget(principal, {
    namespace, request_id: 'withdraw-corroboration', idempotency_key: 'withdraw-corroboration',
    target_observation_ids: [evidence.observation_id], reason: 'fixture source withdrawal',
  })
  expect(await asKnown(secondTime)).toMatchObject([{ revision: 1, source_refs: [original] }])
  if (engine !== undefined) {
    const { rows } = await engine.conn.withTenantTransaction({ tenantId: tenant, scopeSet: [namespace] }, client => client.query(
      `SELECT object_revision::integer AS revision FROM memory.search_documents
       WHERE tenant_id = $1 AND object_type = 'fact' AND object_id = $2`,
      [tenant, base.fact_id],
    ))
    expect(rows).toEqual([{ revision: 1 }])
  }
})

it('replays a legacy PostgreSQL reinforcement receipt and scopes new equivalent evidence to its recorded revision', async () => {
  const { storage, engine, pipeline, principal, tenant, original, additional, request } = await fixture('PostgreSQL')
  if (engine === undefined) throw new Error('Expected a PostgreSQL engine')
  const base = await commit(storage, request('legacy-base', original, firstTime))
  const input = request('legacy-reinforcement', additional, secondTime)
  const [entry] = input.actions
  if (entry === undefined) throw new Error('Expected a proposed corroboration')
  const ctx = { tenantId: tenant, scopeSet: [namespace] }
  const receipt = {
    results: [{
      requestedKind: 'reinforce', appliedKind: 'reinforce', factId: base.fact_id,
      revision: base.revision, independentEvidenceAdded: 1,
    }],
    outboxEventIds: [], namespaceLogPositions: {},
  }
  await engine.conn.withTenantTransaction(ctx, client => client.query(
    'INSERT INTO memory.retain_action_receipts (tenant_id, namespace, action_key, result_json) VALUES ($1, $2, $3, $4::jsonb)',
    [tenant, namespace, input.retain_action_key, JSON.stringify(receipt)],
  ))
  expect(await commit(new PgStorageAdapter(engine), {
    ...input,
    actions: [{ ...entry, action: { ...entry.action, kind: 'reinforce', target_fact_id: base.fact_id, expected_target_revision: 1 } }],
  })).toMatchObject({ revision: 1, source_refs: [original] })
  expect(await engine.facts.getFactHistory(ctx, base.fact_id)).toHaveLength(1)

  await expect(commit(storage, request('equivalent-with-new-evidence', additional, secondTime))).resolves.toMatchObject({
    fact_id: base.fact_id, revision: 2, source_refs: [original, additional],
  })
  await pipeline.forget(principal, {
    namespace, request_id: 'withdraw-original', idempotency_key: 'withdraw-original',
    target_observation_ids: [original.observation_id], reason: 'fixture source withdrawal',
  })
  expect(await engine.facts.getFactHistory(ctx, base.fact_id)).toMatchObject([
    { revision: 1, retentionStatus: 'purged', statement: '[PURGED]', sourceRefs: [] },
    { revision: 2, retentionStatus: 'active', epistemicStatus: 'pending_revalidation',
      sourceRefs: [{ observationId: additional.observation_id }] },
  ])
})

it('rejects a PostgreSQL receipt whose exact revision cannot be loaded', async () => {
  const { storage, engine, tenant, original, additional, request } = await fixture('PostgreSQL')
  if (engine === undefined) throw new Error('Expected a PostgreSQL engine')
  const input = request('old-add', original, firstTime)
  const first = await commit(storage, input)
  await commit(storage, request('old-update', additional, secondTime, { prior: first }))
  const history = await engine.facts.getFactHistory({ tenantId: tenant, scopeSet: [namespace] }, first.fact_id)
  const available = history.filter(row => row.revision !== first.revision)
  expect(available).toHaveLength(1)
  const load = vi.spyOn(engine.facts, 'getFactHistory').mockResolvedValueOnce(available)
  try {
    await expect(storage.commitConsolidation(input)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
  } finally {
    load.mockRestore()
  }
})

it('records revisioned PostgreSQL equivalent corroboration and rejects invalid distinct identities', async () => {
  const { engine, storage, tenant, scope, original, additional, request } = await fixture('PostgreSQL')
  if (engine === undefined) throw new Error('Expected a PostgreSQL engine')
  const first = await commit(storage, request('old-first', original, firstTime, { factId: 'first-legacy' }))
  const legacyInput = request('old-second', additional, secondTime, { factId: 'second-legacy' })
  const corroborated = await commit(storage, legacyInput)
  expect(corroborated).toMatchObject({
    fact_id: first.fact_id, revision: first.revision + 1, recorded_from: secondTime,
    source_refs: [{ observation_id: original.observation_id }, { observation_id: additional.observation_id }],
  })
  expect(await commit(storage, legacyInput)).toEqual(corroborated)

  const invalid = request('bad-single', additional, secondTime, {
    policy: 'create_distinct', cardinality: 'single', factId: 'bad-single',
  })
  await expect(storage.commitConsolidation(invalid)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  await expect(storage.commitConsolidation(request('missing-id', additional, secondTime, { policy: 'create_distinct' })))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

  const lowerCtx = { tenantId: tenant, scopeSet: [namespace] }
  const lowerAction = {
    kind: 'new', factId: 'direct-legacy', namespace, cardinality: 'multiple', subjectId: 'terminal', predicate: 'status',
    value: 'online', statement: 'online', epistemicKind: 'reported_fact', validFrom: secondTime, recordedAt: secondTime,
    sourceRefs: [], evidenceLinks: [],
  } as const
  const lowerCommit = { expectedScopeEpochs: { [namespace]: scope.deletion_epoch }, actorId: 'fixture' }
  await expect(engine.facts.commitConsolidation(lowerCtx, {
    ...lowerCommit, actions: [{ ...lowerAction, onEquivalentExists: 'reject' }],
  })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(engine.facts.commitConsolidation(lowerCtx, {
    ...lowerCommit, actions: [{ ...lowerAction, onEquivalentExists: 'convert_to_reinforce' }],
  })).resolves.toMatchObject({ results: [{ appliedKind: 'reinforce', factId: first.fact_id, revision: corroborated.revision }] })
  expect(await engine.facts.getFactHistory(lowerCtx, 'bad-single')).toEqual([])
  expect(await engine.facts.getFactHistory(lowerCtx, 'second-legacy')).toEqual([])
  expect(await engine.facts.getFactHistory(lowerCtx, 'direct-legacy')).toEqual([])
})


function withClaim(
  input: AtomicConsolidationCommitInput,
  value: string,
  qualifiers: Readonly<Record<string, unknown>>,
  canonicalQualifiers?: Readonly<Record<string, unknown>>,
): AtomicConsolidationCommitInput {
  const [entry] = input.actions
  if (entry === undefined) throw new Error('Expected a proposed claim')
  const slot = computeSlotKey(input.tenant_id, input.namespace, 'terminal', 'status', qualifiers)
  return {
    ...input,
    actions: [{
      ...entry, slot_key: slot, proposition_key: computePropositionKey(slot, value, 'positive', 'asserted'),
      ...(canonicalQualifiers === undefined ? {} : { canonical_claim_qualifiers: canonicalQualifiers }),
      action: { ...entry.action, proposition: { ...entry.action.proposition, value, qualifiers } },
    }],
  }
}

it.each(backends)('replays a guarded deferral after the current valid interval closes on %s', async (backend) => {
  const { storage, original, additional, request } = await fixture(backend)
  const originalRequest = request('incumbent-add', original, firstTime, { factId: 'incumbent', cardinality: 'single' })
  const incumbent = await commit(storage, withClaim(originalRequest, 'online', { occurrence: 'generated' }, {}))
  const requestFallback = request('guarded-add', additional, thirdTime, { factId: 'fallback', cardinality: 'single' })
  const proposed = withClaim(requestFallback, 'offline', {})
  await expect(storage.commitRetainFallback(proposed)).resolves.toEqual({ status: 'deferred', reason: 'slot_overlap' })

  const closing = request('incumbent-close', additional, secondTime)
  const [entry] = closing.actions
  if (entry === undefined) throw new Error('Expected a proposed closure')
  await storage.commitConsolidation({
    ...closing,
    actions: [{
      ...entry,
      action: { ...entry.action, kind: 'invalidate', target_fact_id: incumbent.fact_id, expected_target_revision: 1 },
    }],
  })

  await expect(storage.commitRetainFallback(proposed)).resolves.toEqual({ status: 'deferred', reason: 'slot_overlap' })
  await expect(storage.commitRetainFallback({ ...proposed, retain_action_key: 'fresh-guarded-add' }))
    .resolves.toMatchObject({ status: 'committed', fact: { fact_id: 'fallback', valid_from: thirdTime } })
})

it.each(['generated', 'unknown', 'literal'] as const)('checks PostgreSQL legacy %s occurrence identity', async (origin) => {
  const { engine, storage, tenant, original, additional, request } = await fixture('PostgreSQL')
  if (engine === undefined) throw new Error('Expected PostgreSQL')
  const occurrence = origin === 'generated'
    ? sha256Hex(JSON.stringify([firstTime, 'online', [original.observation_id]]))
    : origin === 'unknown' ? 'e'.repeat(64) : 'literal-qualifier'
  const originalRequest = request('legacy-add', original, firstTime, { factId: 'legacy-fact', cardinality: 'single' })
  await commit(storage, withClaim(originalRequest, 'online', { occurrence }))
  await engine.conn.withTenantTransaction({ tenantId: tenant, scopeSet: [namespace] }, async (client) => {
    await client.query(
      `UPDATE memory.fact_versions SET canonical_claim_slot_key = NULL
       WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3`,
      [tenant, namespace, 'legacy-fact'],
    )
  })

  const requestFallback = request('legacy-fallback', additional, secondTime, { factId: 'fallback', cardinality: 'single' })
  const proposed = withClaim(requestFallback, 'offline', {})
  const result = await storage.commitRetainFallback(proposed)
  if (origin === 'literal') {
    expect(result).toMatchObject({ status: 'committed', fact: { fact_id: 'fallback' } })
  } else {
    expect(result).toEqual({
      status: 'deferred', reason: origin === 'generated' ? 'slot_overlap' : 'legacy_occurrence_unknown',
    })
  }
})


it.each(backends)('resolves omitted mutation revisions from the locked current fact on %s', async (backend) => {
  const { storage, tenant, original, additional, request, source } = await fixture(backend)
  const first = await commit(storage, request('base', original, firstTime, { factId: 'base' }))
  const thirdSource = await source('follow-up corroboration')
  const fourthTime = '2026-10-22T04:00:00.000Z'
  const fifthTime = '2026-10-22T05:00:00.000Z'
  const sixthTime = '2026-10-22T06:00:00.000Z'
  function mutation(
    key: string, evidence: SourceRef, at: string, target: FactVersionRecord,
    kind: 'reinforce' | 'update' | 'invalidate', expected?: number,
  ): AtomicConsolidationCommitInput {
    const input = request(key, evidence, at, { prior: target })
    const [entry] = input.actions
    if (entry === undefined) throw new Error('Expected one mutation')
    return {
      ...input,
      actions: [{
        ...entry,
        action: { ...entry.action, kind, expected_target_revision: expected },
      }],
    }
  }
  const pinned = await commit(storage, mutation('pin-one', additional, secondTime, first, 'reinforce', 1))
  expect(pinned).toMatchObject({ fact_id: first.fact_id, revision: 2 })
  await expect(storage.commitConsolidation(mutation('stale', thirdSource, thirdTime, first, 'reinforce', 1)))
    .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  const unpinned = await commit(storage, mutation('omitted-reinforce', thirdSource, thirdTime, first, 'reinforce'))
  expect(unpinned).toMatchObject({ fact_id: first.fact_id, revision: 3 })
  const update = mutation('omitted-update', additional, fourthTime, first, 'update')
  const successor = await commit(storage, update)
  expect(await commit(storage, update)).toMatchObject({ fact_id: successor.fact_id, revision: successor.revision })
  const revisedSuccessor = await commit(storage, mutation('successor-evidence', thirdSource, fifthTime, successor, 'reinforce', 1))
  expect(revisedSuccessor).toMatchObject({ fact_id: successor.fact_id, revision: 2 })
  const retract = mutation('omitted-invalidate', original, sixthTime, successor, 'invalidate')
  await expect(storage.commitConsolidation(retract)).resolves.toMatchObject([{
    fact_id: successor.fact_id, revision: 3, valid_to: sixthTime, recorded_from: sixthTime,
  }])
  const history = await storage.getMemoryHistory(tenant, [namespace], first.fact_id)
  expect(history?.versions.filter(row => 'fact_id' in row && row.fact_id === first.fact_id)).toMatchObject([
    { revision: 1, recorded_to: secondTime },
    { revision: 2, recorded_to: thirdTime },
    { revision: 3, recorded_to: fourthTime },
    { revision: 4, valid_to: fourthTime },
  ])
})

it('resolves concurrent omitted revisions after PostgreSQL slot serialization', async () => {
  const { engine, storage, tenant, original, additional, request, scope, source } = await fixture('PostgreSQL')
  if (engine === undefined) throw new Error('Expected PostgreSQL')
  const first = await commit(storage, request('base-concurrent', original, firstTime))
  const other = await source('second concurrent source')
  const held = createLatch()
  const release = createLatch()
  const secondScoped = createLatch()
  const ctx = { tenantId: tenant, scopeSet: [namespace] }
  function reinforcement(evidence: SourceRef, recordedAt: string, expectedRevision?: number) {
    return {
      expectedScopeEpochs: { [namespace]: scope.deletion_epoch },
      actorId: 'fixture',
      actions: [{
        kind: 'reinforce' as const, targetFactId: first.fact_id, expectedRevision, namespace, recordedAt,
        evidenceLinks: [{
          parentType: 'observation' as const, parentId: evidence.observation_id, parentRevision: 1, relation: 'supports' as const,
          originalSourceId: evidence.observation_id, evidenceFamilyId: evidence.observation_id,
          sourceOffsets: {
            observationId: evidence.observation_id, start: evidence.start, end: evidence.end,
            sourceContentHash: evidence.source_content_hash,
          },
        }],
      }],
    }
  }
  const firstWrite = engine.facts.commitConsolidation(ctx, {
    ...reinforcement(additional, secondTime),
    hooks: { async beforeCommit() { held.release(); await release.promise } },
  })
  const secondWrite = held.promise.then(() => engine.facts.commitConsolidation(ctx, {
    ...reinforcement(other, thirdTime),
    hooks: { async afterScopeLock() { secondScoped.release() } },
  }))
  const writes = Promise.all([firstWrite, secondWrite])
  try {
    await Promise.race([secondScoped.promise, writes])
  } finally {
    release.release()
  }
  const [a, b] = await writes
  expect(a.results).toMatchObject([{ factId: first.fact_id, revision: 2, corroboratedPreviousRevision: 1 }])
  expect(b.results).toMatchObject([{ factId: first.fact_id, revision: 3, corroboratedPreviousRevision: 2 }])
  await expect(engine.facts.commitConsolidation(ctx, reinforcement(other, thirdTime, 2)))
    .rejects.toMatchObject({ code: 'CONFLICT' })
})

it.each(backends)('guards ordinary mixed assertion evidence without relaxing quoted fallback on %s', async (backend) => {
  const { storage, pipeline, principal, original, request } = await fixture(backend)
  const object = await pipeline.ingest(principal, {
    namespace, session_id: 'receipt', source_id: 'fixture', source_event_id: 'image', idempotency_key: 'image',
    speaker_id: 'owner', speaker_role: 'user', modality: 'image',
    object_uri: 'fixture://image', event_time: firstTime,
  })
  const empty = await pipeline.ingest(principal, {
    namespace, session_id: 'receipt', source_id: 'fixture', source_event_id: 'empty', idempotency_key: 'empty',
    speaker_id: 'owner', speaker_role: 'user', content: '', event_time: firstTime,
  })
  const refs: readonly SourceRef[] = [original, ...[object, empty].map(source => ({
    observation_id: source.observation_id, start: 0, end: 0, source_content_hash: source.content_sha256,
    required_for_derivation: true as const,
  }))]
  const base = request('ordinary-guard', original, secondTime, { factId: 'mixed-fact', cardinality: 'single' })
  const [entry] = base.actions
  if (entry === undefined) throw new Error('Expected a proposed claim')
  const mixed = {
    ...base,
    source_observation_ids: refs.map(ref => ref.observation_id),
    actions: [{ ...entry, action: { ...entry.action, source_refs: refs } }],
  }
  await expect(storage.commitRetainFallback(mixed)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
  const outcome = { status: 'committed', fact: { fact_id: 'mixed-fact', revision: 1, source_refs: refs } }
  await expect(storage.commitRetainFallback(mixed, 'assertion')).resolves.toMatchObject(outcome)
  await expect(storage.commitRetainFallback(mixed, 'assertion')).resolves.toMatchObject(outcome)
  await expect(storage.commitRetainFallback({
    ...mixed,
    actions: [{ ...entry, action: { ...entry.action, source_refs: [{ ...original, end: 0 }, ...refs.slice(1)] } }],
  }, 'assertion')).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })

  await pipeline.forget(principal, {
    namespace, request_id: 'delete-mixed-source', idempotency_key: 'delete-mixed-source',
    target_observation_ids: [object.observation_id], reason: 'fixture source withdrawal',
  })
  await expect(storage.commitRetainFallback(mixed, 'assertion')).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
})

it.each(backends)('preserves supported facts alongside reserved equivalent or competing hypotheses on %s', async (backend) => {
  const { storage, original, additional, request } = await fixture(backend)
  const incumbent = await commit(storage, request('support', original, firstTime, { factId: 'supported', cardinality: 'single' }))
  for (const [kind, value] of [['inference', 'online'], ['prediction', 'offline']] as const) {
    const input = withClaim(request(kind, additional, secondTime, { factId: kind, cardinality: 'single' }), value, {})
    const [entry] = input.actions
    if (entry === undefined) throw new Error('Expected a proposed claim')
    const pending = {
      ...input,
      actions: [{
        ...entry,
        new_epistemic_status: 'hypothesis' as const,
        on_equivalent_exists: 'create_distinct' as const,
        action: { ...entry.action, proposition: { ...entry.action.proposition, epistemic_kind: kind } },
      }],
    }
    expect(await commit(storage, pending)).toMatchObject({ fact_id: kind, revision: 1, epistemic_status: 'hypothesis', value })
    expect(await commit(storage, pending)).toMatchObject({ fact_id: kind, revision: 1, epistemic_status: 'hypothesis', value })
  }
  const known = await storage.getMemoryHistory(incumbent.tenant_id, [namespace], incumbent.fact_id)
  expect(known?.versions).toMatchObject([{ fact_id: incumbent.fact_id, revision: 1, epistemic_status: 'supported', valid_to: null }])
})

it.each(backends)('defers supported exclusive assertions into occupied physical slots on %s', async (backend) => {
  const { storage, original, additional, request } = await fixture(backend)
  await commit(storage, request('support-multiple', original, firstTime, { factId: 'supported-many', cardinality: 'multiple' }))
  for (const value of ['online', 'offline']) {
    const reserved = withClaim(
      request('add-' + value, additional, secondTime, { factId: 'reserved-' + value, cardinality: 'single' }),
      value, {},
    )
    expect(await storage.commitRetainFallback(reserved, 'assertion')).toEqual({ status: 'deferred', reason: 'slot_overlap' })
    expect(await storage.getMemoryHistory(reserved.tenant_id, [namespace], 'reserved-' + value)).toBeNull()
  }
})
