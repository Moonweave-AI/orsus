/** Reader feedback transactions against SQLite and PostgreSQL stores. */
import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { createMemoryHttpServer } from '../src/api/server.ts'
import type { FeedbackItemVector, QualifiedNamespace } from '../src/types.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const primary: QualifiedNamespace = 'project:feedback-reader'
const secondary: QualifiedNamespace = 'project:feedback-evidence'
const clock = new Date('2026-10-22T03:00:00Z')

it.each(['SQLite', 'PostgreSQL'] as const)('projects and revises exact reader feedback on %s', async (backend) => {
  const engine = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  if (engine !== undefined) onTestFinished(() => engine.close())
  const backendStorage = engine === undefined ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : new PgStorageAdapter(engine)
  if (engine === undefined && 'close' in backendStorage) onTestFinished(() => { backendStorage.close() })
  const { pipeline, storage } = createTestPipeline({
    storage: backendStorage,
    now: () => clock,
    modelOptions: { failEmbedWithZero: true },
  })
  const tenant = `feedback_${randomUUID()}`
  const principal = makePrincipal(tenant, [primary, secondary], { actorType: 'verifier', isTrustedVerifier: true })
  const seed = async (namespace: QualifiedNamespace, statement: string) => {
    const source = await pipeline.ingest(principal, {
      namespace, idempotency_key: statement, source_event_id: statement, source_id: 'chat', session_id: 'feedback',
      speaker_id: 'kai', speaker_role: 'user', content: statement, event_time: clock.toISOString(),
    })
    const { committed_facts: [fact] } = await pipeline.proposeFacts(principal, { namespace, actions: [{
      kind: 'new', target_fact_id: null, relation_to_prior: 'independent', time_precision: 'instant', time_basis: 'event_timestamp',
      proposition: {
        subject_id: 'kai', predicate: 'logged', value: statement, statement,
        polarity: 'positive', modality: 'asserted', cardinality: 'single', epistemic_kind: 'reported_fact', qualifiers: {}, category: 'test',
      },
      valid_from: clock.toISOString(), valid_to: null, uncertainty: 'low', reason_code: 'new_evidence', brief_justification: 'Fixture evidence',
      source_refs: [{ observation_id: source.observation_id, start: 0, end: statement.length, source_content_hash: source.content_sha256 }],
    }] })
    if (fact === undefined) throw new Error('Fixture fact did not commit')
    return { id: fact.fact_id, version: `F:${fact.fact_id}:v${String(fact.revision)}` }
  }
  const visible = await seed(secondary, 'Deploy uses port 8443')
  const hidden = await seed(primary, 'Office coffee is Arabica')
  const reader = { principal_id: principal.principal_id, actor_type: principal.actor_type, namespace: primary }
  const queryId = 'query'
  const contextPackId = 'pack'
  await storage.finalizeReadLinearization({
    tenant_id: tenant, namespaces: [primary, secondary], query_id: queryId, context_pack_id: contextPackId, reader,
    retrieved_ids: [visible.version, hidden.version], presented_ids: [visible.version, hidden.version],
    resolve_reader_presented_ids: () => [visible.version],
    now_iso: clock.toISOString(),
  })
  const server = createMemoryHttpServer({ pipeline, authenticate: () => principal })
  onTestFinished(() => server.close())
  const { url } = await server.listen(0)
  const rewardItem: FeedbackItemVector = {
    memory_version_id: visible.version, relevance: 1, presented: true, utilized: true, factual_validity: 'supported',
    attributed_reward: 1, attribution_method: 'tool_outcome', evidence_refs: ['independent-check'], fsrs_probe_rating: 3,
  }
  const post = async (revision: number, item: FeedbackItemVector, claimHidden = false) => {
    const response = await fetch(`${url}/v1/feedback`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenant_id: tenant, namespace: primary, query_id: queryId, context_pack_id: contextPackId,
        feedback_event_id: 'feedback', revision, task_run_id: 'task', task_family: 'deployment', environment_version: 'v1',
        model_version: 'fixture', task_outcome: revision === 1 ? 'success' : 'failure', feedback_source: 'environment_verifier',
        items: [item, { ...rewardItem, memory_version_id: hidden.version, presented: claimHidden, utilized: claimHidden }],
        observed_at: clock.toISOString(),
      }),
    })
    const body: unknown = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(claimHidden ? 422 : 200)
    return body
  }
  const utility = (id: string) => storage.getMemoryUtility(tenant, id, 'deployment', 'v1')
  await post(1, rewardItem, true)
  expect(await utility(visible.id)).toBeNull()
  expect(await post(1, rewardItem)).toMatchObject({ duplicate: false })
  expect(await post(1, rewardItem)).toMatchObject({ duplicate: true })
  expect(await utility(visible.id)).toMatchObject({ feedback_count: 1, utility_estimate: 1 })
  expect(await utility(hidden.id)).toBeNull()
  expect((await storage.listReviewHistory(tenant, visible.id)).filter(review => !review.superseded)).toMatchObject([{ rating: 3 }])
  expect(await storage.listReviewHistory(tenant, hidden.id)).toEqual([])
  expect(await post(2, { ...rewardItem, attributed_reward: null, fsrs_probe_rating: 1 })).toMatchObject({ duplicate: false })
  expect(await utility(visible.id)).toBeNull()
  expect((await storage.listReviewHistory(tenant, visible.id)).filter(review => !review.superseded)).toMatchObject([{ rating: 1 }])
  const settledVersion = (await pipeline.getMemoryHistory(principal, secondary, visible.id)).versions.at(-1)
  if (settledVersion === undefined || !('fact_id' in settledVersion)) throw new Error('Fixture fact history is missing')
  expect(settledVersion.epistemic_status).toBe('supported')
})
