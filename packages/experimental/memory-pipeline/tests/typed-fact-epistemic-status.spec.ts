/** Carry the stored assessment of an exact fact revision through the reader and citation verifier. */
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMemoryHttpServer } from '../src/api/server.ts'
import type { EpistemicKind } from '../src/types.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

const namespace = 'project:filing-room'
const tenant = 'typed-fact-assessment'
const first = '2026-06-01T00:00:00.000Z'
const second = '2026-06-02T00:00:00.000Z'
const third = '2026-06-03T00:00:00.000Z'

it('preserves disputed and hypothetical assessments without relabelling literal sources', async () => {
  const store = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  onTestFinished(() => { store.close() })
  const principal = makePrincipal(tenant, [namespace])
  const judged: { prompt: string; evidence: readonly Record<string, unknown>[] }[] = []
  let clock = first
  const { pipeline } = createTestPipeline({
    storage: store,
    now: () => new Date(clock),
    modelOptions: {
      customJsonHandler(input) {
        if (input.task_type !== 'answer_citations') return {}
        judged.push({ prompt: input.prompt_version, evidence: modelFixtureRows(input, 'evidence') })
        return { verdicts: ['neutral'] }
      },
    },
  })
  async function publish(
    id: string, predicate: string, value: string, content: string, kind: EpistemicKind, disputed?: true,
  ) {
    const observed = await pipeline.ingest(principal, {
      namespace, session_id: 'sorting-log', source_id: 'notebook', source_event_id: id, idempotency_key: id,
      event_time: clock, speaker_id: 'Mae', speaker_role: 'user', content,
    })
    const [fact] = await store.commitConsolidation({
      tenant_id: tenant, namespace, episode_id: null, pipeline_version: 'fixture',
      expected_scope_epoch: 0, source_observation_ids: [observed.observation_id], now_iso: clock,
      actions: [{
        slot_key: predicate, proposition_key: value, independent_families: [], model_run_id: null,
        action: {
          kind: 'new', target_fact_id: null, valid_from: clock, valid_to: null,
          time_precision: 'instant', time_basis: 'event_timestamp',
          relation_to_prior: 'independent', reason_code: 'new_evidence', uncertainty: 'low',
          brief_justification: 'Filing log report',
          ...(disputed === true ? { on_conflict: 'record_disputed' as const } : {}),
          proposition: {
            subject_id: 'envelope', predicate, value, statement: content, polarity: 'positive',
            modality: 'asserted', qualifiers: {}, category: 'filing', cardinality: 'single', epistemic_kind: kind,
          },
          source_refs: [{
            observation_id: observed.observation_id, start: 0, end: Array.from(content).length,
            source_content_hash: observed.content_sha256,
          }],
        },
      }],
    })
    if (fact === undefined) throw new Error('Missing committed fact')
    return fact
  }

  const supported = await publish('cabinet', 'location', 'cabinet', 'The blue envelope is in the cabinet.', 'reported_fact')
  clock = second
  const disputed = await publish('shelf', 'location', 'shelf', 'The blue envelope is on the shelf.', 'reported_fact', true)
  clock = third
  const hypothesisText = 'The wax seal might be green.'
  const hypothesis = await publish('wax', 'wax color', 'green', hypothesisText, 'inference')
  expect([supported.epistemic_status, disputed.epistemic_status, hypothesis.epistemic_status])
    .toEqual(['supported', 'disputed', 'hypothesis'])

  const request = {
    namespace, query: 'envelope', retrieval_mode: 'bm25_only', disable_reranker: true, graph_expansion: false,
  } as const
  const budget = { memory_tokens: 2048 }
  const packFor = async (
    query: Omit<typeof request, 'query'> & { readonly query: string; readonly recorded_time_cutoff?: string },
    evidenceMode: 'source' | 'fact',
  ) => pipeline.buildContext(principal, {
    namespace, retrieval: await pipeline.search(principal, query, { evidenceMode }), budget,
  })

  const historical = await packFor({ ...request, recorded_time_cutoff: first }, 'fact')
  expect(historical.facts.map(fact => [fact.object_id, fact.epistemic_status])).toEqual([[supported.fact_id, 'supported']])
  const typed = await packFor(request, 'fact')
  const item = typed.facts.find(fact => fact.object_id === disputed.fact_id)
  if (item === undefined) throw new Error('Expected the disputed projection')
  expect(item.epistemic_status).toBe('disputed')
  expect(typed.rendered_untrusted_section).toContain(`[${item.ref}] epistemic_status=disputed`)
  const verify = (context_pack: typeof typed) => pipeline.verifyAnswer(principal, {
    namespace, context_pack, claims: [{ statement: disputed.statement, cited_refs: [item.ref] }],
  })
  const verdict = await verify(typed)
  expect(verdict).toMatchObject({ overall_verdict: 'unsupported', claims: [{ missing_or_revoked_refs: [] }] })
  expect(judged).toMatchObject([{
    prompt: 'answer_citations.v2', evidence: [{ ref: item.ref, epistemic_status: 'disputed', text: disputed.statement }],
  }])
  await expect(verify({
    ...typed, facts: typed.facts.map(fact => fact.ref === item.ref ? { ...fact, epistemic_status: 'supported' } : fact),
  })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(verify({
    ...typed,
    rendered_untrusted_section: typed.rendered_untrusted_section.replace('epistemic_status=disputed', 'epistemic_status=supported'),
  })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(judged).toHaveLength(1)

  const hypotheses = await packFor({ ...request, query: 'wax seal' }, 'fact')
  expect(hypotheses.facts.find(fact => fact.object_id === hypothesis.fact_id)?.epistemic_status).toBe('hypothesis')
  const raw = await packFor({ ...request, query: 'wax seal' }, 'source')
  const original = raw.raw_evidence.find(evidence => evidence.text === hypothesisText)
  expect(original?.speaker_id).toBe('Mae')
  expect(original).not.toHaveProperty('epistemic_status')
  expect(raw.rendered_untrusted_section).toContain(hypothesisText)
  expect(raw.rendered_untrusted_section).not.toContain('epistemic_status')
  expect(raw.presented_source_spans?.find(span => span.ref === original?.ref)?.offset_unit).toBe('unicode_code_point')

  const server = createMemoryHttpServer({ pipeline, authenticate: () => principal })
  onTestFinished(() => server.close())
  const { url } = await server.listen(0, '127.0.0.1')
  const post = (path: string, body: Record<string, unknown>) => fetch(url + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const search = await post('/v1/memory:search', { ...request, evidence_mode: 'fact' })
  expect(search.status).toBe(200)
  const result: unknown = await search.json()
  if (typeof result !== 'object' || result === null || !('query_id' in result) || typeof result.query_id !== 'string') {
    throw new Error('Missing HTTP search identity')
  }
  const response = await post('/v1/context:build', { namespace, query_id: result.query_id, budget })
  expect(response.status).toBe(200)
  const responsePack: unknown = await response.json()
  if (typeof responsePack !== 'object' || responsePack === null || !('facts' in responsePack) || !Array.isArray(responsePack.facts)) {
    throw new Error('Missing HTTP fact projection')
  }
  expect(responsePack.facts).toContainEqual(expect.objectContaining({ ref: item.ref, epistemic_status: 'disputed' }))
})
