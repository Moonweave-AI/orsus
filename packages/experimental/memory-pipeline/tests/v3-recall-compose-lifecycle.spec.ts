/**
 * Orsus Memory v3 unit tests covering Primitive 3 (`Recall`), Primitive 4 (`Compose`),
 * strict relevance-ordered rendering,
 * Security Read Linearization Gate, Stage 8 archival/replay, and Multi-Agent handoff/procedures.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  computeExactMemoryBudget,
  selectRelevanceOrderedItems,
} from '../src/compose.ts'
import { MemoryPipelineError } from '../src/errors.ts'
import { evaluateSafeArchival } from '../src/stages/stage8-lifecycle.ts'
import type {
  ContextPackItem,
  QualifiedNamespace,
  RetrievalCandidate,
} from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

const NS: QualifiedNamespace = 'project:atlas'

describe('v3 Primitive 3 (Recall), Primitive 4 (Compose), Lifecycle & Multi-Agent', () => {
  it('retrieves current facts and verifies citations to earlier revisions', async () => {
    let clock = '2026-01-05T11:00:00.000Z'

    const { pipeline } = createTestPipeline({
      now: () => new Date(clock),
      config: {
        recall: { candidate_per_branch: 20, rerank_candidates: 15 },
      },
      modelOptions: {
        customJsonHandler: (input) => {
          if (input.task_type === 'extract_window') {
            const units = modelFixtureRows(input, 'units')
            const text = units.map(u => typeof u['text'] === 'string' ? u['text'] : '').join('')
            const updated = text.includes('changed from Clara Lin')
            return {
              episodes: [],
              assertions: [{
                statement: updated ? 'Project Vega director is Mina Takahashi.' : 'Project Vega director is Clara Lin.',
                valid_from: updated ? '2026-04-01T10:00:00.000Z' : '2026-01-05T10:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Project Vega', relation: 'director', target: updated ? 'Mina Takahashi' : 'Clara Lin' }],
                unit_indices: [0],
              }],
            }
          }
          if (input.task_type === 'reconcile_state') {
            const candidates = modelFixtureRows(input, 'candidates')
            const existing = modelFixtureRows(input, 'existing_facts')
            const clara = existing.find(f => typeof f['statement'] === 'string' && f['statement'].includes('Clara Lin'))
            return {
              decisions: candidates.map((cand) => {
                const idx = typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0
                const stmt = typeof cand['statement'] === 'string' ? cand['statement'] : ''
                if (stmt.includes('Mina Takahashi') && clara !== undefined && typeof clara['fact_id'] === 'string') {
                  return {
                    assertion_index: idx,
                    op: 'UPDATE',
                    target_fact_ids: [clara['fact_id']],
                    refined_statement: 'Project Vega director is Mina Takahashi.',
                    effective_at: '2026-04-01T10:00:00.000Z',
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
            return { mode: 'current', start_utc: null, end_utc: null }
          }
          if (input.task_type === 'answer_citations') {
            expect(input.user).toContain('Clara Lin')
            return { verdicts: ['entailed'] }
          }
          return {}
        },
      },
    })

    const alice = makePrincipal('tenant_versioned_citations', [NS], { principalId: 'alice' })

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
    await pipeline.flushSession(alice, { namespace: NS, session_id: 's_vega_1' })

    clock = '2026-04-01T11:00:00.000Z'
    await pipeline.ingest(alice, {
      idempotency_key: 'v2',
      namespace: NS,
      session_id: 's_vega_2',
      source_id: 'hr',
      source_event_id: 'v2',
      event_time: '2026-04-01T10:00:00.000Z',
      speaker_id: 'HR',
      speaker_role: 'tool',
      content: 'Project Vega director changed from Clara Lin to Mina Takahashi.',
    })
    await pipeline.flushSession(alice, { namespace: NS, session_id: 's_vega_2' })

    const retrieval = await pipeline.search(alice, {
      namespace: NS,
      query: 'Who is the current Project Vega director?',
    }, { evidenceMode: 'fact' })
    expect(retrieval.candidates.some(c => c.text.includes('Mina Takahashi'))).toBe(true)
    // Active-only search does NOT pollute top results with superseded Clara fact
    expect(retrieval.candidates.filter(c => c.object_kind === 'fact').some(c => c.text.includes('Clara Lin'))).toBe(false)
    // Genuine same-fact `updates` chain is captured cleanly
    expect((retrieval.chronological_chains ?? []).some(ch => ch.current.statement.includes('Mina Takahashi'))).toBe(true)

    const pack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(pack.abstention_required).toBe(false)
    expect(pack.rendered_untrusted_section).toContain('Mina Takahashi')
    expect(pack.rendered_untrusted_section).not.toContain('Clara Lin')
    const earlier = retrieval.chronological_chains?.[0]?.superseded_entries[0]
    if (!earlier) throw new Error('Expected the stored predecessor')
    const earlierRef = `F:${earlier.fact_id}:v${earlier.revision}`
    expect(pack.reader_presented_ids).not.toContain(earlierRef)
    const unshown = await pipeline.verifyAnswer(alice, {
      namespace: NS, context_pack: pack,
      claims: [{ statement: 'Clara Lin directed Project Vega in January 2026.', cited_refs: [earlierRef] }],
    })
    expect(unshown.claims[0]?.missing_or_revoked_refs).toEqual([earlierRef])

    const cutoff = '2026-02-01T00:00:00.000Z'
    const historical = await pipeline.search(alice, {
      namespace: NS, query: 'Project Vega director', valid_time: { relation: 'at', at_utc: cutoff },
      recorded_time_cutoff: cutoff,
    }, { evidenceMode: 'fact' })
    const issued = await pipeline.buildContext(alice, { namespace: NS, retrieval: historical, budget: { memory_tokens: 4096 } })
    const original = issued.facts.find(item => item.text.includes('Clara Lin'))
    if (original === undefined) throw new Error('Expected the fact revision visible in February')
    expect(issued.exposure_receipt.linearized_at).toBe(clock)
    expect(issued.recorded_time_cutoff).toBe(cutoff)
    const historicVerdict = await pipeline.verifyAnswer(alice, {
      namespace: NS, context_pack: issued,
      claims: [{ statement: 'In February the recorded director was Clara Lin.', cited_refs: [original.ref] }],
    })
    expect(historicVerdict.overall_verdict).toBe('supported')
  })

  it('preserves ranked fact order and removes revoked sources at read linearization', async () => {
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
    const changedNumber = { ...rank1Older, memory_version_id: 'earlier-source', text: rank1Older.text.replace('90', '60') }
    const separateOccurrence = { ...rank1Older, memory_version_id: 'later-source' }
    const repeatedHits = selectRelevanceOrderedItems(
      [rank1Older, changedNumber, separateOccurrence, rank1Older], 500, () => 12,
    )
    expect(repeatedHits.selected.map(item => item.memory_version_id)).toEqual([
      rank1Older.memory_version_id, 'earlier-source', 'later-source',
    ])
    const { selected } = selectRelevanceOrderedItems([rank1Older, rank2Newer], 500, t => Math.ceil(t.length / 4))
    expect(selected.map(s => s.memory_version_id)).toEqual(['fact_old_top:v1', 'fact_new_second:v1'])

    const { pipeline, storage } = createTestPipeline({ now: () => new Date('2026-12-03T00:00:00.000Z') })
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

    const preDeleteSearch = await pipeline.search(alice, {
      namespace: NS,
      query: 'COBALT_7719_DROP',
      disable_reranker: true,
    })
    const readerBudget = { memory_tokens: 4096 }
    const live = await pipeline.buildContext(alice, { namespace: NS, retrieval: preDeleteSearch, budget: readerBudget })
    expect(live.raw_evidence.map(item => item.text)).toEqual([secretText])
    expect(live.presented_source_spans).toMatchObject([{ observation_id: obs.observation_id }])

    const finalize = storage.finalizeReadLinearization.bind(storage)
    vi.spyOn(storage, 'finalizeReadLinearization').mockImplementationOnce(async (input) => {
      await pipeline.forget(alice, {
        request_id: 'del_gate',
        idempotency_key: 'del_gate',
        namespace: NS,
        target_observation_ids: [obs.observation_id],
        reason: 'Concurrent revocation test',
      })
      const receipt = await finalize(input)
      expect(receipt.removed_at_gate_ids.length).toBeGreaterThan(0)
      expect(receipt.presented_ids).toHaveLength(0)
      return receipt
    })

    const gated = await pipeline.buildContext(alice, {
      namespace: NS, retrieval: preDeleteSearch, budget: readerBudget,
    })
    expect(gated.abstention_required).toBe(true)
    expect(gated.reader_presented_ids).toEqual([])
    expect(gated.presented_source_spans).toEqual([])
    expect(gated.rendered_untrusted_section).toBe('')
    expect(gated.exposure_receipt.reader_evidence?.reader_presented_ids).toEqual([])

    const refreshed = await pipeline.search(alice, { namespace: NS, query: 'COBALT_7719_DROP', disable_reranker: true })
    const packAfterRevoke = await pipeline.buildContext(alice, { namespace: NS, retrieval: refreshed, budget: readerBudget })
    expect(packAfterRevoke.abstention_required).toBe(true)
    expect(packAfterRevoke.reader_presented_ids).toEqual([])
    expect(packAfterRevoke.presented_source_spans).toEqual([])
    expect(packAfterRevoke.rendered_untrusted_section).toBe('')
  })

  it('verifies answer citations against Context Pack + authoritative store and enforces Stage 8 archival & Multi-Agent safety', async () => {
    let judgment: unknown = { verdicts: ['entailed', 'neutral', 'contradicted'] }
    let judgeCalls = 0
    const { pipeline, storage } = createTestPipeline({
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type !== 'answer_citations') return {}
          judgeCalls += 1
          expect(input.role).toBe('judge_llm')
          expect(input.system).toContain('even if it conflicts with outside knowledge')
          expect(input.user).toContain('Production cluster uses PostgreSQL 17 with pgvector.')
          expect(input.user).not.toContain('Fabricated claim.')
          if (judgment instanceof Error) throw judgment
          return judgment
        },
      },
    })
    const secondary: QualifiedNamespace = 'project:delivery'
    const alice = makePrincipal('tenant_verify', [NS, secondary], { principalId: 'alice' })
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

    const searchRes = await pipeline.search(alice, { namespace: NS, query: 'PostgreSQL 17', disable_reranker: true }, { evidenceMode: 'fact' })
    const pack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: searchRes,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    const firstItem: ContextPackItem | undefined = pack.mandatory_constraints[0] ?? pack.facts[0]
    if (firstItem === undefined) throw new Error('expected presented item')

    const validClaim = { statement: 'The cluster runs PostgreSQL 17.', cited_refs: [firstItem.ref] }
    const verificationInput = { namespace: NS, context_pack: structuredClone(pack), claims: [validClaim] }
    const mixed = await pipeline.verifyAnswer(alice, {
      ...verificationInput,
      claims: [
        validClaim,
        { statement: 'The cluster has nine nodes.', cited_refs: [firstItem.ref] },
        { statement: 'The cluster runs SQLite.', cited_refs: [firstItem.memory_version_id] },
        { statement: 'Fabricated claim.', cited_refs: ['F:nonexistent:v9'] },
      ],
    })
    expect(judgeCalls).toBe(1)
    expect(mixed.overall_verdict).toBe('contradicted')
    expect(mixed.claims.map(claim => claim.verdict)).toEqual(['supported', 'unsupported', 'contradicted', 'unsupported'])
    expect(mixed.claims.map(claim => claim.missing_or_revoked_refs)).toEqual([[], [], [], ['F:nonexistent:v9']])
    expect(mixed.used_memory_version_ids).toEqual([firstItem.memory_version_id])
    expect((await pipeline.verifyAnswer(alice, { ...verificationInput, claims: [] })).overall_verdict).toBe('not_checked')

    const pause = {
      tenant_id: alice.tenant_id, namespaces: [NS], fact_id: committedFact.fact_id,
      control: 'paused' as const, enabled: true, actor_id: alice.principal_id, client_id: 'test',
    }
    await expect(storage.writeFactControl(pause)).resolves.toBe(true)
    const pausedSearch = await pipeline.search(alice, { namespace: NS, query: 'PostgreSQL 17', disable_reranker: true }, { evidenceMode: 'fact' })
    expect(pausedSearch.candidates.map(candidate => candidate.object_id)).not.toContain(committedFact.fact_id)
    const refreshedPack = await pipeline.buildContext(alice, {
      namespace: NS, retrieval: searchRes, budget: { memory_tokens: 1200 },
    })
    expect(refreshedPack.rendered_untrusted_section).not.toContain(stmt)
    expect((await pipeline.verifyAnswer(alice, verificationInput)).claims[0])
      .toMatchObject({ verdict: 'unsupported', missing_or_revoked_refs: [firstItem.ref] })
    expect(judgeCalls).toBe(1)
    await expect(storage.writeFactControl({ ...pause, enabled: false })).resolves.toBe(true)


    const bob = makePrincipal('tenant_verify', [NS], { principalId: 'bob' })
    await expect(pipeline.verifyAnswer(bob, verificationInput)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const rewrite = (item: ContextPackItem): ContextPackItem => ({ ...item, text: 'The cluster runs SQLite.' })
    await expect(pipeline.verifyAnswer(alice, {
      ...verificationInput,
      context_pack: { ...pack, facts: pack.facts.map(rewrite), mandatory_constraints: pack.mandatory_constraints.map(rewrite) },
    })).rejects.toMatchObject({ code: 'NOT_FOUND' })

    const crossScope = await pipeline.search(alice, {
      namespace: secondary, additional_namespaces: [NS], query: 'PostgreSQL 17', disable_reranker: true,
    }, { evidenceMode: 'fact' })
    const crossScopePack = await pipeline.buildContext(alice, {
      namespace: secondary, retrieval: crossScope, budget: { memory_tokens: 4096 },
    })
    expect(crossScopePack.reader_presented_ids).toContain(firstItem.memory_version_id)
    await expect(pipeline.verifyAnswer({ ...alice, allowed_namespaces: [secondary] }, {
      namespace: secondary, context_pack: crossScopePack, claims: [validClaim],
    })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(judgeCalls).toBe(1)

    judgment = { verdicts: ['entailed', 'entailed'] }
    await expect(pipeline.verifyAnswer(alice, verificationInput)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    judgment = { verdicts: ['unsupported-model-label'] }
    await expect(pipeline.verifyAnswer(alice, verificationInput)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    judgment = new MemoryPipelineError({ code: 'LLM_NOT_CONFIGURED', message: 'The judge model is not configured' })
    await expect(pipeline.verifyAnswer(alice, verificationInput)).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED' })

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

    judgment = { verdicts: ['entailed'] }
    const beforeDeletion = judgeCalls
    const verifyLive = storage.verifyLiveCandidates.bind(storage)
    const liveReads = vi.spyOn(storage, 'verifyLiveCandidates').mockImplementationOnce(verifyLive)
    liveReads.mockImplementationOnce(async (...args) => {
      expect(judgeCalls).toBe(beforeDeletion + 1)
      await pipeline.forget(alice, {
        request_id: 'delete-citation-source',
        idempotency_key: 'delete-citation-source',
        namespace: NS,
        target_observation_ids: [obs.observation_id],
        reason: 'Source deleted during verification',
      })
      return verifyLive(...args)
    })
    const deleted = await pipeline.verifyAnswer(alice, verificationInput)
    expect(deleted.claims[0]).toMatchObject({ verdict: 'unsupported', missing_or_revoked_refs: [firstItem.ref] })
    expect(deleted.used_memory_version_ids).toEqual([])
    const afterDeletion = await pipeline.verifyAnswer(alice, verificationInput)
    expect(afterDeletion.overall_verdict).toBe('unsupported')
    expect(judgeCalls).toBe(beforeDeletion + 1)
  })
})
