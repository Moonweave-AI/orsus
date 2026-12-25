/**
 * Deterministic V9 Unified CLS Architecture Proof Suite (zero cloud API calls).
 * Proves all 6 Spec Section 8.1 invariants across SQLite and PostgreSQL 17:
 *   1. ICU UAX #29 lossless discourse reversibility & single-sentence `superseded_at` isolation;
 *   2. Phase 1–2 transient retry recovery & single-window failure isolation (`unknown_source_count === 0`);
 *   3. Degree-300 hub entity query-aware Boltzmann Softmax PPR (`tau = 0.15`, ungated);
 *   4. Dynamic temporal target `A -> B` (`current` vs historical `point` vs `longitudinal`);
 *   5. Homogeneous CELF submodular packing under strict budget with lossless L0 interval union & exact `PresentedSourceSpan`;
 *   6. Disjunctive-conjunctive `D_closure` cascade across L0–L3 & SQLite backup-restore anti-resurrection;
 *   7. OpenAI strict JSON Schema validation of all 5 V9 structured task schemas.
 */

import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmbeddedMemoryStorage, EmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { compileOpenAiSchema } from '@moonweaveai/orsus-experimental-memory-models'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import {
  ASSESS_EVIDENCE_GAP_V9_SCHEMA,
  EXTRACT_WINDOW_V9_SCHEMA,
  RECONCILE_STATE_V9_SCHEMA,
  RESOLVE_QUERY_TIME_V9_SCHEMA,
  SYNTHESIZE_COMMUNITY_V9_SCHEMA,
} from '../src/adapters/structured-task.ts'
import { DEFAULT_EMBEDDING_SPACE_ID } from '../src/config.ts'
import { partitionDiscourseUnits } from '../src/discourse.ts'
import { runQueryAwareEntityPpr } from '../src/graph-ppr.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { CompleteMemoryStoragePort, MemoryModelPort, V9UnifiedStorageHit } from '../src/ports.ts'
import { packUnifiedCandidatesCelf } from '../src/submodular-pack.ts'
import { describeRetainProjection } from '../src/retain-projection.ts'
import type { QualifiedNamespace, UnifiedMemoryCandidate } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, keepSecondStatements, makePrincipal, modelFixtureRows, semanticTestVector } from './helpers.ts'

const NS: QualifiedNamespace = 'project:v9-proofs'
const SPACE_ID = DEFAULT_EMBEDDING_SPACE_ID

async function openBackendStorage(
  backend: 'SQLite' | 'PostgreSQL',
  tenantId: string,
): Promise<CompleteMemoryStoragePort> {
  if (backend === 'SQLite') {
    const embedded = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { embedded.close() })
    await embedded.registerEmbeddingSpace({
      tenant_id: tenantId,
      embedding_space_id: SPACE_ID,
      model_id: 'Qwen/Qwen3-Embedding-0.6B',
      model_revision: 'pinned-test-rev-001',
      tokenizer_revision: 'pinned-test-rev-001',
      dimensions: 1024,
      pooling: 'last_valid_token',
      normalize: true,
      query_template_version: 'memory-query-v1',
      document_template_version: 'none',
      status: 'active',
      created_at: '2026-01-01T00:00:00.000Z',
    })
    return embedded
  }
  const postgres = await createMigratedTestEngine()
  onTestFinished(async () => { await postgres.close() })
  await postgres.scopes.ensureScope({ tenantId, scopeSet: [NS] }, { scopeId: NS, namespaceKind: 'project' })
  await postgres.search.registerEmbeddingSpace(
    { tenantId, scopeSet: [NS] },
    {
      embeddingSpaceId: SPACE_ID,
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: 'pinned-test-rev-001',
      tokenizerRevision: 'pinned-test-rev-001',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      normalize: true,
      queryTemplateVersion: 'memory-query-v1',
      documentTemplateVersion: 'none',
      maxInputTokens: 8192,
      outputDtype: 'float16',
      distanceMetric: 'cosine',
      status: 'active',
    },
  )
  return new PgStorageAdapter(postgres)
}

