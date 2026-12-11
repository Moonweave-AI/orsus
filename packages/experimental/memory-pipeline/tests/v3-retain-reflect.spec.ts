/**
 * Orsus Memory v3 unit tests covering Primitive 1 (`Retain`), Primitive 2 (`Reflect`),
 * explicit `LLM_NOT_CONFIGURED` enforcement (zero degraded non-LLM fallback),
 * Graphiti Edge Invalidation, and `D_closure` deletion across MemCells & Mental Models.
 */

import { describe, expect, it } from 'vitest'
import { resolveV3TaskJsonSchema } from '../src/adapters/model-gateway.ts'
import { MemoryPipelineError } from '../src/errors.ts'
import {
  formatMemCellDialogueText,
  partitionObservationsIntoMemCellWindows,
  validateAndNormalizeEmbedding,
} from '../src/retain.ts'
import type { ObservationRecord, QualifiedNamespace } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NS: QualifiedNamespace = 'project:atlas'
const OTHER_NS: QualifiedNamespace = 'project:secret'

describe('v3 Primitive 1 (Retain) & Primitive 2 (Reflect)', () => {
  it('enforces ACL, idempotency dedup, 409 conflict, UTC normalization, and Working State updates', async () => {
    const { pipeline } = createTestPipeline({
      modelOptions: {
        customJsonHandler: () => ({ memories: [], entity_relations: [] }),
      },
    })
    const alice = makePrincipal('tenant_a', [NS], { principalId: 'alice' })

    // Unauthorized namespace -> 403 FORBIDDEN_SCOPE
    await expect(
      pipeline.ingest(alice, {
        idempotency_key: 'unauth_1',
        namespace: OTHER_NS,
        session_id: 'sess_1',
        source_id: 'chat',
        source_event_id: 'evt_unauth',
        event_time: '2026-12-01T10:00:00Z',
        speaker_id: 'alice',
        speaker_role: 'user',
        content: 'Unauthorized write attempt.',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE', status: 403 })

    // Ingest with non-UTC offset normalizes to UTC and populates Working State
    const payload = {
      idempotency_key: 'obs_1',
      namespace: NS,
      session_id: 'sess_1',
      source_id: 'chat',
      source_event_id: 'evt_1',
      event_time: '2026-12-01T18:00:00+08:00',
      speaker_id: 'alice',
      speaker_role: 'user' as const,
      content: 'Project Atlas starts on PostgreSQL 17 with strict RLS.',
    }
    const r1 = await pipeline.ingest(alice, payload)
    expect(r1.dedup_hit).toBe(false)
    expect(r1.observation_id).toBeTruthy()
    expect(r1.watermarks.committed_sequence).toBe(1)

    // Replay with identical payload -> dedup_hit=true, same observation_id
    const r1Dup = await pipeline.ingest(alice, payload)
    expect(r1Dup.dedup_hit).toBe(true)
    expect(r1Dup.observation_id).toBe(r1.observation_id)

    // Same source_event_id with tampered content -> 409 IDEMPOTENCY_CONTENT_CONFLICT
    await expect(
      pipeline.ingest(alice, { ...payload, content: 'Tampered content under same event id.' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONTENT_CONFLICT', status: 409 })

    // Working State reflects latest normalized UTC turn
    const ws = await pipeline.getWorkingState(alice, NS, 'sess_1')
    expect(ws).not.toBeNull()
    expect(ws?.recent_observations.length).toBe(1)
    expect(ws?.recent_observations[0]?.event_time).toBe('2026-12-01T10:00:00.000Z')
  })

  it('partitions multi-turn sessions into coherent MemCells, runs batched LLM retain_window, and executes Graphiti Edge Invalidation', async () => {
    const retainCalls: string[] = []
    let capturedInitialFactId = ''

    const { pipeline, storage } = createTestPipeline({
      config: {
        retain: {
          window_target_tokens: 600,
          window_max_tokens: 1200,
        },
      },
      modelOptions: {
        customJsonHandler: (input) => {
          if (input.task_type === 'retain_window') {
            retainCalls.push(input.user)
            if (retainCalls.length === 1) {
              return {
                operations: [
                  {
                    op: 'ADD',
                    statement: 'Project Orion director is Clara Chen as of 2026-01-10.',
                    subject_id: 'Project Orion',
                    predicate: 'director',
                    value: 'Clara Chen',
                    memory_kind: 'fact',
                    valid_from: '2026-01-10T09:00:00.000Z',
                  },
                ],
                relations: [
                  {
                    subject: 'Project Orion',
                    predicate: 'directed_by',
                    object: 'Clara Chen',
                    valid_from: '2026-01-10T09:00:00.000Z',
                  },
                ],
              }
            }
            return {
              operations: [
                {
                  op: 'UPDATE',
                  target_fact_id: capturedInitialFactId,
                  statement: 'Project Orion director changed to Kenji Sato on 2026-02-15.',
                  subject_id: 'Project Orion',
                  predicate: 'director',
                  value: 'Kenji Sato',
                  memory_kind: 'fact',
                  valid_from: '2026-02-15T14:00:00.000Z',
                },
                {
                  op: 'EXTENDS',
                  target_fact_id: capturedInitialFactId,
                  statement: 'Kenji Sato operates from the Osaka engineering office.',
                  subject_id: 'Kenji Sato',
                  predicate: 'office',
                  value: 'Osaka engineering office',
                  memory_kind: 'fact',
                  valid_from: '2026-02-15T14:05:00.000Z',
                },
                {
                  op: 'NOOP',
                  statement: 'Duplicate acknowledgment ignored.',
                  subject_id: 'Project Orion',
                  predicate: 'ack',
                  value: 'ok',
                  memory_kind: 'fact',
                },
              ],
              relations: [
                {
                  subject: 'Project Orion',
                  predicate: 'directed_by',
                  object: 'Kenji Sato',
                  valid_from: '2026-02-15T14:00:00.000Z',
                  supersedes_existing: true,
                },
                {
                  subject: 'Kenji Sato',
                  predicate: 'located_in',
                  object: 'Osaka',
                  valid_from: '2026-02-15T14:05:00.000Z',
                },
              ],
            }
          }
          return {}
        },
      },
    })

    const alice = makePrincipal('tenant_v3', [NS], { principalId: 'alice' })

    // Session 1: two turns buffered into 1 MemCell -> flushed in 1 batched LLM call
    await pipeline.ingest(alice, {
      idempotency_key: 's1_t1',
      namespace: NS,
      session_id: 'sess_orion_1',
      source_id: 'chat',
      source_event_id: 's1_t1',
      event_time: '2026-01-10T09:00:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'Who leads Project Orion this quarter?',
    })
    await pipeline.ingest(alice, {
      idempotency_key: 's1_t2',
      namespace: NS,
      session_id: 'sess_orion_1',
      source_id: 'chat',
      source_event_id: 's1_t2',
      event_time: '2026-01-10T09:01:00.000Z',
      speaker_id: 'Bob',
      speaker_role: 'user',
      content: 'Clara Chen is the Project Orion director starting January 10.',
    })

    const flush1 = await pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_orion_1' })
    expect(flush1.memcells).toHaveLength(1)
    expect(flush1.added_facts).toHaveLength(1)
    expect(flush1.edges_created).toBeGreaterThanOrEqual(1)
    expect(retainCalls).toHaveLength(1)

    const initialFact = flush1.added_facts[0]
    if (initialFact === undefined) throw new Error('expected initial fact')
    capturedInitialFactId = initialFact.fact_id

    // Verify MemCell verbatim dialogue formatting includes date + speaker
    const storedMemCells = await storage.getMemCellsByIds?.('tenant_v3', [NS], flush1.memcells.map(m => m.memcell_id))
    expect(storedMemCells?.length).toBe(1)
    expect(storedMemCells?.[0]?.text).toContain('[2026-01-10 09:00] Alice:')
    expect(storedMemCells?.[0]?.text).toContain('[2026-01-10 09:01] Bob:')

    // Session 2: counterfactual director change -> UPDATE closes Clara fact + invalidates old active edge!
    await pipeline.ingest(alice, {
      idempotency_key: 's2_t1',
      namespace: NS,
      session_id: 'sess_orion_2',
      source_id: 'chat',
      source_event_id: 's2_t1',
      event_time: '2026-02-15T14:00:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'Leadership update: Kenji Sato took over as Project Orion director today.',
    })
    await pipeline.ingest(alice, {
      idempotency_key: 's2_t2',
      namespace: NS,
      session_id: 'sess_orion_2',
      source_id: 'chat',
      source_event_id: 's2_t2',
      event_time: '2026-02-15T14:05:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'Kenji works out of the Osaka engineering office.',
    })

    const flush2 = await pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_orion_2' })
    expect(flush2.memcells).toHaveLength(1)
    expect(flush2.updated_facts).toHaveLength(1)
    expect(flush2.extended_facts).toHaveLength(1)

    // Old fact must now be superseded (valid_to closed) and active-only listFacts excludes Clara
    const activeFacts = await storage.listFacts({
      tenant_id: 'tenant_v3',
      namespaces: [NS],
      activeOnly: true,
    })
    expect(activeFacts.some(f => f.statement.includes('Kenji Sato'))).toBe(true)
    expect(activeFacts.some(f => f.statement.includes('Osaka engineering office'))).toBe(true)
    expect(activeFacts.some(f => f.statement.includes('Clara Chen'))).toBe(false)

    // Graphiti Edge Invalidation: active-only edges for Project Orion point to Kenji, NOT Clara!
    const activeEdges = await storage.listAuthorizedGraphEdges({
      tenant_id: 'tenant_v3',
      namespaces: [NS],
      valid_time: { relation: 'any' },
      recorded_time_cutoff: new Date().toISOString(),
      activeOnly: true,
    })
    expect(activeEdges.some(e => e.source_id === 'Project Orion' && e.target_id === 'Kenji Sato')).toBe(true)
    expect(activeEdges.some(e => e.source_id === 'Project Orion' && e.target_id === 'Clara Chen')).toBe(false)
    // Fact-to-fact `updates` and `extends` edges exist
    expect(activeEdges.some(e => e.relation === 'updates' && e.target_id === initialFact.fact_id)).toBe(true)
    expect(activeEdges.some(e => e.relation === 'extends' && e.target_id === initialFact.fact_id)).toBe(true)
  })

  it('fails loudly with LLM_NOT_CONFIGURED on flushSession and reflect when LLM is unavailable (zero non-LLM fallback)', async () => {
    const { pipeline } = createTestPipeline({
      modelOptions: {
        customJsonHandler: () => {
          throw new MemoryPipelineError({
            code: 'LLM_NOT_CONFIGURED',
            message: 'Configure an LLM provider in Orsus Settings to enable memory retain/reflect.',
          })
        },
      },
    })
    const alice = makePrincipal('tenant_no_llm', [NS], { principalId: 'alice' })

    const obs = await pipeline.ingest(alice, {
      idempotency_key: 'no_llm_1',
      namespace: NS,
      session_id: 'sess_no_llm',
      source_id: 'chat',
      source_event_id: 'no_llm_1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Remember my preferred region is Tokyo.',
    })

    // Flushing session MUST throw explicit LLM_NOT_CONFIGURED rather than silently degrading
    await expect(
      pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_no_llm' }),
    ).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED', status: 503 })

    // Even if a fact is committed explicitly, reflect MUST throw LLM_NOT_CONFIGURED when LLM is unavailable
    await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'alice',
          predicate: 'region',
          value: 'Tokyo',
          statement: 'Alice prefers Tokyo region.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'preference',
          cardinality: 'single',
          epistemic_kind: 'reported_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-12-01T10:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: obs.observation_id,
          start: 0,
          end: codePointLength('Remember my preferred region is Tokyo.'),
          source_content_hash: sha256Hex('Remember my preferred region is Tokyo.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Explicit preference',
        uncertainty: 'low',
      }],
    })

    await expect(
      pipeline.reflect(alice, { namespace: NS, force: true }),
    ).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED', status: 503 })
  })

  it('synthesizes grounded Mental Models (scope_profile + recurring entity) via Reflect and purges them completely under D_closure forget', async () => {
    const { pipeline, storage, models } = createTestPipeline({
      config: {
        reflect: { min_new_facts: 2, entity_min_facts: 2, max_entity_models_per_run: 8 },
      },
      modelOptions: {
        customJsonHandler: (input) => {
          if (input.task_type === 'retain_window') {
            return {
              operations: [
                {
                  op: 'ADD',
                  statement: 'Alice leads Platform Infrastructure in Tokyo.',
                  subject_id: 'Alice',
                  predicate: 'role',
                  value: 'Platform Infrastructure Lead',
                  memory_kind: 'fact',
                  valid_from: '2026-03-01T09:00:00.000Z',
                },
                {
                  op: 'ADD',
                  statement: 'Alice prefers Rust and TypeScript for backend services.',
                  subject_id: 'Alice',
                  predicate: 'languages',
                  value: 'Rust and TypeScript',
                  memory_kind: 'preference',
                  valid_from: '2026-03-01T09:01:00.000Z',
                },
              ],
              relations: [],
            }
          }
          if (input.task_type === 'reflect_mental_model') {
            const isEntity = input.user.includes('"model_kind":"entity"')
            return isEntity
              ? {
                title: 'Alice',
                content: 'Alice leads Platform Infrastructure in Tokyo and prefers Rust and TypeScript.',
              }
              : {
                title: 'Scope Profile',
                content: 'Platform Infrastructure team in Tokyo led by Alice using Rust and TypeScript.',
              }
          }
          return {}
        },
      },
    })

    const alice = makePrincipal('tenant_reflect', [NS], { principalId: 'alice' })
    const o1 = await pipeline.ingest(alice, {
      idempotency_key: 'ref_1',
      namespace: NS,
      session_id: 'sess_ref',
      source_id: 'chat',
      source_event_id: 'ref_1',
      event_time: '2026-03-01T09:00:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'I lead Platform Infrastructure in Tokyo.',
    })
    await pipeline.ingest(alice, {
      idempotency_key: 'ref_2',
      namespace: NS,
      session_id: 'sess_ref',
      source_id: 'chat',
      source_event_id: 'ref_2',
      event_time: '2026-03-01T09:01:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'I prefer Rust and TypeScript for backend services.',
    })

    const flush = await pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_ref' })
    expect(flush.memcells).toHaveLength(1)
    expect(flush.added_facts).toHaveLength(2)
    const firstMemCellId = flush.memcells[0]?.memcell_id ?? ''
    expect(firstMemCellId.length).toBeGreaterThan(0)

    const refRes = await pipeline.reflect(alice, { namespace: NS })
    expect(refRes.skipped_reason).toBeUndefined()
    expect(refRes.updated_models.length).toBeGreaterThanOrEqual(2)
    expect(refRes.updated_models.some(m => m.model_key === 'scope_profile')).toBe(true)
    expect(refRes.updated_models.some(m => m.model_key === 'entity:alice')).toBe(true)

    const listed = await pipeline.listMentalModels(alice, { namespace: NS })
    expect(listed.length).toBeGreaterThanOrEqual(2)
    for (const mm of listed) {
      expect(mm.source_observation_ids).toContain(o1.observation_id)
      expect(mm.source_memcell_ids).toContain(firstMemCellId)
    }

    // D_closure deletion of o1 MUST cascade into derived MemCells (`MC:`) AND Mental Models (`MM:`)!
    const forgetReceipt = await pipeline.forget(alice, {
      request_id: 'del_ref_o1',
      idempotency_key: 'del_ref_o1',
      namespace: NS,
      target_observation_ids: [o1.observation_id],
      reason: 'GDPR delete Alice Tokyo observation',
    })
    expect(forgetReceipt.closure.observation_ids).toContain(o1.observation_id)
    expect(forgetReceipt.closure.memcell_ids ?? []).toContain(firstMemCellId)
    expect((forgetReceipt.closure.mental_model_ids ?? []).length).toBeGreaterThanOrEqual(2)
    expect(forgetReceipt.purged_projections).toContain('memcells')
    expect(forgetReceipt.purged_projections).toContain('mental_models')
    expect(models.purgedObjectIds).toContain(firstMemCellId)

    // Post-deletion: zero Mental Models and zero MemCells survive!
    const remainingModels = await pipeline.listMentalModels(alice, { namespace: NS })
    expect(remainingModels).toHaveLength(0)
    const remainingMemCells = await storage.getMemCellsByIds?.('tenant_reflect', [NS], [firstMemCellId])
    expect(remainingMemCells ?? []).toHaveLength(0)
  })

  it('validates embedding normalization and dialogue partitioning helpers cleanly', () => {
    const unit = validateAndNormalizeEmbedding([3, 4], 2)
    expect(unit[0]).toBeCloseTo(0.6, 5)
    expect(unit[1]).toBeCloseTo(0.8, 5)

    expect(() => validateAndNormalizeEmbedding([1, 2, 3], 2)).toThrow(/dimension mismatch/u)
    expect(() => validateAndNormalizeEmbedding([0, 0], 2)).toThrow(/near-zero norm/u)
    expect(() => validateAndNormalizeEmbedding([Number.NaN, 1], 2)).toThrow(/non-finite/u)

    const mockObs = (seq: number, iso: string, text: string): ObservationRecord => ({
      schema_version: 'observation.v1',
      observation_id: `obs_${String(seq)}`,
      tenant_id: 't1',
      owner_id: 'alice',
      namespace: NS,
      session_id: 's1',
      source_id: 'chat',
      source_event_id: `ev_${String(seq)}`,
      dedup_key: `t1|chat|ev_${String(seq)}`,
      sequence: seq,
      event_time: iso,
      received_at: iso,
      speaker_id: 'Alice',
      speaker_role: 'user',
      modality: 'text',
      source_kind: 'direct_statement',
      content: text,
      object_uri: null,
      content_sha256: sha256Hex(text),
      parent_observation_id: null,
      original_source_id: `chat:ev_${String(seq)}`,
      evidence_family_id: `chat:ev_${String(seq)}`,
      tool_execution_id: null,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      time_quality: 'verified_clock',
      acl_version: 1,
      retention_policy_id: 'default',
      idempotency_key: `idem_${String(seq)}`,
      metadata: {},
    })

    const obsList = [
      mockObs(1, '2026-05-01T10:00:00.000Z', 'First turn with enough words to fill part of a window.'),
      mockObs(2, '2026-05-01T10:01:00.000Z', 'Second turn continuing the same conversation cleanly.'),
      mockObs(3, '2026-05-01T10:02:00.000Z', 'Third turn exceeding max_window_turns splits into a new window.'),
    ]
    const windows = partitionObservationsIntoMemCellWindows(obsList, 30, 45, t => Math.max(1, Math.ceil(t.length / 4)))
    expect(windows.length).toBeGreaterThanOrEqual(2)
    expect(windows.reduce((acc, w) => acc + w.length, 0)).toBe(3)

    const formatted = formatMemCellDialogueText(windows[0] ?? [])
    expect(formatted).toContain('[2026-05-01 10:00] Alice: First turn')
    expect(formatted).toContain('[2026-05-01 10:01] Alice: Second turn')

    // All 4 v3 generative tasks expose explicit typed JSON schemas (non-empty properties for Gemini responseSchema)
    for (const taskType of ['retain_window', 'reconcile_facts', 'reflect_mental_model', 'recall_verifier'] as const) {
      const schema = resolveV3TaskJsonSchema(taskType)
      expect(schema.type).toBe('object')
      expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThanOrEqual(1)
      expect((schema.required ?? []).length).toBeGreaterThanOrEqual(1)
    }
  })

  it('recovers or falls back cleanly on malformed LLM-emitted valid_from strings during retain_window (#260)', async () => {
    const { pipeline } = createTestPipeline({
      modelOptions: {
        customJsonHandler: () => ({
          operations: [
            {
              op: 'ADD',
              statement: 'Caroline adopted a golden retriever.',
              subject_id: 'Caroline',
              predicate: 'pet',
              value: 'golden retriever',
              memory_kind: 'fact',
              valid_from: '2023-01-28T13:17:00.000ZBoolean false omit if not needed',
            },
            {
              op: 'ADD',
              statement: 'Caroline joined a pottery class.',
              subject_id: 'Caroline',
              predicate: 'hobby',
              value: 'pottery class',
              memory_kind: 'fact',
              valid_from: 'not-a-timestamp-at-all',
            },
          ],
          relations: [
            {
              subject: 'Caroline',
              predicate: 'owns',
              object: 'golden retriever',
              valid_from: 'garbage-date-string',
            },
          ],
        }),
      },
    })
    const alice = makePrincipal('tenant_malformed_ts', [NS], { principalId: 'alice' })
    await pipeline.ingest(alice, {
      idempotency_key: 'm_ts_1',
      namespace: NS,
      session_id: 'sess_m_ts',
      source_id: 'chat',
      source_event_id: 'm_ts_1',
      event_time: '2023-01-28T13:17:00.000Z',
      speaker_id: 'Caroline',
      speaker_role: 'user',
      content: 'I adopted a golden retriever and joined a pottery class.',
    })
    const flushed = await pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_m_ts' })
    expect(flushed.added_facts).toHaveLength(2)
    expect(flushed.added_facts[0]?.valid_from).toBe('2023-01-28T13:17:00.000Z')
    expect(flushed.added_facts[1]?.valid_from).toBe('2023-01-28T13:17:00.000Z')
    expect(flushed.edges_created).toBe(1)
  })

  it('recovers from OUTPUT_TRUNCATED via halving split in Retain and isolates per-model truncation in Reflect (#264)', async () => {
    let retainCallCount = 0
    let reflectCallCount = 0
    const { pipeline } = createTestPipeline({
      config: {
        reflect: { min_new_facts: 1, entity_min_facts: 2, max_entity_models_per_run: 5 },
      },
      modelOptions: {
        customJsonHandler: (input) => {
          if (input.task_type === 'retain_window') {
            retainCallCount += 1
            // First batched call over both observations overflows output budget
            if (input.input_source_ids.length > 1) {
              throw Object.assign(new Error('Structured output rejected at layer syntax (OUTPUT_TRUNCATED)'), {
                code: 'TRUNCATED_OUTPUT',
              })
            }
            // Split halves succeed cleanly!
            const isFirst = input.user.includes('pottery')
            return {
              operations: [{
                op: 'ADD',
                statement: isFirst ? 'Alice practices pottery on Sundays.' : 'Alice runs 10km every Tuesday.',
                subject_id: 'Alice',
                predicate: isFirst ? 'sunday_hobby' : 'tuesday_routine',
                value: isFirst ? 'pottery' : '10km run',
                memory_kind: 'fact',
                valid_from: '2026-06-01T10:00:00.000Z',
              }],
              relations: [],
            }
          }
          if (input.task_type === 'reflect_mental_model') {
            reflectCallCount += 1
            // First model (scope_profile) truncates; entity:alice MUST still succeed without aborting reflect()!
            if (reflectCallCount === 1) {
              throw Object.assign(new Error('Structured output rejected at layer syntax (OUTPUT_TRUNCATED)'), {
                code: 'TRUNCATED_OUTPUT',
              })
            }
            return {
              title: 'Alice',
              content: 'Alice practices pottery on Sundays and runs 10km every Tuesday.',
              cited_fact_ids: [],
            }
          }
          return {}
        },
      },
    })

    const alice = makePrincipal('tenant_trunc', [NS], { principalId: 'alice' })
    await pipeline.ingest(alice, {
      idempotency_key: 'tr_1',
      namespace: NS,
      session_id: 'sess_tr',
      source_id: 'chat',
      source_event_id: 'tr_1',
      event_time: '2026-06-01T10:00:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'I practice pottery on Sundays.',
    })
    await pipeline.ingest(alice, {
      idempotency_key: 'tr_2',
      namespace: NS,
      session_id: 'sess_tr',
      source_id: 'chat',
      source_event_id: 'tr_2',
      event_time: '2026-06-01T10:01:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'I also run 10km every Tuesday.',
    })

    const flushed = await pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_tr' })
    expect(retainCallCount).toBe(3) // 1 failed full window + 2 recovered halves!
    expect(flushed.memcells).toHaveLength(1) // Verbatim MemCell preserved intact
    expect(flushed.added_facts).toHaveLength(2)

    const refRes = await pipeline.reflect(alice, { namespace: NS, force: true })
    expect(reflectCallCount).toBe(2)
    expect(refRes.updated_models).toHaveLength(1)
    expect(refRes.updated_models[0]?.model_key).toBe('entity:alice')
  })

  it('skips duplicate retain_window LLM calls on mcRes.dedup_hit across restarts or HTTP retries (#301)', async () => {
    let llmCalls = 0
    const handler = () => {
      llmCalls += 1
      return {
        operations: [{
          op: 'ADD',
          statement: 'Alice works on Orsus Memory v3.',
          subject_id: 'Alice',
          predicate: 'project',
          value: 'Orsus Memory v3',
          memory_kind: 'fact',
          valid_from: '2026-07-01T10:00:00.000Z',
        }],
        relations: [],
      }
    }
    const { pipeline: p1, storage } = createTestPipeline({ modelOptions: { customJsonHandler: handler } })
    const alice = makePrincipal('tenant_dedup', [NS], { principalId: 'alice' })

    await p1.ingest(alice, {
      idempotency_key: 'dup_1',
      namespace: NS,
      session_id: 'sess_dup',
      source_id: 'chat',
      source_event_id: 'dup_1',
      event_time: '2026-07-01T10:00:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'I work on Orsus Memory v3.',
    })
    const firstFlush = await p1.flushSession(alice, { namespace: NS, session_id: 'sess_dup' })
    expect(firstFlush.memcells).toHaveLength(1)
    expect(firstFlush.added_facts).toHaveLength(1)
    expect(llmCalls).toBe(1)

    // Simulate process restart / fresh in-memory RetainSessionBuffer over the SAME durable storage
    const { pipeline: p2 } = createTestPipeline({ storage, modelOptions: { customJsonHandler: handler } })
    const retryFlush = await p2.flushSession(alice, { namespace: NS, session_id: 'sess_dup' })
    expect(retryFlush.memcells).toHaveLength(1)
    expect(retryFlush.memcells[0]?.memcell_id).toBe(firstFlush.memcells[0]?.memcell_id)
    expect(retryFlush.added_facts).toHaveLength(0)
    expect(retryFlush.model_run_ids).toHaveLength(0)
    expect(llmCalls).toBe(1) // ZERO duplicate LLM calls!
  })

  it('reconciles Fact #1 past 120 older facts via getFactsByIds + Mem0/Graphiti reconcile_facts (V3-P0-A) and rethrows 429/5xx loudly (V3-P0-B)', async () => {
    let seenReconcileExistingIds: string[] = []
    let reconcileCalls = 0
    let targetFactId = ''
    let injectError: Error | null = null

    const { pipeline, storage } = createTestPipeline({
      modelOptions: {
        customJsonHandler: (input) => {
          if (injectError !== null) throw injectError
          if (input.task_type === 'retain_window') {
            // Simulate realistic Mem0 Step 1: emits untargeted ADD candidate (target_fact_id: null)
            return {
              operations: [{
                op: 'ADD',
                target_fact_id: null,
                statement: 'Project Helios director changed to Mina.',
                subject_id: 'Project Helios',
                predicate: 'director',
                value: 'Mina',
                memory_kind: 'fact',
                valid_from: '2026-08-01T10:00:00.000Z',
              }],
              relations: [{
                subject: 'Project Helios',
                predicate: 'directed_by',
                object: 'Mina',
                valid_from: '2026-08-01T10:00:00.000Z',
                supersedes_existing: true,
              }],
            }
          }
          if (input.task_type === 'reconcile_facts') {
            reconcileCalls += 1
            const match = /<untrusted_memory_data[^>]*>\n([\s\S]*?)\n<\/untrusted_memory_data>/u.exec(input.user)
            if (match?.[1] !== undefined) {
              const payload = JSON.parse(match[1]) as {
                readonly existing_facts?: readonly { readonly fact_id: string }[]
              }
              seenReconcileExistingIds = (payload.existing_facts ?? []).map(f => f.fact_id)
            }
            return {
              decisions: [{
                candidate_index: 0,
                op: 'UPDATE',
                target_fact_id: targetFactId,
                additional_invalidate_fact_ids: [],
              }],
            }
          }
          return {}
        },
      },
    })
    const alice = makePrincipal('tenant_p0ab', [NS], { principalId: 'alice' })

    // Seed Fact #1 + its active entity graph edge FIRST, then 120 unrelated distractor facts (> 60-fact cap!)
    const oTarget = await pipeline.ingest(alice, {
      idempotency_key: 'p0a_target',
      namespace: NS,
      session_id: 'sess_seed_target',
      source_id: 'hr',
      source_event_id: 'p0a_target',
      event_time: '2026-01-01T00:00:00.000Z',
      speaker_id: 'HR',
      speaker_role: 'tool',
      content: 'Project Helios director is Victor.',
    })
    const propTarget = await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'Project Helios',
          predicate: 'director',
          value: 'Victor',
          statement: 'Project Helios director is Victor.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'org',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-01-01T00:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: oTarget.observation_id,
          start: 0,
          end: codePointLength('Project Helios director is Victor.'),
          source_content_hash: sha256Hex('Project Helios director is Victor.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Initial Helios director',
        uncertainty: 'low',
      }],
    })
    targetFactId = propTarget.committed_facts[0]?.fact_id ?? ''
    expect(targetFactId.length).toBeGreaterThan(0)
    await storage.saveGraphEdge({
      edge_id: 'edge_helios_victor',
      tenant_id: 'tenant_p0ab',
      namespace: NS,
      source_id: 'Project Helios',
      target_id: 'Victor',
      relation: 'related_to',
      valid_from: '2026-01-01T00:00:00.000Z',
      valid_to: null,
      recorded_from: '2026-01-01T00:00:00.000Z',
      recorded_to: null,
      epistemic_status: 'supported',
      retention_status: 'active',
      source_refs: [],
      weight: 1,
    })

    for (let i = 1; i <= 120; i += 1) {
      const stmt = `Distractor service node_${String(i)} runs kernel build ${String(i)}.0.`
      const o = await pipeline.ingest(alice, {
        idempotency_key: `p0a_d_${String(i)}`,
        namespace: NS,
        session_id: `sess_dist_${String(i)}`,
        source_id: 'ci',
        source_event_id: `p0a_d_${String(i)}`,
        event_time: `2026-02-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
        speaker_id: 'CI',
        speaker_role: 'tool',
        content: stmt,
      })
      await pipeline.proposeFacts(alice, {
        namespace: NS,
        actions: [{
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: `node_${String(i)}`,
            predicate: 'kernel_build',
            value: `${String(i)}.0`,
            statement: stmt,
            polarity: 'positive',
            modality: 'asserted',
            qualifiers: {},
            category: 'infra',
            cardinality: 'single',
            epistemic_kind: 'observed_fact',
          },
          relation_to_prior: 'independent',
          valid_from: `2026-02-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [{
            observation_id: o.observation_id,
            start: 0,
            end: codePointLength(stmt),
            source_content_hash: sha256Hex(stmt),
          }],
          reason_code: 'new_evidence',
          brief_justification: 'Distractor fact',
          uncertainty: 'low',
        }],
      })
    }

    // Direct getFactsByIds check: Fact #1 fetched cleanly even past 120 newer facts
    const directFetched = await storage.getFactsByIds?.('tenant_p0ab', [NS], [targetFactId], { activeOnly: true })
    expect(directFetched?.map(f => f.fact_id)).toEqual([targetFactId])

    // Flush MemCell #121: Step 2 per-fact search + getFactsByIds -> Step 3 reconcile_facts -> supersedes Fact #1 + invalidates edge!
    await pipeline.ingest(alice, {
      idempotency_key: 'p0a_update',
      namespace: NS,
      session_id: 'sess_helios_upd',
      source_id: 'hr',
      source_event_id: 'p0a_update',
      event_time: '2026-08-01T10:00:00.000Z',
      speaker_id: 'HR',
      speaker_role: 'tool',
      content: 'Project Helios director changed from Victor to Mina.',
    })
    const updFlush = await pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_helios_upd' })
    expect(reconcileCalls).toBe(1)
    expect(seenReconcileExistingIds).toContain(targetFactId)
    expect(updFlush.updated_facts).toHaveLength(1)
    expect(updFlush.updated_facts[0]?.supersedes_fact_id).toBe(targetFactId)

    // Verify Fact #1 is closed (is_latest=false, valid_to != null), ONLY Mina is active, and Victor graph edge is invalidated!
    const activeHeliosFacts = await storage.listFacts({
      tenant_id: 'tenant_p0ab',
      namespaces: [NS],
      subject_id: 'Project Helios',
      activeOnly: true,
    })
    expect(activeHeliosFacts).toHaveLength(1)
    expect(activeHeliosFacts[0]?.statement).toContain('Mina')

    const fact1After = await storage.getFactsByIds?.('tenant_p0ab', [NS], [targetFactId], { activeOnly: true })
    expect(fact1After ?? []).toHaveLength(0)

    const activeEdges = await storage.listAuthorizedGraphEdges({
      tenant_id: 'tenant_p0ab',
      namespaces: [NS],
      valid_time: { relation: 'any' },
      recorded_time_cutoff: new Date().toISOString(),
      activeOnly: true,
    })
    expect(activeEdges.some(e => e.source_id === 'Project Helios' && e.target_id === 'Mina')).toBe(true)
    expect(activeEdges.some(e => e.source_id === 'Project Helios' && e.target_id === 'Victor')).toBe(false)

    // V3-P0-B: HTTP 429 RATE_LIMITED and 5xx MUST rethrow loudly in BOTH Retain and Reflect (never silently 0 facts!)
    injectError = Object.assign(new Error('Gemini daily quota exceeded (429)'), { code: 'RATE_LIMITED', status: 429 })
    await pipeline.ingest(alice, {
      idempotency_key: 'p0b_429',
      namespace: NS,
      session_id: 'sess_p0b',
      source_id: 'chat',
      source_event_id: 'p0b_429',
      event_time: '2026-08-02T10:00:00.000Z',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'Important update during quota exhaustion.',
    })
    await expect(
      pipeline.flushSession(alice, { namespace: NS, session_id: 'sess_p0b' }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 })
    await expect(
      pipeline.reflect(alice, { namespace: NS, force: true }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 })
  })
})
