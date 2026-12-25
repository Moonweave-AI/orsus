/** HTTP proposal validation and job visibility through the public Memory API. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHttpServer } from '../src/api/server.ts'
import type { ProposedKnowledgeAction, QualifiedNamespace } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NS: QualifiedNamespace = 'project:orchard'
const OTHER_NS: QualifiedNamespace = 'project:shed'
const TEXT = 'Rin studied comet spectra 🔭.'
const AUTH = {
  reader: makePrincipal('tenant_a', [NS], { principalId: 'rin' }),
  writer: makePrincipal('tenant_a', [OTHER_NS], { principalId: 'ki', writableNamespaces: [NS] }),
  both: makePrincipal('tenant_a', [NS, OTHER_NS], { principalId: 'mo' }),
  colleague: makePrincipal('tenant_a', [NS], { principalId: 'min' }),
  empty: makePrincipal('tenant_a', []),
  otherTenant: makePrincipal('tenant_b', [NS]),
}
const PRINCIPALS = new Map(Object.entries(AUTH))

async function ingestIdentity(response: Response): Promise<{ readonly observation_id: string; readonly content_sha256: string }> {
  const receipt: unknown = await response.json()
  if (typeof receipt !== 'object' || receipt === null || !('observation_id' in receipt) || typeof receipt.observation_id !== 'string'
    || !('content_sha256' in receipt) || typeof receipt.content_sha256 !== 'string') {
    throw new Error('Expected a committed ingest receipt')
  }
  return { observation_id: receipt.observation_id, content_sha256: receipt.content_sha256 }
}

function proposal(observationId: string, contentHash = sha256Hex(TEXT)): ProposedKnowledgeAction {
  return {
    kind: 'new',
    target_fact_id: null,
    proposition: {
      subject_id: 'rin',
      predicate: 'study',
      value: null,
      statement: TEXT,
      polarity: 'neutral',
      modality: 'reported',
      qualifiers: { topic: ['comet spectra'] },
      category: 'study',
      cardinality: 'multiple',
      epistemic_kind: 'reported_fact',
    },
    relation_to_prior: 'independent',
    valid_from: null,
    valid_to: null,
    time_precision: 'unknown',
    time_basis: 'unknown',
    source_refs: [{
      observation_id: observationId,
      start: 0,
      end: codePointLength(TEXT),
      source_content_hash: contentHash,
      required_for_derivation: true,
    }],
    reason_code: 'new_evidence',
    brief_justification: '',
    uncertainty: 'low',
    mandatory_constraint: false,
  }
}

describe('Memory REST protocol', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  })

  async function start(maxCachedQueries?: number) {
    const { pipeline, storage, models } = createTestPipeline()
    const server = createMemoryHttpServer({
      pipeline,
      maxCachedQueries,
      authenticate(req) {
        const actor = req.headers.authorization
        return typeof actor === 'string' ? PRINCIPALS.get(actor) ?? null : null
      },
    })
    const { url } = await server.listen(0)
    cleanups.push(() => server.close())
    return {
      pipeline,
      storage,
      models,
      get: (path: string, authorization: keyof typeof AUTH = 'reader') =>
        fetch(`${url}${path}`, { headers: { authorization } }),
      post: (path: string, payload: unknown, authorization: keyof typeof AUTH = 'reader') => {
        return fetch(`${url}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization },
          body: JSON.stringify(payload),
        })
      },
      getJob: (jobId: string, authorization: keyof typeof AUTH) => {
        return fetch(`${url}/v1/jobs/${jobId}`, { headers: { authorization } })
      },
    }
  }

  it('publishes readiness flags while keeping adapter diagnostics in the Host', async () => {
    const { pipeline, models, get } = await start()
    vi.spyOn(models, 'checkHealth').mockRejectedValue(new Error('internal provider endpoint'))
    expect((await pipeline.checkHealth()).components.models.detail).toBe('internal provider endpoint')
    const response = await get('/v1/health/ready')
    expect(response.status).toBe(200)
    const body: unknown = await response.json()
    expect(body).toHaveProperty('checked_at')
    expect(body).not.toHaveProperty('components.models.detail')
    expect(body).not.toHaveProperty('components.database.detail')
    expect(body).toMatchObject({
      status: 'degraded',
      pipeline_version: pipeline.config.pipeline_version,
      components: {
        database: { ready: true },
        models: { ready: false, degraded: true },
        indexes: { ready: true },
      },
    })
  })

  it('answers an unexpected failure as an internal error', async () => {
    const { pipeline, post } = await start()
    vi.spyOn(pipeline, 'ingest').mockRejectedValue(new Error('storage driver failed'))
    const response = await post('/v1/observations', {
      namespace: NS, idempotency_key: 'obs', session_id: 'study', source_id: 'notes', source_event_id: 'obs',
      speaker_id: 'alice', speaker_role: 'user', content: 'Note.',
    })
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ code: 'INTERNAL_INVARIANT', status: 500 })
  })

  it.each([
    [['topic'], { committed_facts: [{ epistemic_status: 'supported' }] }],
    [[], { code: 'SLOT_CONFLICT' }],
  ] as const)('separates single-valued proposals by the applicability qualifiers %j', async (names, second) => {
    const { post } = await start()
    const ingested = await ingestIdentity(await post('/v1/observations', {
      namespace: NS, idempotency_key: 'obs', session_id: 'study', source_id: 'notes', source_event_id: 'obs',
      speaker_id: 'rin', speaker_role: 'user', content: TEXT, event_time: '2026-12-01T00:00:00.000Z',
    }))
    const base = proposal(ingested.observation_id)
    const stored: unknown[] = []
    for (const topic of ['spectra', 'orbits']) {
      const response = await post('/v1/facts:propose', {
        namespace: NS,
        actions: [{
          ...base, applicability_qualifiers: names,
          proposition: {
            ...base.proposition, value: topic, statement: `Rin studies ${topic}.`, polarity: 'positive',
            cardinality: 'single', qualifiers: { topic },
          },
        }],
      })
      const body: unknown = await response.json()
      stored.push(body)
    }
    expect(stored).toMatchObject([{ committed_facts: [{ epistemic_status: 'supported' }] }, second])
  })

  it('rejects malformed proposal fields with their exact paths before invoking the pipeline', async () => {
    const { pipeline, post } = await start()
    const called = vi.spyOn(pipeline, 'proposeFacts')
    const action = proposal('obs_fixture')
    const invalidBatch = await post('/v1/facts:propose', { namespace: NS, actions: null })
    expect(invalidBatch.status).toBe(422)
    expect(await invalidBatch.json()).toMatchObject({ code: 'VALIDATION_FAILED', retryable: false, details: { field: 'actions' } })
    const malformed = [
      ['kind', { ...action, kind: 'rename' }],
      ['target_fact_id', { ...action, target_fact_id: undefined }],
      ['expected_target_revision', { ...action, expected_target_revision: 1.25 }],
      ['relation_to_prior', { ...action, relation_to_prior: undefined }],
      ['time_precision', { ...action, time_precision: 'whenever' }],
      ['valid_from', { ...action, valid_from: '2026-12-05T10:00:00' }],
      ['valid_from', { ...action, valid_from: '2026-02-30T10:00:00Z' }],
      ['valid_to', { ...action, valid_to: undefined }],
      ['proposition.epistemic_kind', { ...action, proposition: { ...action.proposition, epistemic_kind: undefined } }],
      ['proposition.category', { ...action, proposition: { ...action.proposition, category: undefined } }],
      ['proposition.polarity', { ...action, proposition: { ...action.proposition, polarity: 'mixed' } }],
      ['proposition.qualifiers', { ...action, proposition: { ...action.proposition, qualifiers: [] } }],
      ['proposition.value', { ...action, proposition: { ...action.proposition, value: undefined } }],
      ['source_refs[1]', { ...action, source_refs: [...action.source_refs, 5] }],
      ['source_refs[0].end', { ...action, source_refs: [{ ...action.source_refs[0], end: 0 }] }],
      ['source_refs[0].required_for_derivation', { ...action, source_refs: [{ ...action.source_refs[0], required_for_derivation: false }] }],
      ['source_refs[0].passage_id', { ...action, source_refs: [{ ...action.source_refs[0], passage_id: null }] }],
      ['mandatory_constraint', { ...action, mandatory_constraint: 'false' }],
      ['applicability_qualifiers', { ...action, applicability_qualifiers: 'topic' }],
      ['applicability_qualifiers[0]', { ...action, applicability_qualifiers: [5] }],
      ['extra', { ...action, extra: true }],
    ] as const
    for (const [field, candidate] of malformed) {
      const response = await post('/v1/facts:propose', { namespace: NS, actions: [action, candidate] })
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({
        code: 'VALIDATION_FAILED',
        retryable: false,
        details: { field: `actions[1].${field}` },
      })
    }
    expect(called).not.toHaveBeenCalled()
  })

  it('rejects malformed search constraints before broadening the temporal or compute scope', async () => {
    const { post, pipeline } = await start()
    const search = vi.spyOn(pipeline, 'search')
    for (const constraint of [
      { valid_time: 'prior' },
      { valid_time: { relation: 'during' } },
      { channels: ['missing-channel'] },
      { channels: ['procedural'] },
      { channels: ['bm25'], retrieval_mode: 'dense_only' },
      { intent: 'preference' },
      { task_family: 'search' },
      { preconditions: ['approved'] },
      { environment_id: 'workspace' },
      { valid_time: { relation: 'before', anchor_fact_id: 'fact' } },
      { budget: { max_rounds: 2 } },
      { budget: { stall_limit: 1 } },
      { navigate_sources: 'false' },
      { budget: null },
      { budget: { retrieval_model_tokens: '0' } },
    ]) {
      const response = await post('/v1/memory:search', { namespace: NS, query: 'spectra', ...constraint })
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
    }
    expect(search).not.toHaveBeenCalled()
    const accepted = await post('/v1/memory:search', {
      namespace: NS, query: 'spectra', budget: { memory_tokens: 200, retrieval_model_tokens: 0 },
    })
    expect(accepted.status).toBe(200)
    expect(search.mock.lastCall?.[1].budget).toMatchObject({ memory_tokens: 200, retrieval_model_tokens: 0 })
  })

  it('reports actual lanes and accepts the old bm25 and dense selectors', async () => {
    const { post } = await start()
    for (const [channels, retrievalMode] of [
      [['bm25'], 'bm25_only'], [['dense'], 'dense_only'], [['bm25', 'dense'], 'hybrid'],
    ] as const) {
      const response = await post('/v1/memory:search', {
        namespace: NS, query: 'spectra', channels, navigate_sources: false, disable_reranker: true,
      })
      expect(response.status).toBe(200)
      const body: unknown = await response.json()
      expect(body).toMatchObject({ plan: {
        retrieval_mode: retrievalMode,
        graph_expansion: false,
        include_mental_models: false,
        navigate_sources: false,
        disable_reranker: true,
      } })
      for (const field of ['channels', 'rewrites', 'intent', 'task_family', 'bypass_fsrs_activation']) {
        expect(body).not.toHaveProperty(`plan.${field}`)
      }
      expect(body).not.toHaveProperty('plan.budget.max_rounds')
      expect(body).not.toHaveProperty('plan.budget.stall_limit')
    }
  })

  it('presents only finalized source spans and preserves explicit fact mode on inline recomputation', async () => {
    const { pipeline, post } = await start(1)
    const ingest = await post('/v1/observations', {
      idempotency_key: 'spectra', namespace: NS, session_id: 'work',
      source_id: 'session', source_event_id: 'spectra', speaker_role: 'user', speaker_id: 'rin',
      event_time: '2026-12-06T00:00:00Z', content: TEXT,
    })
    expect(ingest.status).toBe(202)
    const observation = await ingestIdentity(ingest)
    const factSearch = await post('/v1/memory:search', {
      namespace: NS, query: 'spectra', evidence_mode: 'fact', retrieval_mode: 'bm25_only', disable_reranker: true,
    })
    const factResult: unknown = await factSearch.json()
    expect(factResult).toMatchObject({ plan: { evidence_mode: 'fact' } })
    const sourceSearch = await post('/v1/memory:search', { namespace: NS, query: 'spectra' })
    const search: unknown = await sourceSearch.json()
    if (typeof search !== 'object' || search === null || !('query_id' in search)) throw new Error('Expected an issued query')
    const request = { namespace: NS, query_id: search.query_id, budget: { memory_tokens: 768 } }
    expect((await post('/v1/context:build', request, 'colleague')).status).toBe(404)
    const source = await post('/v1/context:build', request)
    expect(source.status).toBe(200)
    const packed: unknown = await source.json()
    expect(packed).not.toHaveProperty('retrieved_ids')
    expect(packed).not.toHaveProperty('exposure_receipt.retrieved_ids')
    expect(packed).toMatchObject({
      source_observation_ids: [observation.observation_id],
      presented_source_spans: [{
        observation_id: observation.observation_id, start: 0, end: codePointLength(TEXT),
        source_content_hash: observation.content_sha256,
      }],
    })
    expect(packed).toHaveProperty('rendered_text', expect.stringContaining(TEXT))
    const forwarded = vi.spyOn(pipeline, 'search')
    const fact = await post('/v1/context:build', { namespace: NS, retrieval: factResult, budget: { memory_tokens: 768 } })
    expect(fact.status).toBe(200)
    expect(forwarded.mock.calls[0]?.[2]?.evidenceMode).toBe('fact')
    expect(forwarded.mock.calls[0]?.[1]).toMatchObject({
      retrieval_mode: 'bm25_only', disable_reranker: true, navigate_sources: false,
    })
    expect(forwarded.mock.calls[0]?.[2]?.referenceTime).toBeInstanceOf(Date)
    expect(await fact.json()).toMatchObject({ rendered_text: '', source_observation_ids: [], presented_source_spans: [] })
    const malformed = await post('/v1/memory:search', { namespace: NS, query: 'spectra', evidence_mode: 'anything' })
    expect(malformed.status).toBe(422)
  })

  it('reads current session state separately from historical evidence', async () => {
    const { get, post } = await start()
    const path = `/v1/working-state?namespace=${encodeURIComponent(NS)}&session_id=s1`
    expect(await (await get(path)).json()).toEqual({ working_state: null })
    const receipt = await post('/v1/observations', {
      idempotency_key: 'goal', namespace: NS, session_id: 's1',
      source_id: 'session', source_event_id: 'goal', speaker_role: 'user', speaker_id: 'rin',
      event_time: '2026-12-06T00:00:00Z', content: TEXT, metadata: { goal: TEXT },
    })
    expect(receipt.status).toBe(202)
    expect(await (await get(path)).json()).toMatchObject({ working_state: { active_goal: TEXT, session_id: 's1' } })
    expect((await get(path, 'empty')).status).toBe(403)
    expect((await get(`/v1/working-state?namespace=${encodeURIComponent(NS)}`)).status).toBe(422)
    const earlier = '2026-01-01T00:00:00.000Z'
    const search = await post('/v1/memory:search', { namespace: NS, query: 'spectra', recorded_time_cutoff: earlier })
    const query: unknown = await search.json()
    if (typeof query !== 'object' || query === null || !('query_id' in query)) throw new Error('Expected an issued query')
    const pack = await post('/v1/context:build', {
      namespace: NS, query_id: query.query_id, session_id: 's1', budget: { memory_tokens: 2000 },
    })
    expect(pack.status).toBe(200)
    const result: unknown = await pack.json()
    expect(result).toMatchObject({ recorded_time_cutoff: earlier, reader_presented_ids: [] })
    expect(result).not.toHaveProperty('working_state_summary')
  })

  it('persists neutral propositions and required evidence while keeping deferred actions out of embedding and storage', async () => {
    const { models, post } = await start()
    const ingested = await post('/v1/observations', {
      idempotency_key: 'study',
      namespace: NS,
      session_id: 'session_study',
      source_id: 'chat',
      source_event_id: 'study_1',
      event_time: '2026-12-05T10:00:00Z',
      speaker_id: 'rin',
      speaker_role: 'user',
      content: TEXT,
    })
    expect(ingested.status).toBe(202)
    const receipt = await ingestIdentity(ingested)
    const embed = vi.spyOn(models, 'embed')
    const action = proposal(receipt.observation_id, receipt.content_sha256)
    const deferred = {
      ...action,
      kind: 'defer',
      reason_code: 'insufficient_evidence',
      source_refs: [],
      relation_to_prior: 'unknown',
      valid_from: '2026-12-05T10:00:00-05:00',
    }
    const response = await post('/v1/facts:propose', { namespace: NS, actions: [action, deferred] })
    expect(response.status).toBe(200)
    const body: unknown = await response.json()
    expect(body).toMatchObject({
      protocol: 'inductive',
      noop_count: 0,
      committed_facts: [{
        polarity: 'neutral',
        value: null,
        source_refs: [{ observation_id: receipt.observation_id, required_for_derivation: true }],
      }],
      deferred_actions: [{ action: { ...deferred, valid_from: '2026-12-05T15:00:00.000Z' } }],
    })
    if (typeof body !== 'object' || body === null) throw new Error('Expected a proposal receipt')
    expect(Object.keys(body).sort()).toEqual(['committed_facts', 'deferred_actions', 'noop_count', 'protocol'])
    expect(embed).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid correction fields instead of substituting correction semantics', async () => {
    const { pipeline, post } = await start()
    const called = vi.spyOn(pipeline, 'correctMemory')
    const request = {
      namespace: NS,
      target_fact_id: 'fact_fixture',
      corrected_statement: TEXT,
      source_observation_ids: ['obs_fixture'],
    }
    for (const [field, value] of [['change_type', 'replace'], ['corrected_polarity', 'mixed'], ['expected_revision', -1]] as const) {
      const response = await post('/v1/memories:correct', { ...request, [field]: value })
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({ code: 'VALIDATION_FAILED', details: { field } })
    }
    expect(called).not.toHaveBeenCalled()
  })

  it('only returns jobs from readable namespaces', async () => {
    const { storage, getJob } = await start()
    const job = await storage.enqueueJob({
      tenant_id: AUTH.reader.tenant_id,
      job_type: 'segment',
      idempotency_key: 'private-segment',
      payload: { namespace: NS, session_id: 's_private' },
      status: 'pending',
      available_at: '2026-12-05T10:00:00Z',
    })
    const readable = await getJob(job.job_id, 'reader')
    expect(readable.status).toBe(200)
    expect(await readable.json()).toMatchObject({ job_id: job.job_id, payload: job.payload })

    for (const actor of ['writer', 'empty', 'otherTenant'] as const) {
      const response = await getJob(job.job_id, actor)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' })
    }
  })

  it('commits feedback only for an authorized exposure', async () => {
    const { storage, post } = await start()
    const tenant_id = AUTH.reader.tenant_id
    const now_iso = '2026-12-05T10:00:00.000Z'
    const query_id = 'query_fixture'
    const context_pack_id = 'context_fixture'
    for (const [namespace, context] of [[NS, context_pack_id], [OTHER_NS, 'context_shed']] as const) {
      await storage.getScopeState(tenant_id, namespace)
      await storage.finalizeReadLinearization({
        tenant_id,
        namespaces: [namespace],
        query_id,
        context_pack_id: context,
        reader: {
          principal_id: (namespace === NS ? AUTH.reader : AUTH.both).principal_id,
          actor_type: 'user',
          namespace,
        },
        retrieved_ids: [],
        presented_ids: [],
        now_iso,
      })
    }
    const event = {
      tenant_id,
      namespace: NS,
      feedback_event_id: 'feedback_fixture',
      task_run_id: 'task_fixture',
      query_id,
      context_pack_id,
      model_version: 'test-model',
      task_outcome: 'unknown',
      feedback_source: 'user_explicit',
      observed_at: now_iso,
      items: [],
    }
    const incompatibleTenant = await post('/v1/feedback', event, 'otherTenant')
    expect(incompatibleTenant.status).toBe(403)
    expect(await incompatibleTenant.json()).toMatchObject({ code: 'TENANT_MISMATCH' })
    const writeOnly = await post('/v1/feedback', event, 'writer')
    expect(writeOnly.status).toBe(403)
    expect(await writeOnly.json()).toMatchObject({ code: 'FORBIDDEN_SCOPE' })
    const otherReader = await post('/v1/feedback', event, 'colleague')
    expect(otherReader.status).toBe(404)
    const wrongReceipt = await post('/v1/feedback', { ...event, namespace: OTHER_NS }, 'both')
    expect(wrongReceipt.status).toBe(404)
    const unknownItem = await post('/v1/feedback', { ...event, items: [{ memory_version_id: 'not_in_receipt', presented: true }] })
    expect(unknownItem.status).toBe(422)

    const committed = await post('/v1/feedback', event)
    expect(committed.status).toBe(200)
    expect(await committed.json()).toMatchObject({ duplicate: false })
    const conflictingRevision = await post('/v1/feedback', {
      ...event,
      revision: 2,
      namespace: OTHER_NS,
      context_pack_id: 'context_shed',
    }, 'both')
    expect(conflictingRevision.status).toBe(409)
    const repeated = await post('/v1/feedback', event)
    expect(repeated.status).toBe(200)
    expect(await repeated.json()).toMatchObject({ duplicate: true })
  })
})