describe('V9 Unified CLS Deterministic Architecture Proofs', () => {
  it('compiles all 5 V9 structured JSON schemas under OpenAI strict mode', () => {
    const schemas = [
      ['extract_window', EXTRACT_WINDOW_V9_SCHEMA],
      ['reconcile_state', RECONCILE_STATE_V9_SCHEMA],
      ['synthesize_community', SYNTHESIZE_COMMUNITY_V9_SCHEMA],
      ['resolve_query_time', RESOLVE_QUERY_TIME_V9_SCHEMA],
      ['assess_evidence_gap', ASSESS_EVIDENCE_GAP_V9_SCHEMA],
    ] as const
    for (const [name, schema] of schemas) {
      const compiled = compileOpenAiSchema({ name, version: '1', schema })
      expect(compiled.schema.name).toBe(name)
      expect(compiled.schema.schema.additionalProperties).toBe(false)
    }
  })

  it('guarantees lossless ICU UAX #29 segmentation across multilingual, CJK, emoji, code, and numbered lists', () => {
    const samples = [
      'Alice lives in Austin. Alice plays violin! Does she travel? Yes — often.',
      '她住在上海。她每周二学习钢琴！项目代号是 `rk3588_revD.v2()`，测试状态 🚀✨ 通过。',
      '日本語の最初の文です。二番目の文も正確に分割されます！',
      '1. Check `config.retain.max_parallel_windows`.\n2. Run `pnpm run build`.\n3. Verify 0 leaks.',
      'A'.repeat(2000),
    ]
    const countTokens = (t: string): number => Math.max(1, Math.ceil(t.length / 4))
    for (const text of samples) {
      const units = partitionDiscourseUnits(text, 8192, countTokens, 768)
      expect(units.length).toBeGreaterThan(0)
      expect(units.map(u => u.text).join('')).toBe(text)
      const cps = Array.from(text)
      let prevCpEnd = 0
      let prevCharEnd = 0
      for (const unit of units) {
        expect(unit.start_code_point).toBe(prevCpEnd)
        expect(unit.end_code_point).toBeGreaterThan(unit.start_code_point)
        expect(unit.end_code_point - unit.start_code_point).toBeLessThanOrEqual(768)
        expect(cps.slice(unit.start_code_point, unit.end_code_point).join('')).toBe(unit.text)
        expect(text.slice(unit.char_start, unit.char_end)).toBe(unit.text)
        expect(unit.char_start).toBe(prevCharEnd)
        prevCpEnd = unit.end_code_point
        prevCharEnd = unit.char_end
      }
      expect(prevCpEnd).toBe(cps.length)
      expect(prevCharEnd).toBe(text.length)
    }
  })

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'isolates single-sentence superseded_at without hiding sibling sentences on %s',
    async (backend) => {
      const tenant = `v9-uax-${randomUUID()}`
      const storage = await openBackendStorage(backend, tenant)
      const principal = makePrincipal(tenant, [NS])

      let currentTime = '2026-01-10T00:00:00.000Z'
      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date(currentTime),
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              const units = modelFixtureRows(input, 'units')
              const full = units.map(u => (typeof u['text'] === 'string' ? u['text'] : '')).join('')
              if (full.includes('Austin')) {
                const austinIdx = units.findIndex(u => typeof u['text'] === 'string' && u['text'].includes('Austin'))
                const violinIdx = units.findIndex(u => typeof u['text'] === 'string' && u['text'].includes('violin'))
                return {
                  episodes: [{
                    narrative_text: 'Alice lives in Austin and plays violin.',
                    valid_from: '2026-01-10T00:00:00.000Z',
                    valid_to: null,
                    unit_indices: [austinIdx, violinIdx].filter(i => i >= 0),
                  }],
                  assertions: [
                    {
                      statement: 'Alice lives in Austin.',
                      valid_from: '2026-01-10T00:00:00.000Z',
                      valid_to: null,
                      relations: [
                        { source: 'Alice', relation: 'lives_in', target: 'Austin' },
                      ],
                      unit_indices: austinIdx >= 0 ? [austinIdx] : [0],
                    },
                    {
                      statement: 'Alice plays violin.',
                      valid_from: '2026-01-10T00:00:00.000Z',
                      valid_to: null,
                      relations: [
                        { source: 'Alice', relation: 'plays', target: 'violin' },
                      ],
                      unit_indices: violinIdx >= 0 ? [violinIdx] : [0],
                    },
                  ],
                }
              }
              return {
                episodes: [{
                  narrative_text: 'Alice relocated to Seattle.',
                  valid_from: '2026-06-10T00:00:00.000Z',
                  valid_to: null,
                  unit_indices: [0],
                }],
                assertions: [{
                  statement: 'Alice lives in Seattle.',
                  valid_from: '2026-06-10T00:00:00.000Z',
                  valid_to: null,
                  relations: [
                    { source: 'Alice', relation: 'lives_in', target: 'Seattle' },
                  ],
                  unit_indices: [0],
                }],
              }
            }
            if (input.task_type === 'reconcile_state') {
              const candidates = modelFixtureRows(input, 'candidates')
              const existing = modelFixtureRows(input, 'existing_facts')
              return {
                decisions: candidates.map((cand) => {
                  const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                  const idx = typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0
                  if (stmt.includes('Seattle')) {
                    const austinFact = existing.find(
                      f => typeof f['statement'] === 'string' && f['statement'].includes('Austin'),
                    )
                    if (austinFact !== undefined && typeof austinFact['fact_id'] === 'string') {
                      return {
                        assertion_index: idx,
                        op: 'UPDATE',
                        target_fact_ids: [austinFact['fact_id']],
                        refined_statement: 'Alice lives in Seattle.',
                        effective_at: '2026-06-10T00:00:00.000Z',
                      }
                    }
                  }
                  return {
                    assertion_index: idx,
                    op: 'ADD',
                    target_fact_ids: [],
                    refined_statement: null,
                    effective_at: null,
                  }
                }),
              }
            }
            return undefined
          },
        },
      })

      const turn1 = await pipeline.ingest(principal, {
        idempotency_key: 'uax-turn-1',
        namespace: NS,
        session_id: 'sess-uax',
        source_id: 'chat',
        source_event_id: 'e1',
        event_time: '2026-01-10T00:00:00.000Z',
        speaker_id: 'Alice',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Alice lives in Austin. Alice plays violin.',
      })
      const flush1 = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-uax' })
      expect(flush1.added_facts).toHaveLength(2)

      currentTime = '2026-06-10T00:00:00.000Z'
      await pipeline.ingest(principal, {
        idempotency_key: 'uax-turn-2',
        namespace: NS,
        session_id: 'sess-uax',
        source_id: 'chat',
        source_event_id: 'e2',
        event_time: '2026-06-10T00:00:00.000Z',
        speaker_id: 'Alice',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Alice moved and now lives in Seattle.',
      })
      const flush2 = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-uax' })
      expect(flush2.updated_facts.length).toBeGreaterThanOrEqual(1)
      expect(await keepSecondStatements(storage, pipeline, principal, tenant, NS)).toBe(1)

      const l0Units = await storage.getSourcePassages({
        tenant_id: tenant,
        namespaces: [NS],
        sources: [{ namespace: NS, observation_id: turn1.observation_id }],
        source_time: { kind: 'event', valid_time: { relation: 'any' } },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        limit: 10,
      })
      expect(l0Units.map(u => u.text).join('')).toBe('Alice lives in Austin. Alice plays violin.')
      expect(l0Units.length).toBe(2)

      const currentHits = await storage.searchUnifiedBm25({
        tenant_id: tenant,
        namespaces: [NS],
        query: 'Alice violin Austin Seattle',
        temporal_window: { start_utc: '2026-09-01T00:00:00.000Z', end_utc: null },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        granularities: ['source_unit'],
        limit: 10,
      })
      const austinUnit = currentHits.find(h => h.text.includes('Austin'))
      const violinUnit = currentHits.find(h => h.text.includes('violin'))
      expect(violinUnit).toBeDefined()
      expect(violinUnit?.valid_to).toBeNull()
      // Exclusively superseded sentence carries `valid_to` (from `superseded_at`) and is filtered out at current time,
      // while historical lookup still sees it verbatim.
      expect(austinUnit).toBeUndefined()
      const historicalHits = await storage.searchUnifiedBm25({
        tenant_id: tenant,
        namespaces: [NS],
        query: 'Austin',
        temporal_window: { start_utc: '2026-03-01T00:00:00.000Z', end_utc: '2026-03-01T00:00:00.000Z' },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        granularities: ['source_unit'],
        limit: 10,
      })
      expect(historicalHits.some(h => h.text.includes('Austin'))).toBe(true)
    },
  )

  it('recovers from transient errors with backoff and isolates persistent single-window failure', async () => {
    const tenant = `v9-retry-${randomUUID()}`
    const storage = await openBackendStorage('SQLite', tenant)
    const principal = makePrincipal(tenant, [NS])

    let transientAttempts = 0
    const { pipeline } = createTestPipeline({
      storage,
      config: {
        retain: {
          window_target_tokens: 256,
          window_max_tokens: 320,
          max_parallel_windows: 2,
        },
        runtime: {
          transient_retry_attempts: 2,
          transient_retry_base_ms: 50,
        },
      },
      now: () => new Date('2026-02-01T00:00:00.000Z'),
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type === 'extract_window') {
            const units = modelFixtureRows(input, 'units')
            const joined = units.map(u => (typeof u['text'] === 'string' ? u['text'] : '')).join(' ')
            if (joined.includes('PERMANENT_BAD_WINDOW')) {
              throw new Error('400 permanent_schema_rejection')
            }
            if (joined.includes('TRANSIENT_FLAKY_WINDOW') && transientAttempts < 1) {
              transientAttempts += 1
              throw new Error('HTTP 429 rate_limit_exceeded')
            }
            return {
              episodes: [],
              assertions: [{
                statement: joined.slice(0, 60),
                valid_from: '2026-02-01T00:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Pipeline', relation: 'recorded', target: 'Event' }],
                unit_indices: [0],
              }],
            }
          }
          return undefined
        },
      },
    })

    const filler = 'word '.repeat(260)
    const turns = [
      `PERMANENT_BAD_WINDOW ${filler}`,
      `TRANSIENT_FLAKY_WINDOW ${filler}`,
      `HEALTHY_FINAL_WINDOW ${filler}`,
    ]
    for (let i = 0; i < turns.length; i += 1) {
      await pipeline.ingest(principal, {
        idempotency_key: `retry-turn-${String(i)}`,
        namespace: NS,
        session_id: 'sess-retry',
        source_id: 'chat',
        source_event_id: `r${String(i)}`,
        event_time: `2026-02-0${String(i + 1)}T00:00:00.000Z`,
        speaker_id: 'User',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: turns[i] ?? '',
      })
    }

    const flushed = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-retry' })
    expect(transientAttempts).toBe(1)
    // Window 2 (recovered via retry) and Window 3 both committed assertions despite Window 1 failing persistently.
    expect(flushed.added_facts.length).toBeGreaterThanOrEqual(2)
    expect(flushed.source_receipts?.length).toBeGreaterThanOrEqual(3)
    expect(flushed.session_source_summary?.unknown_prefix).toBe(false)
    // Failed Window 1 raw L0 passage remains searchable directly.
    const failedRaw = await storage.searchUnifiedBm25({
      tenant_id: tenant,
      namespaces: [NS],
      query: 'PERMANENT_BAD_WINDOW',
      temporal_window: { start_utc: null, end_utc: null },
      recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
      granularities: ['source_unit'],
      limit: 5,
    })
    expect(failedRaw.some(h => h.text.includes('PERMANENT_BAD_WINDOW'))).toBe(true)
  })

  it('focuses probability mass on query-aligned multi-hop targets across a degree-300 hub via Softmax PPR (ungated)', async () => {
    const tenant = `v9-hub-${randomUUID()}`
    const storage = await openBackendStorage('SQLite', tenant)
    const principal = makePrincipal(tenant, [NS])

    const { pipeline } = createTestPipeline({
      storage,
      config: {
        recall: {
          ppr_query_temperature: 0.15,
          ppr_damping: 0.5,
          ppr_graph_max_facts: 400,
        },
      },
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    })

    const obs = await pipeline.ingest(principal, {
      idempotency_key: 'hub-obs',
      namespace: NS,
      session_id: 'sess-hub',
      source_id: 'kb',
      source_event_id: 'hub-1',
      event_time: '2026-03-01T00:00:00.000Z',
      speaker_id: 'System',
      speaker_role: 'system',
      source_kind: 'direct_statement',
      content: 'United Kingdom prime minister Keir Starmer resides at 10 Downing Street.',
    })
    const baseRef = {
      namespace: NS,
      observation_id: obs.observation_id,
      start: 0,
      end: 10,
      source_content_hash: sha256Hex('United Kingdom prime minister Keir Starmer resides at 10 Downing Street.'),
      source_coordinate_space: 'literal_v2' as const,
    }

    const actions: {
      readonly kind: 'ADD'
      readonly fact_id: string
      readonly statement: string
      readonly valid_from: string
      readonly valid_to: null
      readonly relations: readonly {
        readonly source: string
        readonly relation: string
        readonly target: string
      }[]
      readonly source_refs: readonly [typeof baseRef]
      readonly embedding_vector: readonly number[]
    }[] = []

    // 300 unrelated citizen distractor assertions attached to hub entity "united kingdom".
    for (let i = 0; i < 300; i += 1) {
      const factId = `fact_distractor_${String(i)}`
      const stmt = `Citizen_${String(i)} weaves linen at textile workshop_${String(i)}.`
      actions.push({
        kind: 'ADD',
        fact_id: factId,
        statement: stmt,
        valid_from: '2026-03-01T00:00:00.000Z',
        valid_to: null,
        relations: [
          { source: 'united kingdom', relation: 'citizen_of', target: `citizen_${String(i)}` },
        ],
        source_refs: [baseRef],
        embedding_vector: semanticTestVector(stmt),
      })
    }

    // Target 1-hop bridge & 2-hop destination.
    const bridgeId = 'fact_uk_pm'
    const hop2Id = 'fact_pm_residence'
    const bridgeStmt = 'United Kingdom prime minister is Keir Starmer.'
    const hop2Stmt = 'Keir Starmer official prime minister residence is 10 Downing Street.'
    for (const [id, pred, stmt, srcEnt, tgtEnt] of [
      [bridgeId, 'prime_minister', bridgeStmt, 'united kingdom', 'keir starmer'],
      [hop2Id, 'residence', hop2Stmt, 'keir starmer', '10 downing street'],
    ] as const) {
      actions.push({
        kind: 'ADD',
        fact_id: id,
        statement: stmt,
        valid_from: '2026-03-01T00:00:00.000Z',
        valid_to: null,
        relations: [
          { source: srcEnt, relation: pred, target: tgtEnt },
        ],
        source_refs: [baseRef],
        embedding_vector: semanticTestVector(stmt),
      })
    }

    const scopeState = await storage.getScopeState(tenant, NS)
    await storage.commitV9ExtractionAndReconciliation({
      tenant_id: tenant,
      namespace: NS,
      expected_scope_epoch: scopeState.deletion_epoch,
      expected_acl_version: scopeState.acl_version,
      source_observation_ids: [obs.observation_id],
      episodes: [],
      actions,
      embedding_space_id: SPACE_ID,
      model_fingerprint: 'test-fp',
      model_run_id: null,
      now_iso: '2026-03-01T00:00:00.000Z',
    })

    const query = 'Where is the United Kingdom prime minister official residence?'
    const queryVec = semanticTestVector(query)
    const emptySeeds: readonly V9UnifiedStorageHit[] = []
    const ppr = await runQueryAwareEntityPpr(
      { storage, math: pipeline.math, config: pipeline.config },
      {
        tenant_id: tenant,
        namespaces: [NS],
        query,
        query_vector: queryVec,
        explicit_entities: ['United Kingdom'],
        seed_hits: emptySeeds,
        temporal_window: { start_utc: null, end_utc: null },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        embedding_space_id: SPACE_ID,
        granularities: ['assertion'],
        limit: 10,
      },
    )

    const top3Ids = ppr.hits.slice(0, 3).map(h => h.node_id)
    expect(top3Ids).toContain(`F:${bridgeId}:v1`)
    expect(top3Ids).toContain(`F:${hop2Id}:v1`)
  })

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'resolves dynamic temporal modes (current vs historical point vs longitudinal) on A -> B (%s)',
    async (backend) => {
      const tenant = `v9-temporal-${randomUUID()}`
      const storage = await openBackendStorage(backend, tenant)
      const principal = makePrincipal(tenant, [NS])

      let temporalMode: 'current' | 'point' | 'longitudinal' = 'current'
      let currentTime = '2025-01-10T00:00:00.000Z'

      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date(currentTime),
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              const units = modelFixtureRows(input, 'units')
              const text = units.map(u => (typeof u['text'] === 'string' ? u['text'] : '')).join('')
              if (text.includes('Acme')) {
                return {
                  episodes: [],
                  assertions: [{
                    statement: 'Alice works at Acme Corp.',
                    valid_from: '2025-01-10T00:00:00.000Z',
                    valid_to: null,
                    relations: [
                      { source: 'Alice', relation: 'works_at', target: 'Acme Corp' },
                    ],
                    unit_indices: [0],
                  }],
                }
              }
              return {
                episodes: [],
                assertions: [{
                  statement: 'Alice works at Zenith Labs.',
                  valid_from: '2025-06-10T00:00:00.000Z',
                  valid_to: null,
                  relations: [
                    { source: 'Alice', relation: 'works_at', target: 'Zenith Labs' },
                  ],
                  unit_indices: [0],
                }],
              }
            }
            if (input.task_type === 'reconcile_state') {
              const candidates = modelFixtureRows(input, 'candidates')
              const existing = modelFixtureRows(input, 'existing_facts')
              return {
                decisions: candidates.map((cand) => {
                  const idx = typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0
                  const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                  if (stmt.includes('Zenith')) {
                    const acme = existing.find(
                      f => typeof f['statement'] === 'string' && f['statement'].includes('Acme'),
                    )
                    if (acme !== undefined && typeof acme['fact_id'] === 'string') {
                      return {
                        assertion_index: idx,
                        op: 'UPDATE',
                        target_fact_ids: [acme['fact_id']],
                        refined_statement: 'Alice works at Zenith Labs.',
                        effective_at: '2025-06-10T00:00:00.000Z',
                      }
                    }
                  }
                  return {
                    assertion_index: idx,
                    op: 'ADD',
                    target_fact_ids: [],
                    refined_statement: null,
                    effective_at: null,
                  }
                }),
              }
            }
            if (input.task_type === 'resolve_query_time') {
              if (temporalMode === 'current') {
                return { mode: 'current', start_utc: '2025-09-01T00:00:00.000Z', end_utc: null }
              }
              if (temporalMode === 'point') {
                return { mode: 'point', start_utc: '2025-03-01T00:00:00.000Z', end_utc: '2025-03-01T00:00:00.000Z' }
              }
              return { mode: 'longitudinal', start_utc: null, end_utc: null }
            }
            return undefined
          },
        },
      })

      await pipeline.ingest(principal, {
        idempotency_key: 'emp-1',
        namespace: NS,
        session_id: 'sess-emp',
        source_id: 'chat',
        source_event_id: 'emp1',
        event_time: '2025-01-10T00:00:00.000Z',
        speaker_id: 'Alice',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Alice works at Acme Corp.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-emp' })

      currentTime = '2025-06-10T00:00:00.000Z'
      await pipeline.ingest(principal, {
        idempotency_key: 'emp-2',
        namespace: NS,
        session_id: 'sess-emp',
        source_id: 'chat',
        source_event_id: 'emp2',
        event_time: '2025-06-10T00:00:00.000Z',
        speaker_id: 'Alice',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Alice joined Zenith Labs.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-emp' })
      expect(await keepSecondStatements(storage, pipeline, principal, tenant, NS)).toBe(1)

      currentTime = '2025-09-01T00:00:00.000Z'

      // 1. Current query -> sees Zenith Labs, excludes superseded Acme Corp.
      temporalMode = 'current'
      const curRes = await pipeline.search(principal, {
        namespace: NS,
        query: 'Where does Alice work right now?',
        recorded_time_cutoff: currentTime,
      })
      expect(curRes.query_temporal_mode).toBe('current')
      expect(curRes.candidates.some(c => c.text.includes('Zenith Labs'))).toBe(true)
      expect(curRes.candidates.some(c => c.text.includes('Acme Corp'))).toBe(false)

      // 2. Historical point query -> sees Acme Corp verbatim, excludes future Zenith Labs.
      temporalMode = 'point'
      const histRes = await pipeline.search(principal, {
        namespace: NS,
        query: 'Where did Alice work in March 2025?',
        recorded_time_cutoff: currentTime,
      })
      expect(histRes.query_temporal_mode).toBe('point')
      expect(histRes.candidates.some(c => c.text.includes('Acme Corp'))).toBe(true)
      expect(histRes.candidates.some(c => c.text.includes('Zenith Labs'))).toBe(false)

      // 3. Longitudinal query -> sees BOTH Acme Corp and Zenith Labs in chronological order.
      temporalMode = 'longitudinal'
      const longRes = await pipeline.search(principal, {
        namespace: NS,
        query: 'List every company Alice has worked for over time.',
        recorded_time_cutoff: currentTime,
      })
      expect(longRes.query_temporal_mode).toBe('longitudinal')
      const longPack = await pipeline.buildContext(principal, {
        namespace: NS,
        retrieval: longRes,
        budget: { memory_tokens: 4096 },
      })
      const acmeIdx = longPack.rendered_untrusted_section.indexOf('Acme Corp')
      const zenithIdx = longPack.rendered_untrusted_section.indexOf('Zenith Labs')
      expect(acmeIdx).toBeGreaterThan(-1)
      expect(zenithIdx).toBeGreaterThan(acmeIdx)
    },
  )

  it('optimizes multi-facet diversity under strict budget via CELF with lossless L0 interval union and exact offsets', () => {
    const obsContent = 'Alice booked flight LH402 to Berlin on May 5th and reserved Hotel Adlon.'
    const obsHash = sha256Hex(obsContent)
    const obsMap = new Map<string, string>([['obs_travel', obsContent]])

    const makeCand = (
      nodeId: string,
      granularity: UnifiedMemoryCandidate['granularity'],
      text: string,
      relevance: number,
      validFrom: string,
      exactSpan?: UnifiedMemoryCandidate['exact_span'],
    ): UnifiedMemoryCandidate => ({
      node_id: nodeId,
      tenant_id: 't1',
      namespace: NS,
      granularity,
      canonical_text: text,
      raw_text: text,
      valid_from: validFrom,
      valid_to: null,
      recorded_from: validFrom,
      recorded_to: null,
      session_id: 'sess-celf',
      sequence: 1,
      speaker_id: 'Alice',
      support_groups: exactSpan === undefined ? [] : [[exactSpan]],
      ...(exactSpan === undefined ? {} : { exact_span: exactSpan }),
      supersedes_ids: [],
      extends_ids: [],
      embedding: semanticTestVector(text),
      rrf_score: relevance,
      calibrated_relevance: relevance,
      channel_ranks: { dense: 1 },
    })

    // 5 redundant clones of Facet A (long boilerplate) + 3 compact distinct facets across L0, L1, L2, L3.
    const redundantText = 'Quantum photonics calibration log alpha beta gamma delta '.repeat(6)
    const candidates: UnifiedMemoryCandidate[] = [
      ...Array.from({ length: 5 }, (_, i) => makeCand(
        `L0:clone_${String(i)}:v1`,
        'source_unit',
        `${redundantText}variant_${String(i)}`,
        0.92 - i * 0.005,
        `2026-05-01T00:0${String(i)}:00.000Z`,
      )),
      // Two overlapping L0 spans on the same observation -> should merge losslessly to [0, 72) without duplication.
      makeCand('L0:travel_a:v1', 'source_unit', obsContent.slice(0, 46), 0.90, '2026-05-05T08:00:00.000Z', {
        observation_id: 'obs_travel',
        start: 0,
        end: 46,
        source_content_hash: obsHash,
        source_coordinate_space: 'literal_v2',
      }),
      makeCand('L0:travel_b:v1', 'source_unit', obsContent.slice(30, obsContent.length), 0.89, '2026-05-05T08:00:00.000Z', {
        observation_id: 'obs_travel',
        start: 30,
        end: Array.from(obsContent).length,
        source_content_hash: obsHash,
        source_coordinate_space: 'literal_v2',
      }),
      makeCand('L1:ep_concert:v1', 'episode', 'Alice attended a cello recital at Philharmonie.', 0.88, '2026-05-06T19:00:00.000Z'),
      makeCand('F:fact_diet:v1', 'assertion', 'Alice is allergic to peanuts.', 0.87, '2026-05-02T10:00:00.000Z'),
      makeCand('L3:syn_profile:v1', 'synthesis', 'Summary: Alice travels frequently for European music conferences.', 0.86, '2026-05-07T00:00:00.000Z'),
    ]

    const countTokens = (text: string): number => Math.max(1, Math.ceil(text.length / 4))
    // Budget fits 1 Facet A clone + ALL distinct facets (travel, concert, diet, synthesis) but NOT all 5 clones.
    const packed = packUnifiedCandidatesCelf({
      candidates,
      budget_tokens: 240,
      count_tokens: countTokens,
      observation_text_by_id: obsMap,
      include_source_speaker: true,
      facet_count: 40,
      cost_exponent: 0.5,
    })

    expect(packed.tokens).toBeLessThanOrEqual(240)
    expect(packed.body).toContain('allergic to peanuts')
    expect(packed.body).toContain('cello recital')
    expect(packed.body).toContain('LH402 to Berlin on May 5th and reserved Hotel Adlon.')
    // Overlapping L0 spans merged into 1 single literal span covering the full observation without duplicated substring.
    expect(packed.body.split('LH402').length - 1).toBe(1)
    expect(packed.selected_by_granularity.assertion).toBe(1)
    expect(packed.selected_by_granularity.episode).toBe(1)
    expect(packed.selected_by_granularity.source_unit).toBeGreaterThanOrEqual(1)

    // Verify exact Unicode code-point PresentedSourceSpan receipts match rendered body verbatim.
    const bodyPoints = Array.from(packed.body)
    expect(packed.presented_source_spans.length).toBeGreaterThanOrEqual(1)
    for (const span of packed.presented_source_spans) {
      expect(span.offset_unit).toBe('unicode_code_point')
      expect(span.source_coordinate_space).toBe('literal_v2')
      const renderedSlice = bodyPoints.slice(span.rendered_start, span.rendered_end).join('')
      const sourceSlice = Array.from(obsContent).slice(span.start, span.end).join('')
      expect(renderedSlice).toBe(sourceSlice)
      expect(sha256Hex(renderedSlice)).toBe(span.excerpt_sha256)
    }
  })

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'enforces D_closure deletion across L0-L3 and anti-resurrection on %s',
    async (backend) => {
      const tenant = `v9-dclosure-${randomUUID()}`
      const dir = backend === 'SQLite' ? mkdtempSync(join(tmpdir(), 'v9-dclosure-')) : undefined
      const dbPath = dir === undefined ? undefined : join(dir, 'live.sqlite')
      const backupPath = dir === undefined ? undefined : join(dir, 'backup.sqlite')
      const embedded = dbPath === undefined ? undefined : createEmbeddedMemoryStorage({ dbPath })
      const postgres = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
      const storage: CompleteMemoryStoragePort | undefined = embedded
        ?? (postgres === undefined ? undefined : new PgStorageAdapter(postgres))
      if (storage === undefined) throw new Error('Expected test storage backend')
      onTestFinished(async () => {
        embedded?.close()
        await postgres?.close()
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
      })

      const principal = makePrincipal(tenant, [NS])
      if (embedded !== undefined) {
        await embedded.registerEmbeddingSpace({
          tenant_id: tenant,
          embedding_space_id: SPACE_ID,
          model_id: 'Qwen/Qwen3-Embedding-0.6B',
          model_revision: 'pinned-test-rev-001',
          tokenizer_revision: 'pinned-test-rev-001',
          dimensions: 1024,
          pooling: 'last_valid_token',
          normalize: true,
          query_template_version: 'memory-query-v1',
          document_template_version: 'none',
          status: 'active',
          created_at: '2026-01-01T00:00:00.000Z',
        })
      } else if (postgres !== undefined) {
        await postgres.scopes.ensureScope({ tenantId: tenant, scopeSet: [NS] }, { scopeId: NS, namespaceKind: 'project' })
        await postgres.search.registerEmbeddingSpace(
          { tenantId: tenant, scopeSet: [NS] },
          {
            embeddingSpaceId: SPACE_ID,
            modelId: 'Qwen/Qwen3-Embedding-0.6B',
            modelRevision: 'pinned-test-rev-001',
            tokenizerRevision: 'pinned-test-rev-001',
            dimensions: 1024,
            storageType: 'vector_1024',
            pooling: 'last_valid_token',
            normalize: true,
            queryTemplateVersion: 'memory-query-v1',
            documentTemplateVersion: 'none',
            maxInputTokens: 8192,
            outputDtype: 'float16',
            distanceMetric: 'cosine',
            status: 'active',
          },
        )
      }

      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date('2026-04-01T00:00:00.000Z'),
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              return {
                episodes: [{
                  narrative_text: 'User recorded vault token ZETA_SECRET_7741.',
                  valid_from: '2026-04-01T00:00:00.000Z',
                  valid_to: null,
                  unit_indices: [0],
                }],
                assertions: [{
                  statement: 'The vault token is ZETA_SECRET_7741.',
                  valid_from: '2026-04-01T00:00:00.000Z',
                  valid_to: null,
                  relations: [
                    { source: 'Vault', relation: 'token', target: 'ZETA_SECRET_7741' },
                  ],
                  unit_indices: [0],
                }],
              }
            }
            if (input.task_type === 'synthesize_community') {
              return {
                summary_text: 'Vault credentials include ZETA_SECRET_7741.',
                valid_from: '2026-04-01T00:00:00.000Z',
                valid_to: null,
                cited_item_indices: [0],
              }
            }
            return undefined
          },
        },
      })

      const ing = await pipeline.ingest(principal, {
        idempotency_key: 'secret-1',
        namespace: NS,
        session_id: 'sess-sec',
        source_id: 'chat',
        source_event_id: 'sec1',
        event_time: '2026-04-01T00:00:00.000Z',
        speaker_id: 'User',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'My secret vault token is ZETA_SECRET_7741.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-sec' })
      await pipeline.reflect(principal, { namespace: NS, force: true })

      // Confirm L0, L1, L2, L3 are all live before forget.
      const beforeAll = await storage.searchUnifiedBm25({
        tenant_id: tenant,
        namespaces: [NS],
        query: 'ZETA_SECRET_7741',
        temporal_window: { start_utc: null, end_utc: null },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        granularities: ['source_unit', 'episode', 'assertion', 'synthesis'],
        limit: 20,
      })
      expect(new Set(beforeAll.map(h => h.granularity))).toEqual(
        new Set(['source_unit', 'episode', 'assertion', 'synthesis']),
      )

      // Snapshot backup before deletion (SQLite).
      if (embedded !== undefined && backupPath !== undefined) {
        await embedded.backupToFile(backupPath)
      }

      // Execute D_closure forget.
      await pipeline.forget(principal, {
        request_id: `del_${randomUUID()}`,
        idempotency_key: `del_key_${randomUUID()}`,
        namespace: NS,
        target_observation_ids: [ing.observation_id],
        reason: 'user_erasure',
      })

      // Assert zero leakage across L0, L1, L2, L3 and entity incidences.
      const afterAll = await storage.searchUnifiedBm25({
        tenant_id: tenant,
        namespaces: [NS],
        query: 'ZETA_SECRET_7741',
        temporal_window: { start_utc: null, end_utc: null },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        granularities: ['source_unit', 'episode', 'assertion', 'synthesis'],
        limit: 20,
      })
      expect(afterAll).toHaveLength(0)

      const afterIncidences = await storage.listEligibleIncidencesByEntities({
        tenant_id: tenant,
        namespaces: [NS],
        entity_norms: ['vault', 'zeta_secret_7741'],
        temporal_window: { start_utc: null, end_utc: null },
        recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
        limit: 20,
      })
      expect(afterIncidences).toHaveLength(0)

      const afterModels = await pipeline.listMentalModels(principal, { namespace: NS })
      expect(afterModels.some(m => m.content.includes('ZETA_SECRET_7741'))).toBe(false)

      // SQLite backup-restore anti-resurrection check.
      if (embedded !== undefined && backupPath !== undefined && dir !== undefined) {
        const exported = embedded.closeForRestore()
        const restoredPath = join(dir, 'restored.sqlite')
        await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
          backupPath,
          targetPath: restoredPath,
          tombstones: exported.tombstones,
          factControls: exported.factControls,
          nowIso: '2026-04-02T00:00:00.000Z',
        })
        const reopened = createEmbeddedMemoryStorage({ dbPath: restoredPath })
        onTestFinished(() => { reopened.close() })
        const afterRestore = await reopened.searchUnifiedBm25({
          tenant_id: tenant,
          namespaces: [NS],
          query: 'ZETA_SECRET_7741',
          temporal_window: { start_utc: null, end_utc: null },
          recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
          granularities: ['source_unit', 'episode', 'assertion', 'synthesis'],
          limit: 20,
        })
        expect(afterRestore).toHaveLength(0)
      }
    },
  )

  it('commits batch targets, empty-target UPDATE fallbacks, and self-ID stripping cleanly', async () => {
    const tenant = `v9-reconcile-fallback-${randomUUID()}`
    const principal = makePrincipal(tenant, [NS])
    let extractCalls = 0
    const { pipeline, storage } = createTestPipeline({
      now: () => new Date('2026-03-18T05:30:00.000Z'),
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type === 'extract_window') {
            extractCalls += 1
            if (extractCalls === 1) {
              return {
                episodes: [{
                  narrative_text: 'RevC ships with Hynix LPDDR4X and librknnrt 2.1.0.',
                  valid_from: '2026-02-10T02:00:00.000Z',
                  valid_to: null,
                  unit_indices: [0],
                }],
                assertions: [
                  {
                    statement: 'RevC uses Hynix LPDDR4X 8GB memory.',
                    valid_from: '2026-02-10T02:00:00.000Z',
                    valid_to: null,
                    relations: [{ source: 'RevC', relation: 'uses_memory', target: 'Hynix LPDDR4X 8GB' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'RevC uses librknnrt 2.1.0.',
                    valid_from: '2026-02-10T02:00:00.000Z',
                    valid_to: null,
                    relations: [{ source: 'RevC', relation: 'uses_driver', target: 'librknnrt 2.1.0' }],
                    unit_indices: [0],
                  },
                ],
              }
            }
            return {
              episodes: [{
                narrative_text: 'RevD upgrades memory to Samsung LPDDR5 and librknnrt 2.3.2.',
                valid_from: '2026-03-18T05:30:00.000Z',
                valid_to: null,
                unit_indices: [0],
              }],
              assertions: [
                {
                  statement: 'RevD uses Samsung LPDDR5 16GB memory.',
                  valid_from: '2026-03-18T05:30:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'RevD', relation: 'uses_memory', target: 'Samsung LPDDR5 16GB' }],
                  unit_indices: [0],
                },
                {
                  statement: 'BOM 2.0 upgrades librknnrt to 2.3.2.',
                  valid_from: '2026-03-18T05:30:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'BOM 2.0', relation: 'uses_driver', target: 'librknnrt 2.3.2' }],
                  unit_indices: [0],
                },
              ],
            }
          }
          if (input.task_type === 'reconcile_state') {
            const candidates = modelFixtureRows(input, 'candidates')
            const existing = modelFixtureRows(input, 'existing_facts')
            const driverFact = existing.find(
              f => typeof f['statement'] === 'string' && f['statement'].includes('2.1.0'),
            )
            return {
              decisions: candidates.map((cand) => {
                const idx = typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0
                const selfId = typeof cand['staged_fact_id'] === 'string' ? cand['staged_fact_id'] : ''
                const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                if (stmt.includes('2.3.2') && driverFact !== undefined && typeof driverFact['fact_id'] === 'string') {
                  return {
                    assertion_index: idx,
                    op: 'UPDATE',
                    target_fact_ids: [driverFact['fact_id']],
                    refined_statement: null,
                    effective_at: '2026-03-18T05:30:00.000Z',
                  }
                }
                // Model emits UPDATE with own staged_fact_id (no valid prior target) -> must fall back to ADD cleanly.
                return {
                  assertion_index: idx,
                  op: 'UPDATE',
                  target_fact_ids: selfId.length > 0 ? [selfId] : [],
                  refined_statement: null,
                  effective_at: null,
                }
              }),
            }
          }
          return {}
        },
      },
    })

    await pipeline.ingest(principal, {
      idempotency_key: `rec-1-${tenant}`,
      namespace: NS,
      session_id: 'sess-rec-1',
      source_id: 'src',
      source_event_id: 'evt-1',
      event_time: '2026-02-10T02:00:00.000Z',
      speaker_id: 'engineer',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'RevC uses Hynix LPDDR4X 8GB and librknnrt 2.1.0.',
    })
    const firstFlush = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-rec-1' })
    expect(firstFlush.session_unresolved_transition_count).toBe(0)

    await pipeline.ingest(principal, {
      idempotency_key: `rec-2-${tenant}`,
      namespace: NS,
      session_id: 'sess-rec-2',
      source_id: 'src',
      source_event_id: 'evt-2',
      event_time: '2026-03-18T05:30:00.000Z',
      speaker_id: 'engineer',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'RevD upgrades memory to Samsung LPDDR5 16GB and librknnrt 2.3.2.',
    })
    const secondFlush = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-rec-2' })
    expect(secondFlush.session_unresolved_transition_count).toBe(0)
    expect(secondFlush.session_source_summary?.unresolved_source_count).toBe(0)
    expect(secondFlush.session_source_summary?.grounded_source_count).toBe(1)

    const liveFacts = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: true })
    expect(liveFacts.some(f => f.statement.includes('Samsung LPDDR5 16GB'))).toBe(true)
    expect(liveFacts.some(f => f.statement.includes('2.3.2'))).toBe(true)
  })

  it('enforces window_max_spans and pre-chunks oversized single observations with deduplicated sources', async () => {
    const tenant = `v9-span-cap-${randomUUID()}`
    const principal = makePrincipal(tenant, [NS])
    const observedUnitCounts: number[] = []
    const observedSourceCounts: number[] = []
    const { pipeline } = createTestPipeline({
      config: {
        retain: {
          window_target_tokens: 6000,
          window_max_tokens: 12000,
          window_max_spans: 4,
          max_parallel_windows: 4,
        },
      },
      now: () => new Date('2026-03-18T00:00:00.000Z'),
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type === 'extract_window') {
            const units = modelFixtureRows(input, 'units')
            const sources = modelFixtureRows(input, 'sources')
            observedUnitCounts.push(units.length)
            observedSourceCounts.push(sources.length)
            return {
              episodes: [],
              assertions: [{
                statement: typeof units[0]?.['text'] === 'string' ? units[0]['text'] : 'Fact.',
                valid_from: '2026-03-18T00:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Doc', relation: 'mentions', target: 'Item' }],
                unit_indices: [0],
              }],
            }
          }
          if (input.task_type === 'reconcile_state') {
            const candidates = modelFixtureRows(input, 'candidates')
            return {
              decisions: candidates.map(c => ({
                assertion_index: typeof c['assertion_index'] === 'number' ? c['assertion_index'] : 0,
                op: 'ADD',
                target_fact_ids: [],
                refined_statement: null,
                effective_at: null,
              })),
            }
          }
          return {}
        },
      },
    })

    const nineSentences = Array.from({ length: 9 }, (_, i) => `Sentence number ${String(i + 1)} is recorded.`).join(' ')
    await pipeline.ingest(principal, {
      idempotency_key: `span-cap-${tenant}`,
      namespace: NS,
      session_id: 'sess-span-cap',
      source_id: 'src',
      source_event_id: 'evt-big',
      event_time: '2026-03-18T00:00:00.000Z',
      speaker_id: 'Unattributed source 0123456789abcdef',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: nineSentences,
    })
    const flushed = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-span-cap' })
    expect(flushed.session_unresolved_transition_count).toBe(0)
    expect(observedUnitCounts).toEqual([4, 4, 1])
    expect(observedSourceCounts).toEqual([1, 1, 1])
  })

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'maintains strict valid_to > valid_from on same- and earlier-timestamp UPDATE/INVALIDATE on %s',
    async (backend) => {
      const tenant = `v9-bitemp-strict-${randomUUID()}`
      const dir = backend === 'SQLite' ? mkdtempSync(join(tmpdir(), 'v9-bitemp-strict-')) : undefined
      const dbPath = dir === undefined ? undefined : join(dir, 'live.sqlite')
      const embedded = dbPath === undefined ? undefined : createEmbeddedMemoryStorage({ dbPath })
      const postgres = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
      const storage: CompleteMemoryStoragePort | undefined = embedded
        ?? (postgres === undefined ? undefined : new PgStorageAdapter(postgres))
      if (storage === undefined) throw new Error('Expected test storage backend')
      onTestFinished(async () => {
        embedded?.close()
        await postgres?.close()
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
      })

      const principal = makePrincipal(tenant, [NS])
      if (embedded !== undefined) {
        await embedded.registerEmbeddingSpace({
          tenant_id: tenant,
          embedding_space_id: SPACE_ID,
          model_id: 'Qwen/Qwen3-Embedding-0.6B',
          model_revision: 'pinned-test-rev-001',
          tokenizer_revision: 'pinned-test-rev-001',
          dimensions: 1024,
          pooling: 'last_valid_token',
          normalize: true,
          query_template_version: 'memory-query-v1',
          document_template_version: 'none',
          status: 'active',
          created_at: '2026-01-01T00:00:00.000Z',
        })
      } else if (postgres !== undefined) {
        await postgres.scopes.ensureScope({ tenantId: tenant, scopeSet: [NS] }, { scopeId: NS, namespaceKind: 'project' })
        await postgres.search.registerEmbeddingSpace(
          { tenantId: tenant, scopeSet: [NS] },
          {
            embeddingSpaceId: SPACE_ID,
            modelId: 'Qwen/Qwen3-Embedding-0.6B',
            modelRevision: 'pinned-test-rev-001',
            tokenizerRevision: 'pinned-test-rev-001',
            dimensions: 1024,
            storageType: 'vector_1024',
            pooling: 'last_valid_token',
            normalize: true,
            queryTemplateVersion: 'memory-query-v1',
            documentTemplateVersion: 'none',
            maxInputTokens: 8192,
            outputDtype: 'float16',
            distanceMetric: 'cosine',
            status: 'active',
          },
        )
      }

      let extractCount = 0
      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date('2026-06-01T00:10:00.000Z'),
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              extractCount += 1
              if (extractCount === 1) {
                return {
                  episodes: [],
                  assertions: [
                    {
                      statement: 'Project Alpha runs on Node 20.',
                      valid_from: '2026-06-01T00:10:00.000Z',
                      valid_to: null,
                      relations: [{ source: 'Project Alpha', relation: 'runtime', target: 'Node 20' }],
                      unit_indices: [0],
                    },
                    {
                      statement: 'Project Alpha uses legacy cache.',
                      valid_from: '2026-06-01T00:10:00.000Z',
                      valid_to: null,
                      relations: [{ source: 'Project Alpha', relation: 'cache', target: 'legacy cache' }],
                      unit_indices: [0],
                    },
                  ],
                }
              }
              return {
                episodes: [],
                assertions: [
                  {
                    statement: 'Project Alpha runs on Node 24.',
                    valid_from: '2026-06-01T00:10:00.000Z',
                    valid_to: '2026-06-01T00:10:00.001Z',
                    relations: [{ source: 'Project Alpha', relation: 'runtime', target: 'Node 24' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Project Alpha removed legacy cache.',
                    valid_from: '2026-05-01T00:00:00.000Z',
                    valid_to: null,
                    relations: [{ source: 'Project Alpha', relation: 'cache', target: 'none' }],
                    unit_indices: [0],
                  },
                ],
              }
            }
            if (input.task_type === 'reconcile_state') {
              const candidates = modelFixtureRows(input, 'candidates')
              const existing = modelFixtureRows(input, 'existing_facts')
              const node20 = existing.find(f => typeof f['statement'] === 'string' && f['statement'].includes('Node 20'))
              const legacy = existing.find(f => typeof f['statement'] === 'string' && f['statement'].includes('legacy cache'))
              return {
                decisions: candidates.map((cand) => {
                  const idx = typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0
                  const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                  if (stmt.includes('Node 24') && node20 !== undefined && typeof node20['fact_id'] === 'string') {
                    return {
                      assertion_index: idx,
                      op: 'UPDATE',
                      target_fact_ids: [node20['fact_id']],
                      refined_statement: null,
                      effective_at: '2026-06-01T00:10:00.000Z',
                    }
                  }
                  if (stmt.includes('removed legacy cache') && legacy !== undefined && typeof legacy['fact_id'] === 'string') {
                    return {
                      assertion_index: idx,
                      op: 'INVALIDATE',
                      target_fact_ids: [legacy['fact_id']],
                      refined_statement: null,
                      effective_at: '2026-05-01T00:00:00.000Z',
                    }
                  }
                  return {
                    assertion_index: idx,
                    op: 'ADD',
                    target_fact_ids: [],
                    refined_statement: null,
                    effective_at: null,
                  }
                }),
              }
            }
            return {}
          },
        },
      })

      await pipeline.ingest(principal, {
        idempotency_key: `bitemp-1-${tenant}`,
        namespace: NS,
        session_id: 'sess-bt-1',
        source_id: 'src',
        source_event_id: 'bt-1',
        event_time: '2026-06-01T00:10:00.000Z',
        speaker_id: 'eng',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Project Alpha runs on Node 20 with legacy cache.',
      })
      const f1 = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-bt-1' })
      expect(f1.session_unresolved_transition_count).toBe(0)

      await pipeline.ingest(principal, {
        idempotency_key: `bitemp-2-${tenant}`,
        namespace: NS,
        session_id: 'sess-bt-2',
        source_id: 'src',
        source_event_id: 'bt-2',
        event_time: '2026-06-01T00:10:00.000Z',
        speaker_id: 'eng',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Project Alpha upgraded to Node 24 and removed legacy cache.',
      })
      const f2 = await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-bt-2' })
      expect(f2.session_unresolved_transition_count).toBe(0)
      expect(f2.updated_facts.length).toBe(1)
      expect(f2.invalidated_fact_ids.length).toBe(1)

      const allFacts = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: false })
      expect(allFacts.length).toBeGreaterThanOrEqual(3)
      for (const fact of allFacts) {
        if (fact.valid_to !== null) {
          expect(Date.parse(fact.valid_to)).toBeGreaterThan(Date.parse(fact.valid_from))
        }
      }
    },
  )

  it('folds tail disconnected entity components into community:chronological within max_topic_models_per_run and enforces D_closure', async () => {
    const tenant = `v9-comm-fold-${randomUUID()}`
    const principal = makePrincipal(tenant, [NS])
    let synthCalls = 0
    const seenCommunityKeys: string[] = []
    const { pipeline, storage } = createTestPipeline({
      config: {
        reflect: {
          max_topic_models_per_run: 6,
          consolidation_trigger_tokens: 24000,
          community_max_input_tokens: 16000,
        },
      },
      now: () => new Date('2026-06-01T00:00:00.000Z'),
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type === 'extract_window') {
            return {
              episodes: [],
              assertions: Array.from({ length: 10 }, (_, idx) => ({
                statement: `Pair ${String(idx + 1)} binds TokenAlpha${String(idx + 1)} to TokenBeta${String(idx + 1)}.`,
                valid_from: `2026-06-01T00:${String(idx).padStart(2, '0')}:00.000Z`,
                valid_to: null,
                relations: [{
                  source: `TokenAlpha${String(idx + 1)}`,
                  relation: 'binds',
                  target: `TokenBeta${String(idx + 1)}`,
                }],
                unit_indices: [0],
              })),
            }
          }
          if (input.task_type === 'reconcile_state') {
            const candidates = modelFixtureRows(input, 'candidates')
            return {
              decisions: candidates.map(c => ({
                assertion_index: typeof c['assertion_index'] === 'number' ? c['assertion_index'] : 0,
                op: 'ADD',
                target_fact_ids: [],
                refined_statement: null,
                effective_at: null,
              })),
            }
          }
          if (input.task_type === 'synthesize_community') {
            synthCalls += 1
            const jsonStart = input.user.indexOf('{')
            const jsonEnd = input.user.lastIndexOf('}')
            const raw: unknown = jsonStart >= 0 && jsonEnd > jsonStart
              ? JSON.parse(input.user.slice(jsonStart, jsonEnd + 1))
              : null
            const key = typeof raw === 'object' && raw !== null && 'community_key' in raw && typeof raw.community_key === 'string'
              ? raw.community_key
              : ''
            seenCommunityKeys.push(key)
            return {
              summary_text: `Consolidated ${key} including ZETA_FOLD_SECRET_99.`,
              valid_from: '2026-06-01T00:00:00.000Z',
              valid_to: null,
              cited_item_indices: [0],
            }
          }
          return {}
        },
      },
    })

    const ing = await pipeline.ingest(principal, {
      idempotency_key: `fold-1-${tenant}`,
      namespace: NS,
      session_id: 'sess-fold',
      source_id: 'src',
      source_event_id: 'fold-1',
      event_time: '2026-06-01T00:00:00.000Z',
      speaker_id: 'eng',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Ten independent pairs recorded with ZETA_FOLD_SECRET_99.',
    })
    await pipeline.flushSession(principal, { namespace: NS, session_id: 'sess-fold' })
    await pipeline.waitForConsolidation()
    const reflected = await pipeline.reflect(principal, { namespace: NS, force: false })

    // At most 6 dedicated entity communities + 1 chronological fold + 1 scope_rolling_summary.
    expect(synthCalls).toBeLessThanOrEqual(8)
    expect(seenCommunityKeys).toContain('community:chronological')
    expect(seenCommunityKeys).toContain('scope_rolling_summary')
    expect(reflected.updated_models.length).toBe(synthCalls)

    await pipeline.forget(principal, {
      request_id: `del_${randomUUID()}`,
      idempotency_key: `del_key_${randomUUID()}`,
      namespace: NS,
      target_observation_ids: [ing.observation_id],
      reason: 'erasure_test',
    })
    const leaked = await storage.searchUnifiedBm25({
      tenant_id: tenant,
      namespaces: [NS],
      query: 'ZETA_FOLD_SECRET_99',
      temporal_window: { start_utc: null, end_utc: null },
      recorded_time_cutoff: '2026-12-01T00:00:00.000Z',
      granularities: ['source_unit', 'episode', 'assertion', 'synthesis'],
      limit: 20,
    })
    expect(leaked).toEqual([])
  })

  it('executes cross-session parallel flushSessions with compact reconcile aliases and nonassertion greeting turns', async () => {
    const tenant = `v9-multi-sess-${randomUUID()}`
    const principal = makePrincipal(tenant, [NS])
    const seenAliases: string[] = []
    const { pipeline, storage } = createTestPipeline({
      now: () => new Date('2026-07-01T00:00:00.000Z'),
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type === 'extract_window') {
            const units = modelFixtureRows(input, 'units')
            const combined = units.map(u => typeof u['text'] === 'string' ? u['text'] : '').join(' ')
            if (combined.includes('Lead is Alice')) {
              return {
                episodes: [{
                  narrative_text: 'Session 1 established Alice as team lead.',
                  valid_from: '2026-07-01T00:00:00.000Z',
                  valid_to: null,
                  unit_indices: [1],
                }],
                assertions: [{
                  statement: 'Alice is the team lead of Project Orion.',
                  valid_from: '2026-07-01T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Alice', relation: 'team_lead_of', target: 'Project Orion' }],
                  unit_indices: [1],
                }],
              }
            }
            if (combined.includes('Lead is Bob')) {
              return {
                episodes: [{
                  narrative_text: 'Session 2 changed Project Orion lead to Bob.',
                  valid_from: '2026-07-02T00:00:00.000Z',
                  valid_to: null,
                  unit_indices: [0],
                }],
                assertions: [{
                  statement: 'The team lead of Project Orion is Bob.',
                  valid_from: '2026-07-02T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Project Orion', relation: 'team_lead', target: 'Bob' }],
                  unit_indices: [0],
                }],
              }
            }
            return {
              episodes: [{
                narrative_text: 'Session 3 confirmed Bob is based in Zurich.',
                valid_from: '2026-07-03T00:00:00.000Z',
                valid_to: null,
                unit_indices: [0],
              }],
              assertions: [{
                statement: 'Bob is based in Zurich.',
                valid_from: '2026-07-03T00:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Bob', relation: 'based_in', target: 'Zurich' }],
                unit_indices: [0],
              }],
            }
          }
          if (input.task_type === 'reconcile_state') {
            const candidates = modelFixtureRows(input, 'candidates')
            const existing = modelFixtureRows(input, 'existing_facts')
            for (const row of existing) {
              if (typeof row['fact_id'] === 'string') seenAliases.push(row['fact_id'])
            }
            const aliceFact = existing.find(
              f => typeof f['statement'] === 'string' && f['statement'].includes('Alice is the team lead'),
            )
            return {
              decisions: candidates.map((cand) => {
                const idx = typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0
                const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                if (stmt.includes('Bob') && stmt.includes('team lead') && aliceFact !== undefined && typeof aliceFact['fact_id'] === 'string') {
                  return {
                    assertion_index: idx,
                    op: 'UPDATE',
                    target_fact_ids: [aliceFact['fact_id']],
                    refined_statement: null,
                    effective_at: '2026-07-02T00:00:00.000Z',
                  }
                }
                return {
                  assertion_index: idx,
                  op: 'ADD',
                  target_fact_ids: [],
                  refined_statement: null,
                  effective_at: null,
                }
              }),
            }
          }
          return {}
        },
      },
    })

    // Session 1 has an uncited greeting turn (seq 1) + grounded factual turn (seq 2).
    await pipeline.ingest(principal, {
      idempotency_key: `ms-1a-${tenant}`,
      namespace: NS,
      session_id: 's1',
      source_id: 'src',
      source_event_id: 'ms-1a',
      event_time: '2026-07-01T00:00:00.000Z',
      speaker_id: 'u',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Hey there!',
    })
    await pipeline.ingest(principal, {
      idempotency_key: `ms-1b-${tenant}`,
      namespace: NS,
      session_id: 's1',
      source_id: 'src',
      source_event_id: 'ms-1b',
      event_time: '2026-07-01T00:00:01.000Z',
      speaker_id: 'u',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Lead is Alice for Project Orion.',
    })
    await pipeline.ingest(principal, {
      idempotency_key: `ms-2-${tenant}`,
      namespace: NS,
      session_id: 's2',
      source_id: 'src',
      source_event_id: 'ms-2',
      event_time: '2026-07-02T00:00:00.000Z',
      speaker_id: 'u',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Lead is Bob for Project Orion now.',
    })
    await pipeline.ingest(principal, {
      idempotency_key: `ms-3-${tenant}`,
      namespace: NS,
      session_id: 's3',
      source_id: 'src',
      source_event_id: 'ms-3',
      event_time: '2026-07-03T00:00:00.000Z',
      speaker_id: 'u',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Bob is based in Zurich.',
    })

    const results = await pipeline.flushSessions(principal, {
      namespace: NS,
      session_ids: ['s1', 's2', 's3'],
    })
    expect(results).toHaveLength(3)
    const r1 = results[0]
    const r2 = results[1]
    if (r1 === undefined || r2 === undefined) throw new Error('Expected session results')
    expect(r1.write_parallel_windows).toBe(3)
    expect(describeRetainProjection(r1)).toEqual({ status: 'complete' })
    expect(r1.session_source_summary?.nonassertion_source_count).toBe(1)
    expect(r1.session_source_summary?.grounded_source_count).toBe(1)
    expect(r2.updated_facts).toHaveLength(1)
    expect(await keepSecondStatements(storage, pipeline, principal, tenant, NS)).toBe(1)
    expect(seenAliases.some(id => /^E\d+$/u.test(id))).toBe(true)

    const live = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: true })
    expect(live.some(f => f.statement.includes('Alice'))).toBe(false)
    expect(live.some(f => f.statement.includes('Bob') && f.statement.includes('team lead'))).toBe(true)
    expect(live.some(f => f.statement.includes('Zurich'))).toBe(true)
  })

  it('settles source_only checkpoints with zero LLM calls and drains pending derivation jobs when synthesis_enabled is false', async () => {
    const tenant = `v9-src-only-${randomUUID()}`
    const principal = makePrincipal(tenant, [NS])
    const service = makePrincipal(tenant, [NS], { actorType: 'service', principalId: 'svc-src-only' })
    let llmCalls = 0
    const { pipeline } = createTestPipeline({
      config: { retain: { synthesis_enabled: false } },
      modelOptions: {
        customJsonHandler() {
          llmCalls += 1
          return {}
        },
      },
    })

    const ing = await pipeline.ingest(principal, {
      idempotency_key: `so-1-${tenant}`,
      namespace: NS,
      session_id: 'so-sess',
      source_id: 'src',
      source_event_id: 'so-1',
      event_time: '2026-07-01T00:00:00.000Z',
      speaker_id: 'u',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Raw source only observation.',
    })
    const results = await pipeline.flushSessions(principal, { namespace: NS, session_ids: ['so-sess'] })
    expect(llmCalls).toBe(0)
    expect(results).toHaveLength(1)
    const first = results[0]
    if (first === undefined) throw new Error('Expected source_only result')
    expect(describeRetainProjection(first)).toEqual({ status: 'partial', reason: 'source_only' })
    expect(first.session_source_summary?.schema_version).toBe('retain-session-sources.v2')
    if (first.session_source_summary?.schema_version === 'retain-session-sources.v2') {
      expect(first.session_source_summary.source_only_source_count).toBe(1)
    }

    const drained = await pipeline.drainSessionDerivations(service, { namespace: NS, session_id: 'so-sess' })
    expect(drained.ready_queue_empty).toBe(true)
    if (ing.segmentation_job_id !== null) {
      const job = await pipeline.getJob(service, ing.segmentation_job_id)
      expect(job.status).toBe('succeeded')
    }
    expect(llmCalls).toBe(0)
  })

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'preserves leftEntries decisions under recursive bisection and rejects counterfactual refined_statement overwrites on %s',
    async (backend) => {
      const tenant = `v9-bisect-${randomUUID()}`
      const storage = await openBackendStorage(backend, tenant)
      const principal = makePrincipal(tenant, [NS])
      let currentTime = '2026-08-01T00:00:00.000Z'
      let reconcileCalls = 0
      const observedLocalIndices: number[][] = []

      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date(currentTime),
        config: {
          retain: { reconcile_batch_max_input_tokens: 512, window_max_spans: 48 },
        },
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              const units = modelFixtureRows(input, 'units')
              const joined = units.map(u => typeof u['text'] === 'string' ? u['text'] : '').join(' ')
              if (joined.includes('Initial baseline')) {
                return {
                  episodes: [{
                    narrative_text: 'Initial baseline established France and Europe.',
                    valid_from: '2026-08-01T00:00:00.000Z',
                    valid_to: null,
                    unit_indices: [0],
                  }],
                  assertions: [
                    {
                      statement: 'Le Petit Parisien was created in the country of France.',
                      valid_from: '2026-08-01T00:00:00.000Z',
                      valid_to: null,
                      relations: [{ source: 'Le Petit Parisien', relation: 'created_in', target: 'France' }],
                      unit_indices: [0],
                    },
                    {
                      statement: 'Germany is located in the continent of Europe.',
                      valid_from: '2026-08-01T00:00:00.000Z',
                      valid_to: null,
                      relations: [{ source: 'Germany', relation: 'located_in', target: 'Europe' }],
                      unit_indices: [0],
                    },
                  ],
                }
              }
              return {
                episodes: [{
                  narrative_text: 'Counterfactual batch updated origin and continent alongside four topics.',
                  valid_from: '2026-08-02T00:00:00.000Z',
                  valid_to: null,
                  unit_indices: [0],
                }],
                assertions: [
                  {
                    statement: 'Le Petit Parisien was created in the country of Germany.',
                    valid_from: '2026-08-02T00:00:00.000Z',
                    valid_to: null,
                    relations: [{ source: 'Le Petit Parisien', relation: 'created_in', target: 'Germany' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Topic alpha uses protocol P1.',
                    valid_from: '2026-08-02T00:00:01.000Z',
                    valid_to: null,
                    relations: [{ source: 'Topic alpha', relation: 'uses', target: 'P1' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Topic beta uses protocol P2.',
                    valid_from: '2026-08-02T00:00:02.000Z',
                    valid_to: null,
                    relations: [{ source: 'Topic beta', relation: 'uses', target: 'P2' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Topic gamma uses protocol P3.',
                    valid_from: '2026-08-02T00:00:03.000Z',
                    valid_to: null,
                    relations: [{ source: 'Topic gamma', relation: 'uses', target: 'P3' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Topic delta uses protocol P4.',
                    valid_from: '2026-08-02T00:00:04.000Z',
                    valid_to: null,
                    relations: [{ source: 'Topic delta', relation: 'uses', target: 'P4' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Germany is located in the continent of Africa.',
                    valid_from: '2026-08-02T00:00:05.000Z',
                    valid_to: null,
                    relations: [{ source: 'Germany', relation: 'located_in', target: 'Africa' }],
                    unit_indices: [0],
                  },
                ],
              }
            }
            if (input.task_type === 'reconcile_state') {
              reconcileCalls += 1
              const candidates = modelFixtureRows(input, 'candidates')
              const existing = modelFixtureRows(input, 'existing_facts')
              observedLocalIndices.push(
                candidates.map(c => typeof c['assertion_index'] === 'number' ? c['assertion_index'] : -1),
              )
              const franceFact = existing.find(
                f => typeof f['statement'] === 'string' && f['statement'].includes('country of France'),
              )
              const europeFact = existing.find(
                f => typeof f['statement'] === 'string' && f['statement'].includes('continent of Europe'),
              )
              return {
                decisions: candidates.map((cand, localPos) => {
                  const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                  if (stmt.includes('country of Germany') && franceFact !== undefined && typeof franceFact['fact_id'] === 'string') {
                    return {
                      assertion_index: localPos,
                      op: 'UPDATE',
                      target_fact_ids: [franceFact['fact_id']],
                      refined_statement: 'HALLUCINATED_WORLD_KNOWLEDGE_FRANCE',
                      effective_at: '2026-08-02T00:00:00.000Z',
                    }
                  }
                  if (stmt.includes('continent of Africa') && europeFact !== undefined && typeof europeFact['fact_id'] === 'string') {
                    return {
                      assertion_index: localPos,
                      op: 'UPDATE',
                      target_fact_ids: [europeFact['fact_id']],
                      refined_statement: 'HALLUCINATED_WORLD_KNOWLEDGE_EUROPE',
                      effective_at: '2026-08-02T00:00:05.000Z',
                    }
                  }
                  return {
                    assertion_index: localPos,
                    op: 'ADD',
                    target_fact_ids: [],
                    refined_statement: 'HALLUCINATED_WORLD_KNOWLEDGE_FILLER',
                    effective_at: null,
                  }
                }),
              }
            }
            if (input.task_type === 'resolve_query_time') {
              return { mode: 'current', start_utc: currentTime, end_utc: null }
            }
            if (input.task_type === 'assess_evidence_gap') {
              return { sufficient: true, gap_queries: [] }
            }
            return {}
          },
        },
      })

      await pipeline.ingest(principal, {
        idempotency_key: `bisect-1-${tenant}`,
        namespace: NS,
        session_id: 's-bisect-1',
        source_id: 'src',
        source_event_id: 'b1',
        event_time: '2026-08-01T00:00:00.000Z',
        speaker_id: 'u',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Initial baseline: Le Petit Parisien was created in France and Germany is in Europe.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 's-bisect-1' })

      currentTime = '2026-08-02T00:00:00.000Z'
      await pipeline.ingest(principal, {
        idempotency_key: `bisect-2-${tenant}`,
        namespace: NS,
        session_id: 's-bisect-2',
        source_id: 'src',
        source_event_id: 'b2',
        event_time: '2026-08-02T00:00:00.000Z',
        speaker_id: 'u',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Counterfactual update: Le Petit Parisien was created in Germany and Germany is in Africa.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 's-bisect-2' })

      expect(reconcileCalls).toBeGreaterThanOrEqual(2)
      for (const batchIndices of observedLocalIndices) {
        expect(batchIndices).toEqual(batchIndices.map((_, i) => i))
      }

      // Both replacements wait for a person; the earlier statements stay until then.
      expect(await keepSecondStatements(storage, pipeline, principal, tenant, NS)).toBe(2)
      const active = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: true })
      const statements = active.map(f => f.statement)
      expect(statements).toContain('Le Petit Parisien was created in the country of Germany.')
      expect(statements).toContain('Germany is located in the continent of Africa.')
      expect(statements).toContain('Topic alpha uses protocol P1.')
      expect(statements).toContain('Topic beta uses protocol P2.')
      expect(statements).toContain('Topic gamma uses protocol P3.')
      expect(statements).toContain('Topic delta uses protocol P4.')
      expect(statements.some(s => s.includes('HALLUCINATED_WORLD_KNOWLEDGE'))).toBe(false)
      expect(statements.some(s => s.includes('country of France'))).toBe(false)
      expect(statements.some(s => s.includes('continent of Europe'))).toBe(false)

      const retrieval = await pipeline.search(principal, {
        namespace: NS,
        query: 'Which continent is Germany located in?',
      })
      const pack = await pipeline.buildContext(principal, {
        namespace: NS,
        retrieval,
        budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
      })
      expect(pack.rendered_untrusted_section).toContain('Germany is located in the continent of Africa.')
    },
  )

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'retains passage_id and propagates superseded_at past 256 stored L0 passages on %s',
    async (backend) => {
      const tenant = `v9-dense256-${randomUUID()}`
      const storage = await openBackendStorage(backend, tenant)
      const principal = makePrincipal(tenant, [NS])
      let currentTime = '2026-08-01T00:00:00.000Z'

      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date(currentTime),
        config: {
          retain: { window_max_spans: 64 },
        },
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              const units = modelFixtureRows(input, 'units')
              const marsIdx = units.findIndex(
                u => typeof u['text'] === 'string' && u['text'].includes('Orbit station Zephyr orbits Mars.'),
              )
              const jupiterIdx = units.findIndex(
                u => typeof u['text'] === 'string' && u['text'].includes('Orbit station Zephyr now orbits Jupiter.'),
              )
              const assertions = []
              if (marsIdx >= 0) {
                assertions.push({
                  statement: 'Orbit station Zephyr orbits Mars.',
                  valid_from: '2026-08-01T00:10:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Orbit station Zephyr', relation: 'orbits', target: 'Mars' }],
                  unit_indices: [marsIdx],
                })
              }
              if (jupiterIdx >= 0) {
                assertions.push({
                  statement: 'Orbit station Zephyr orbits Jupiter.',
                  valid_from: '2026-08-05T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Orbit station Zephyr', relation: 'orbits', target: 'Jupiter' }],
                  unit_indices: [jupiterIdx],
                })
              }
              return {
                episodes: units.length === 0 ? [] : [{
                  narrative_text: 'Telemetry batch recorded station positions.',
                  valid_from: currentTime,
                  valid_to: null,
                  unit_indices: [0],
                }],
                assertions,
              }
            }
            if (input.task_type === 'reconcile_state') {
              const candidates = modelFixtureRows(input, 'candidates')
              const existing = modelFixtureRows(input, 'existing_facts')
              const marsFact = existing.find(
                f => typeof f['statement'] === 'string' && f['statement'].includes('orbits Mars'),
              )
              return {
                decisions: candidates.map((cand, localPos) => {
                  const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                  if (stmt.includes('orbits Jupiter') && marsFact !== undefined && typeof marsFact['fact_id'] === 'string') {
                    return {
                      assertion_index: localPos,
                      op: 'UPDATE',
                      target_fact_ids: [marsFact['fact_id']],
                      refined_statement: null,
                      effective_at: '2026-08-05T00:00:00.000Z',
                    }
                  }
                  return {
                    assertion_index: localPos,
                    op: 'ADD',
                    target_fact_ids: [],
                    refined_statement: null,
                    effective_at: null,
                  }
                }),
              }
            }
            if (input.task_type === 'resolve_query_time') {
              return { mode: 'current', start_utc: currentTime, end_utc: null }
            }
            if (input.task_type === 'assess_evidence_gap') {
              return { sufficient: true, gap_queries: [] }
            }
            return {}
          },
        },
      })

      for (let obsIdx = 1; obsIdx <= 10; obsIdx += 1) {
        const sentences: string[] = []
        for (let s = 1; s <= 40; s += 1) {
          if (obsIdx === 10 && s === 40) {
            sentences.push('Orbit station Zephyr orbits Mars.')
          } else {
            sentences.push(`Telemetry entry ${String(obsIdx)}-${String(s)} reports nominal status.`)
          }
        }
        await pipeline.ingest(principal, {
          idempotency_key: `dense-${String(obsIdx)}-${tenant}`,
          namespace: NS,
          session_id: 's-dense',
          source_id: 'src',
          source_event_id: `dense-${String(obsIdx)}`,
          event_time: `2026-08-01T00:${String(obsIdx).padStart(2, '0')}:00.000Z`,
          speaker_id: 'sensor',
          speaker_role: 'tool',
          source_kind: 'direct_statement',
          content: sentences.join(' '),
        })
      }
      await pipeline.flushSession(principal, { namespace: NS, session_id: 's-dense' })

      const beforeUpdate = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: true })
      const marsBefore = beforeUpdate.find(f => f.statement.includes('orbits Mars'))
      expect(marsBefore).toBeDefined()
      expect(marsBefore?.source_refs.some(r => typeof r.passage_id === 'string' && r.passage_id.length > 0)).toBe(true)

      currentTime = '2026-08-05T00:00:00.000Z'
      await pipeline.ingest(principal, {
        idempotency_key: `dense-upd-${tenant}`,
        namespace: NS,
        session_id: 's-dense-upd',
        source_id: 'src',
        source_event_id: 'dense-upd',
        event_time: '2026-08-05T00:00:00.000Z',
        speaker_id: 'sensor',
        speaker_role: 'tool',
        source_kind: 'direct_statement',
        content: 'Orbit station Zephyr now orbits Jupiter.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 's-dense-upd' })

      expect(await keepSecondStatements(storage, pipeline, principal, tenant, NS)).toBe(1)
      const activeAfter = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: true })
      expect(activeAfter.some(f => f.statement.includes('orbits Jupiter'))).toBe(true)
      expect(activeAfter.some(f => f.statement.includes('orbits Mars'))).toBe(false)

      const retrieval = await pipeline.search(principal, {
        namespace: NS,
        query: 'Where does Orbit station Zephyr orbit?',
      })
      expect(retrieval.candidates.some(c => c.text.includes('orbits Jupiter'))).toBe(true)
      expect(retrieval.candidates.some(c => c.text.includes('Orbit station Zephyr orbits Mars.'))).toBe(false)
    },
  )

  it.each(['SQLite', 'PostgreSQL'] as const)(
    'ranks reconciliation candidates by 3-channel RRF (never evicting 00:00 facts) and enforces per-assertion offeredIds on %s',
    async (backend) => {
      const tenant = `v9-rrf-reconcile-${randomUUID()}`
      const storage = await openBackendStorage(backend, tenant)
      const principal = makePrincipal(tenant, [NS])
      let currentTime = '2026-08-01T00:00:00.000Z'
      let germanyOfferedEurope = false

      const { pipeline } = createTestPipeline({
        storage,
        now: () => new Date(currentTime),
        config: {
          retain: { reconcile_candidates_per_search: 6, window_max_spans: 64 },
        },
        modelOptions: {
          customJsonHandler(input) {
            if (input.task_type === 'extract_window') {
              const units = modelFixtureRows(input, 'units')
              const joined = units.map(u => typeof u['text'] === 'string' ? u['text'] : '').join(' ')
              if (joined.includes('Seed Europe and Parisien')) {
                return {
                  episodes: [],
                  assertions: [
                    {
                      statement: 'Germany is located in the continent of Europe.',
                      valid_from: '2026-08-01T00:00:00.000Z',
                      valid_to: null,
                      relations: [{ source: 'Germany', relation: 'located_in', target: 'Europe' }],
                      unit_indices: [0],
                    },
                    {
                      statement: 'Le Petit Parisien was created in the country of France.',
                      valid_from: '2026-08-01T00:00:01.000Z',
                      valid_to: null,
                      relations: [{ source: 'Le Petit Parisien', relation: 'created_in', target: 'France' }],
                      unit_indices: [0],
                    },
                  ],
                }
              }
              const hubMatch = /Hub visitor (\d+) visited Germany/u.exec(joined)
              if (hubMatch !== null) {
                const n = hubMatch[1] ?? '0'
                return {
                  episodes: [],
                  assertions: [{
                    statement: `Visitor ${n} visited Germany.`,
                    valid_from: currentTime,
                    valid_to: null,
                    relations: [{ source: `Visitor ${n}`, relation: 'visited', target: 'Germany' }],
                    unit_indices: [0],
                  }],
                }
              }
              return {
                episodes: [],
                assertions: [
                  {
                    statement: 'Germany is located in the continent of Africa.',
                    valid_from: '2026-08-01T00:13:00.000Z',
                    valid_to: null,
                    relations: [{ source: 'Germany', relation: 'located_in', target: 'Africa' }],
                    unit_indices: [0],
                  },
                  {
                    statement: 'Charlie Hebdo was created in the country of Italy.',
                    valid_from: '2026-08-01T00:13:01.000Z',
                    valid_to: null,
                    relations: [{ source: 'Charlie Hebdo', relation: 'created_in', target: 'Italy' }],
                    unit_indices: [0],
                  },
                ],
              }
            }
            if (input.task_type === 'reconcile_state') {
              const candidates = modelFixtureRows(input, 'candidates')
              const existing = modelFixtureRows(input, 'existing_facts')
              const europeFact = existing.find(
                f => typeof f['statement'] === 'string' && f['statement'].includes('continent of Europe'),
              )
              const parisienFact = existing.find(
                f => typeof f['statement'] === 'string' && f['statement'].includes('Le Petit Parisien'),
              )
              return {
                decisions: candidates.map((cand, localPos) => {
                  const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                  const offered = Array.isArray(cand['candidate_fact_ids'])
                    ? cand['candidate_fact_ids'].filter((x): x is string => typeof x === 'string')
                    : []
                  if (stmt.includes('continent of Africa') && europeFact !== undefined && typeof europeFact['fact_id'] === 'string') {
                    if (offered.includes(europeFact['fact_id'])) germanyOfferedEurope = true
                    return {
                      assertion_index: localPos,
                      op: 'UPDATE',
                      target_fact_ids: [europeFact['fact_id']],
                      refined_statement: null,
                      effective_at: '2026-08-01T00:13:00.000Z',
                    }
                  }
                  if (stmt.includes('Charlie Hebdo')) {
                    // Attempt to supersede an unrelated fact from another assertion's candidate pool (or Parisien if absent).
                    const foreignTarget = (europeFact !== undefined && typeof europeFact['fact_id'] === 'string' && !offered.includes(europeFact['fact_id']))
                      ? europeFact['fact_id']
                      : (parisienFact !== undefined && typeof parisienFact['fact_id'] === 'string' && !offered.includes(parisienFact['fact_id']))
                        ? parisienFact['fact_id']
                        : null
                    if (foreignTarget !== null) {
                      return {
                        assertion_index: localPos,
                        op: 'UPDATE',
                        target_fact_ids: [foreignTarget],
                        refined_statement: null,
                        effective_at: '2026-08-01T00:13:01.000Z',
                      }
                    }
                  }
                  return {
                    assertion_index: localPos,
                    op: 'ADD',
                    target_fact_ids: [],
                    refined_statement: null,
                    effective_at: null,
                  }
                }),
              }
            }
            return {}
          },
        },
      })

      await pipeline.ingest(principal, {
        idempotency_key: `rrf-seed-${tenant}`,
        namespace: NS,
        session_id: 's-rrf-0',
        source_id: 'src',
        source_event_id: 'rrf-0',
        event_time: '2026-08-01T00:00:00.000Z',
        speaker_id: 'u',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Seed Europe and Parisien baseline.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 's-rrf-0' })

      for (let i = 1; i <= 12; i += 1) {
        currentTime = `2026-08-01T00:${String(i).padStart(2, '0')}:00.000Z`
        await pipeline.ingest(principal, {
          idempotency_key: `rrf-hub-${String(i)}-${tenant}`,
          namespace: NS,
          session_id: `s-rrf-hub-${String(i)}`,
          source_id: 'src',
          source_event_id: `rrf-hub-${String(i)}`,
          event_time: currentTime,
          speaker_id: 'u',
          speaker_role: 'user',
          source_kind: 'direct_statement',
          content: `Hub visitor ${String(i)} visited Germany on tour.`,
        })
        await pipeline.flushSession(principal, { namespace: NS, session_id: `s-rrf-hub-${String(i)}` })
      }

      currentTime = '2026-08-01T00:13:00.000Z'
      await pipeline.ingest(principal, {
        idempotency_key: `rrf-upd-${tenant}`,
        namespace: NS,
        session_id: 's-rrf-upd',
        source_id: 'src',
        source_event_id: 'rrf-upd',
        event_time: currentTime,
        speaker_id: 'u',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: 'Germany is located in Africa and Charlie Hebdo was created in Italy.',
      })
      await pipeline.flushSession(principal, { namespace: NS, session_id: 's-rrf-upd' })

      expect(germanyOfferedEurope).toBe(true)
      expect(await keepSecondStatements(storage, pipeline, principal, tenant, NS)).toBe(1)
      const active = await storage.listFacts({ tenant_id: tenant, namespaces: [NS], activeOnly: true })
      const activeStmts = active.map(f => f.statement)
      expect(activeStmts).toContain('Germany is located in the continent of Africa.')
      expect(activeStmts).not.toContain('Germany is located in the continent of Europe.')
      expect(activeStmts).toContain('Le Petit Parisien was created in the country of France.')
      expect(activeStmts).toContain('Charlie Hebdo was created in the country of Italy.')
    },
  )

  it('scores supplementary gap-round candidates against their own gapQuery across a 3-hop chain', async () => {
    const tenant = `v9-gap-query-rerank-${randomUUID()}`
    const storage = await openBackendStorage('SQLite', tenant)
    const principal = makePrincipal(tenant, [NS])
    const nowIso = '2026-08-10T00:00:00.000Z'
    const rerankQueriesSeen: string[] = []
    const gapTopTextsPerRound: string[][] = []

    const base = createTestPipeline({
      storage,
      now: () => new Date(nowIso),
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type === 'extract_window') {
            const distractors = Array.from({ length: 22 }, (_, idx) => ({
              statement: `Past Masters archive language note ${String(idx)}.`,
              valid_from: `2026-08-08T00:${String(idx + 1).padStart(2, '0')}:00.000Z`,
              valid_to: null,
              relations: [{ source: `Archive${String(idx)}`, relation: 'note', target: `Lang${String(idx)}` }],
              unit_indices: [0],
            }))
            return {
              episodes: [],
              assertions: [
                ...distractors,
                {
                  statement: 'Madonna performed Past Masters.',
                  valid_from: '2026-08-01T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Madonna', relation: 'performed', target: 'Past Masters' }],
                  unit_indices: [0],
                },
                {
                  statement: 'Narendra Modi manages Madonna.',
                  valid_from: '2026-08-02T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Narendra Modi', relation: 'manages', target: 'Madonna' }],
                  unit_indices: [0],
                },
                {
                  statement: 'Narendra Modi holds citizenship in Australia.',
                  valid_from: '2026-08-03T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Narendra Modi', relation: 'citizenship', target: 'Australia' }],
                  unit_indices: [0],
                },
                {
                  statement: 'Australia official tongue is Arabic.',
                  valid_from: '2026-08-04T00:00:00.000Z',
                  valid_to: null,
                  relations: [{ source: 'Australia', relation: 'official_tongue', target: 'Arabic' }],
                  unit_indices: [0],
                },
              ],
            }
          }
          if (input.task_type === 'reconcile_state') {
            const cands = modelFixtureRows(input, 'candidates')
            return {
              decisions: cands.map((_, idx) => ({
                assertion_index: idx,
                op: 'ADD',
                target_fact_ids: [],
                refined_statement: null,
                effective_at: null,
              })),
            }
          }
          if (input.task_type === 'resolve_query_time') {
            return { mode: 'current', start_utc: nowIso, end_utc: null }
          }
          if (input.task_type === 'assess_evidence_gap') {
            const top = modelFixtureRows(input, 'top_evidence')
            const texts = top.map(r => typeof r['text'] === 'string' ? r['text'] : '')
            gapTopTextsPerRound.push(texts)
            const hasModiManager = texts.some(t => t.includes('Narendra Modi manages Madonna'))
            const hasModiCitizen = texts.some(t => t.includes('Narendra Modi holds citizenship in Australia'))
            const hasArabic = texts.some(t => t.includes('Australia official tongue is Arabic'))
            if (!hasModiManager) {
              return { sufficient: false, gap_queries: ['Who manages Madonna?'] }
            }
            if (!hasModiCitizen) {
              return { sufficient: false, gap_queries: ['Where does Narendra Modi hold citizenship?'] }
            }
            if (!hasArabic) {
              return { sufficient: false, gap_queries: ['What is Australia official tongue?'] }
            }
            return { sufficient: true, gap_queries: [] }
          }
          return {}
        },
      },
    })

    // Custom reranker that gives +6.0 logit ONLY when rerank query shares a key entity with the
    // candidate text, and -6.0 logit otherwise (reproducing bge-reranker-v2-m3 multi-hop behavior).
    const entitySensitiveModels: MemoryModelPort = {
      ...base.models,
      async rerank(req) {
        rerankQueriesSeen.push(req.query)
        const qLow = req.query.toLowerCase()
        const keyTerms = ['past masters', 'madonna', 'narendra modi', 'australia']
        const queryEntities = keyTerms.filter(k => qLow.includes(k))
        const scores = req.candidates.map((cand) => {
          const dLow = cand.text.toLowerCase()
          const matched = queryEntities.some(e => dLow.includes(e))
          const rawLogit = matched ? 6.0 : -6.0
          return { id: cand.id, raw_logit: rawLogit, normalized_score: matched ? 0.9975 : 0.0025 }
        })
        return {
          scores: scores.sort((a, b) => b.raw_logit - a.raw_logit),
          score_type: 'raw_logit_difference' as const,
          model_id: 'entity-sensitive-reranker',
          model_revision: 'v1',
          tokens_used: req.candidates.length * 8,
          latency_ms: 1,
        }
      },
    }

    const pipeline = new MemoryPipeline({
      storage,
      models: entitySensitiveModels,
      math: base.math,
      now: () => new Date(nowIso),
      config: {
        recall: {
          candidate_per_branch: 30,
          rerank_candidates: 30,
          max_gap_rounds: 3,
          max_gap_queries_per_round: 2,
        },
      },
    })

    await pipeline.ingest(principal, {
      idempotency_key: `gap-hop-1-${tenant}`,
      namespace: NS,
      session_id: 's-gap',
      source_id: 'src',
      source_event_id: 'gh-1',
      event_time: '2026-08-01T00:00:00.000Z',
      speaker_id: 'u',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Music and governance chain facts.',
    })
    await pipeline.flushSession(principal, { namespace: NS, session_id: 's-gap' })

    const res = await pipeline.search(principal, {
      namespace: NS,
      query: 'Past Masters language?',
      graph_expansion: false,
    })

    expect(rerankQueriesSeen.some(q => q.includes('manages Madonna'))).toBe(true)
    const modiManager = res.candidates.find(c => c.text.includes('Narendra Modi manages Madonna'))
    expect(modiManager).toBeDefined()
    expect(modiManager?.retrieval_relevance_score ?? 0).toBeGreaterThan(0.9)
    expect(res.candidates.some(c => c.text.includes('Narendra Modi holds citizenship in Australia'))).toBe(true)
    expect(res.candidates.some(c => c.text.includes('Australia official tongue is Arabic'))).toBe(true)
    // Round 2+ gap assessor must see the Round 1 bridge fact inside `top_evidence`.
    expect(gapTopTextsPerRound.slice(1).some(list => list.some(t => t.includes('Narendra Modi manages Madonna')))).toBe(true)
  })
})
