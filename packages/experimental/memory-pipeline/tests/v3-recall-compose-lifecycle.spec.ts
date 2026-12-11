/**
 * Orsus Memory v3 unit tests covering Primitive 3 (`Recall`), Primitive 4 (`Compose`),
 * un-gated MemR3 Reflective Loop, strict relevance-ordered noise-free rendering,
 * Security Read Linearization Gate, Stage 8 archival/replay, and Multi-Agent handoff/procedures.
 */

import { describe, expect, it } from 'vitest'
import {
  computeExactMemoryBudget,
  renderCleanContextSection,
  selectRelevanceOrderedItems,
} from '../src/compose.ts'
import { evaluateSafeArchival } from '../src/stages/stage8-lifecycle.ts'
import type {
  ContextPackItem,
  QualifiedNamespace,
  RetrievalCandidate,
} from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NS: QualifiedNamespace = 'project:atlas'

describe('v3 Primitive 3 (Recall), Primitive 4 (Compose), Lifecycle & Multi-Agent', () => {
  it('runs 4-way parallel Recall + un-gated MemR3 Reflective Loop (need_more -> Round 2 hop merge -> sufficient) and keeps superseded facts out of current-state search', async () => {
    let verifierCalls = 0
    let targetDirectorFactId = ''

    const { pipeline } = createTestPipeline({
      config: {
        recall: { max_recall_rounds: 3, candidate_per_branch: 20, rerank_candidates: 15 },
      },
      modelOptions: {
        customJsonHandler: (input) => {
          if (input.task_type === 'retain_window') {
            if (input.user.includes('Kyoto photonics lab')) {
              return {
                operations: [{
                  op: 'ADD',
                  statement: 'Mina Takahashi manages the Kyoto photonics lab.',
                  subject_id: 'Mina Takahashi',
                  predicate: 'lab',
                  value: 'Kyoto photonics lab',
                  memory_kind: 'fact',
                  valid_from: '2026-04-02T10:00:00.000Z',
                }],
                relations: [{ subject: 'Mina Takahashi', predicate: 'manages', object: 'Kyoto photonics lab' }],
              }
            }
            if (input.user.includes('changed to Mina Takahashi')) {
              return {
                operations: [{
                  op: 'UPDATE',
                  target_fact_id: targetDirectorFactId,
                  statement: 'Project Vega director changed to Mina Takahashi.',
                  subject_id: 'Project Vega',
                  predicate: 'director',
                  value: 'Mina Takahashi',
                  memory_kind: 'fact',
                  valid_from: '2026-04-01T10:00:00.000Z',
                }],
                relations: [{ subject: 'Project Vega', predicate: 'director', object: 'Mina Takahashi', supersedes_existing: true }],
              }
            }
            return {
              operations: [{
                op: 'ADD',
                statement: 'Project Vega director is Clara Lin.',
                subject_id: 'Project Vega',
                predicate: 'director',
                value: 'Clara Lin',
                memory_kind: 'fact',
                valid_from: '2026-01-05T10:00:00.000Z',
              }],
              relations: [{ subject: 'Project Vega', predicate: 'director', object: 'Clara Lin' }],
            }
          }
          if (input.task_type === 'recall_verifier') {
            verifierCalls += 1
            if (verifierCalls === 1) {
              return {
                status: 'need_more',
                missing_info: 'Need to find which laboratory Mina Takahashi manages.',
                follow_up_queries: ['Mina Takahashi laboratory location'],
                focus_entities: ['Mina Takahashi'],
              }
            }
            return {
              status: 'sufficient',
              missing_info: '',
              follow_up_queries: [],
              focus_entities: [],
            }
          }
          return {}
        },
      },
    })

    const alice = makePrincipal('tenant_memr3', [NS], { principalId: 'alice' })

    await pipeline.ingest(alice, {
      idempotency_key: 'v1',
      namespace: NS,
      session_id: 's_vega_1',
      source_id: 'hr',
      source_event_id: 'v1',
      event_time: '2026-01-05T10:00:00.000Z',
      speaker_id: 'HR',
      speaker_role: 'tool',
      content: 'Project Vega director is Clara Lin.',
    })
    const f1 = await pipeline.flushSession(alice, { namespace: NS, session_id: 's_vega_1' })
    targetDirectorFactId = f1.added_facts[0]?.fact_id ?? ''

    await pipeline.ingest(alice, {
      idempotency_key: 'v2',
      namespace: NS,
      session_id: 's_vega_2',
      source_id: 'hr',
      source_event_id: 'v2',
      event_time: '2026-04-01T10:00:00.000Z',
      speaker_id: 'HR',
      speaker_role: 'tool',
      content: 'Project Vega director changed to Mina Takahashi.',
    })
    await pipeline.flushSession(alice, { namespace: NS, session_id: 's_vega_2' })

    await pipeline.ingest(alice, {
      idempotency_key: 'v3',
      namespace: NS,
      session_id: 's_mina',
      source_id: 'hr',
      source_event_id: 'v3',
      event_time: '2026-04-02T10:00:00.000Z',
      speaker_id: 'HR',
      speaker_role: 'tool',
      content: 'Mina Takahashi manages the Kyoto photonics lab.',
    })
    await pipeline.flushSession(alice, { namespace: NS, session_id: 's_mina' })

    // Un-gated MemR3 reflective recall executes Round 1 + Round 2 follow-up query to link Project Vega -> Mina -> Kyoto!
    const retrieval = await pipeline.search(alice, {
      namespace: NS,
      query: 'Which laboratory does the current Project Vega director manage?',
    })
    expect(verifierCalls).toBe(2)
    expect(retrieval.evidence_state.round).toBe(2)
    expect(retrieval.recall_status).toBe('sufficient')
    expect(retrieval.candidates.some(c => c.text.includes('Mina Takahashi'))).toBe(true)
    expect(retrieval.candidates.some(c => c.text.includes('Kyoto photonics lab'))).toBe(true)
    // Active-only search does NOT pollute top results with superseded Clara fact
    expect(retrieval.candidates.filter(c => c.object_kind === 'fact').some(c => c.text.includes('Clara Lin'))).toBe(false)
    // Genuine same-fact `updates` chain is captured cleanly
    expect((retrieval.chronological_chains ?? []).some(ch => ch.latest_statement.includes('Mina Takahashi'))).toBe(true)

    // Compose renders clean natural language: inline update chain, ZERO internal IDs, ZERO empty `(none)` sections!
    const pack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(pack.abstention_required).toBe(false)
    expect(pack.rendered_untrusted_section).toContain('Mina Takahashi')
    expect(pack.rendered_untrusted_section).toContain('Kyoto photonics lab')
    expect(pack.rendered_untrusted_section).toContain('↳ updated from [2026-01-05]')
    expect(pack.rendered_untrusted_section).not.toContain('(none)')
    expect(pack.rendered_untrusted_section).not.toContain('F:fact_')
    expect(pack.rendered_untrusted_section).not.toContain('MC:')
    expect(pack.rendered_untrusted_section).not.toContain('L0:psg_')
    expect(pack.rendered_untrusted_section).not.toContain('[EARLIER]')
  })

  it('preserves strict cross-encoder relevance order, omits empty sections, and enforces Security Read Linearization Gate', async () => {
    const budget = computeExactMemoryBudget({
      c_ctx: 2048,
      b_sys: 200,
      b_user: 100,
      b_tools: 100,
      b_recent: 100,
      b_out: 300,
      b_margin: 48,
    })
    expect(budget.b_mem).toBe(1200)
    expect(() => computeExactMemoryBudget({
      c_ctx: -1,
      b_sys: 0,
      b_user: 0,
      b_tools: 0,
      b_recent: 0,
      b_out: 0,
      b_margin: 0,
    })).toThrow(/non-negative/u)

    // Older high-relevance fact MUST stay Rank #1 ahead of newer lower-relevance fact
    const rank1Older: RetrievalCandidate = {
      memory_version_id: 'fact_old_top:v1',
      object_id: 'fact_old_top',
      object_kind: 'fact',
      revision: 1,
      namespace: NS,
      layer: 2,
      text: 'The master encryption key rotates every 90 days.',
      epistemic_kind: 'observed_fact',
      epistemic_status: 'supported',
      valid_from: '2024-01-15T00:00:00.000Z',
      valid_to: null,
      recorded_from: '2024-01-15T00:00:00.000Z',
      source_refs: [],
      mandatory_constraint: false,
      channel_ranks: { dense: 1 },
      rrf_score: 0.05,
      retrieval_relevance_score: 0.98,
      rerank_logit: 4.2,
      rerank_degraded: false,
      activation_weight: 1,
      utility_estimate: null,
      final_rank_score: 4.2,
    }
    const rank2Newer: RetrievalCandidate = {
      ...rank1Older,
      memory_version_id: 'fact_new_second:v1',
      object_id: 'fact_new_second',
      text: 'Team lunch moved to Friday.',
      valid_from: '2026-12-01T00:00:00.000Z',
      recorded_from: '2026-12-01T00:00:00.000Z',
      retrieval_relevance_score: 0.6,
      rerank_logit: 0.4,
      final_rank_score: 0.4,
    }
    const { selected } = selectRelevanceOrderedItems([rank1Older, rank2Newer], 500, t => Math.ceil(t.length / 4))
    expect(selected.map(s => s.memory_version_id)).toEqual(['fact_old_top:v1', 'fact_new_second:v1'])

    const rendered = renderCleanContextSection({
      mental_models: [],
      mandatory_constraints: [],
      facts: selected,
      memcells: [],
      episodes: [],
      procedures: [],
    })
    // Strict order preserved (encryption key appears BEFORE team lunch)
    expect(rendered.indexOf('master encryption key')).toBeLessThan(rendered.indexOf('Team lunch'))
    // Empty sections completely omitted
    expect(rendered).not.toContain('### Profile & Consolidated Knowledge')
    expect(rendered).not.toContain('### Procedural Experience')
    expect(rendered).not.toContain('### Conversation Excerpts')
    expect(rendered).not.toContain('(none)')

    // Security Read Linearization Gate drops concurrently forgotten fact between search and buildContext!
    const { pipeline } = createTestPipeline({
      config: { recall: { max_recall_rounds: 1 } },
    })
    const alice = makePrincipal('tenant_gate', [NS], { principalId: 'alice' })
    const secretText = 'Ephemeral token is COBALT_7719_DROP.'
    const obs = await pipeline.ingest(alice, {
      idempotency_key: 'gate_1',
      namespace: NS,
      session_id: 's_gate',
      source_id: 'chat',
      source_event_id: 'gate_1',
      event_time: '2026-12-01T00:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: secretText,
    })
    await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'vault',
          predicate: 'token',
          value: 'COBALT_7719_DROP',
          statement: secretText,
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'security',
          cardinality: 'single',
          epistemic_kind: 'reported_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-12-01T00:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: obs.observation_id,
          start: 0,
          end: codePointLength(secretText),
          source_content_hash: sha256Hex(secretText),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Temp token',
        uncertainty: 'low',
      }],
    })

    // Search sees the token before deletion
    const preDeleteSearch = await pipeline.search(alice, {
      namespace: NS,
      query: 'COBALT_7719_DROP',
      disable_reranker: true,
    })
    expect(preDeleteSearch.candidates.length).toBeGreaterThan(0)

    // Concurrently forget BEFORE buildContext runs!
    await pipeline.forget(alice, {
      request_id: 'del_gate',
      idempotency_key: 'del_gate',
      namespace: NS,
      target_observation_ids: [obs.observation_id],
      reason: 'Concurrent revocation test',
    })

    const packAfterRevoke = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: preDeleteSearch,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(packAfterRevoke.exposure_receipt.removed_at_gate_ids.length).toBeGreaterThan(0)
    expect(packAfterRevoke.exposure_receipt.presented_ids).toHaveLength(0)
    expect(packAfterRevoke.abstention_required).toBe(true)
    expect(packAfterRevoke.rendered_untrusted_section).not.toContain('COBALT_7719_DROP')
    expect(packAfterRevoke.rendered_untrusted_section).toContain('No Memory Evidence Available')
  })

  it('verifies answer citations against Context Pack + authoritative store and enforces Stage 8 archival & Multi-Agent safety', async () => {
    const { pipeline } = createTestPipeline({
      config: { recall: { max_recall_rounds: 1 } },
    })
    const alice = makePrincipal('tenant_verify', [NS], { principalId: 'alice' })
    const verifier = makePrincipal('tenant_verify', [NS], {
      principalId: 'trusted_bot',
      actorType: 'verifier',
      isTrustedVerifier: true,
    })

    const stmt = 'Production cluster uses PostgreSQL 17 with pgvector.'
    const obs = await pipeline.ingest(alice, {
      idempotency_key: 'ver_1',
      namespace: NS,
      session_id: 's_ver',
      source_id: 'ops',
      source_event_id: 'ver_1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'ops',
      speaker_role: 'tool',
      content: stmt,
    })
    const prop = await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'cluster',
          predicate: 'database',
          value: 'PostgreSQL 17',
          statement: stmt,
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'infra',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-12-01T10:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: obs.observation_id,
          start: 0,
          end: codePointLength(stmt),
          source_content_hash: sha256Hex(stmt),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Infra inventory',
        uncertainty: 'low',
        mandatory_constraint: true,
      }],
    })
    const committedFact = prop.committed_facts[0]
    if (committedFact === undefined) throw new Error('expected fact')

    const searchRes = await pipeline.search(alice, { namespace: NS, query: 'PostgreSQL 17', disable_reranker: true })
    const pack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: searchRes,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    const firstItem: ContextPackItem | undefined = pack.mandatory_constraints[0] ?? pack.facts[0]
    if (firstItem === undefined) throw new Error('expected presented item')

    const verifiedOk = await pipeline.verifyAnswer(alice, {
      namespace: NS,
      context_pack: pack,
      claims: [{ statement: 'The cluster runs PostgreSQL 17.', cited_refs: [firstItem.ref] }],
    })
    expect(verifiedOk.overall_verdict).toBe('supported')

    const verifiedBad = await pipeline.verifyAnswer(alice, {
      namespace: NS,
      context_pack: pack,
      claims: [{ statement: 'Fabricated claim.', cited_refs: ['F:nonexistent:v9'] }],
    })
    expect(verifiedBad.overall_verdict).toBe('unsupported')

    // Stage 8 safe archival protects mandatory constraints
    const archDecision = evaluateSafeArchival(committedFact, [committedFact])
    expect(archDecision.allowed).toBe(false)
    expect(archDecision.protection_reason).toBe('mandatory_constraint')

    // Budgeted maintenance replay caps count + token budget
    const replay = pipeline.scheduleReplay([
      { memory_id: 'm1', task_kind: 'staleness_recheck', importance: 0.9, gap_value: 0.8, conflict_value: 0.2, drift_value: 0.1, cost_estimate: 0.2, estimated_tokens: 1500 },
      { memory_id: 'm2', task_kind: 'conflict_review', importance: 0.5, gap_value: 0.4, conflict_value: 0.5, drift_value: 0.1, cost_estimate: 0.2, estimated_tokens: 35_000 },
    ])
    expect(replay.selected).toHaveLength(1)
    expect(replay.selected[0]?.memory_id).toBe('m1')
    expect(replay.skipped_due_to_budget).toBe(1)

    // Multi-agent procedure validation requires trusted verifier to reach in_use
    const proc = await pipeline.registerProcedure(alice, {
      namespace: NS,
      goal_type: 'pg_failover_drill',
      preconditions: ['standby_synced'],
      environment_fingerprint: 'pg17-linux',
      tool_contract: { pg_ctl: '17.0' },
      steps: ['promote standby', 'verify writes'],
      postconditions: ['primary_writable'],
      failure_signals: ['split_brain'],
      recovery: ['fence_old_primary'],
      support_runs: ['run_1'],
      cost_estimate: { estimated_tokens: 200, estimated_ms: 1500, source: 'measured' },
      policy_requirements: ['ops_approved'],
    })
    expect(proc.validation_status).toBe('candidate')
    await expect(
      pipeline.validateProcedure(alice, proc, 'in_use'),
    ).rejects.toMatchObject({ code: 'VERIFIER_ROLE_REQUIRED' })
    const approved = await pipeline.validateProcedure(verifier, proc, 'in_use')
    expect(approved.validation_status).toBe('in_use')

    // Multi-agent handoff + slot conflict negotiation
    const handoff = pipeline.createHandoff(alice, {
      task_id: 'task_v3',
      namespace: NS,
      to_agent_id: 'executor',
      conclusion: 'Cluster runs PostgreSQL 17 with pgvector.',
      evidence_refs: [{
        observation_id: obs.observation_id,
        start: 0,
        end: codePointLength(stmt),
        source_content_hash: sha256Hex(stmt),
      }],
      unresolved: [],
    })
    expect(handoff.artifact_id).toBeTruthy()
    expect(handoff.original_source_ids).toContain(obs.observation_id)

    const conflict = await pipeline.negotiateSlotConflict(
      alice,
      NS,
      {
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'cluster',
          predicate: 'database',
          value: 'MySQL',
          statement: 'Production cluster uses MySQL.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'infra',
          cardinality: 'single',
          epistemic_kind: 'reported_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-12-02T10:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: obs.observation_id,
          start: 0,
          end: codePointLength(stmt),
          source_content_hash: sha256Hex(stmt),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Competing write',
        uncertainty: 'medium',
      },
      0,
    )
    expect(conflict.status).toBe('conflict_renegotiate')
  })
})
