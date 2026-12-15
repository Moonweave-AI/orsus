import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const tenant = 'working-state'
const namespace = 'project:working-state'
const session = 'active'
const principal = makePrincipal(tenant, [namespace])
const base = {
  namespace,
  session_id: session,
  source_id: 'chat',
  speaker_role: 'user',
  speaker_id: 'Mara',
} as const

it('reduces state across database connections and removes revoked source fields', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-working-state-'))
  const dbPath = join(directory, 'memory.db')
  const storage = createEmbeddedMemoryStorage({ dbPath })
  const otherConnection = createEmbeddedMemoryStorage({ dbPath })
  onTestFinished(async () => {
    storage.close()
    otherConnection.close()
    await rm(directory, { recursive: true })
  })
  const first = createTestPipeline({ storage }).pipeline
  const second = createTestPipeline({ storage: otherConnection }).pipeline

  const chatter = {
    ...base,
    source_event_id: 'chatter',
    idempotency_key: 'chatter',
    content: 'Ordinary conversational punctuation?',
  }
  await first.ingest(principal, chatter)
  expect(await second.getWorkingState(principal, namespace, session)).toMatchObject({
    active_goal: null,
    unresolved_questions: [],
  })
  const goal = {
    ...base,
    source_event_id: 'goal',
    idempotency_key: 'goal',
    content: 'Project note',
    metadata: { goal: 'File the receipts', mandatory_constraint: true },
  }
  const question = {
    ...base,
    source_event_id: 'question',
    idempotency_key: 'question',
    content: 'Follow-up',
    metadata: { question: 'Who signed the receipt' },
  }
  const [goalReceipt, questionReceipt] = await Promise.all([
    first.ingest(principal, goal),
    second.ingest(principal, question),
  ])
  const state = await first.getWorkingState(principal, namespace, session)
  expect(state?.recent_observations.map(observation => observation.sequence)).toEqual([1, 2, 3])
  expect(state).toMatchObject({
    active_goal: 'File the receipts',
    constraints: [{ observation_id: goalReceipt.observation_id }],
    unresolved_questions: ['Who signed the receipt'],
    version: 3,
  })
  const retry = await second.ingest(principal, goal)
  expect(retry).toMatchObject({ dedup_hit: true, working_state_version: 3 })

  const call = await first.ingest(principal, {
    ...base,
    source_event_id: 'tool-call',
    idempotency_key: 'tool-call',
    speaker_role: 'assistant',
    tool_call_id: 'send',
    tool_phase: 'call',
    content: 'File the receipt',
  })
  const result = await second.ingest(principal, {
    ...base,
    source_event_id: 'tool-result',
    idempotency_key: 'tool-result',
    speaker_role: 'tool',
    tool_call_id: 'send',
    tool_phase: 'result',
    content: 'Filed',
  })
  expect((await first.getWorkingState(principal, namespace, session))?.pending_actions).toMatchObject([
    { observation_id: call.observation_id, result_observation_id: result.observation_id, status: 'completed' },
  ])

  await storage.executeDeletionClosure({
    tenant_id: tenant,
    namespace,
    request_id: 'revoke-working-state-sources',
    observation_ids: [goalReceipt.observation_id, questionReceipt.observation_id, result.observation_id],
    episode_ids: [],
    fact_ids: [],
    delete_entire_namespace: false,
    now_iso: '2026-06-05T12:00:00.000Z',
  })
  const cleaned = await second.getWorkingState(principal, namespace, session)
  expect(cleaned).toMatchObject({
    active_goal: null,
    constraints: [],
    unresolved_questions: [],
    pending_actions: [{ status: 'pending', observation_id: call.observation_id }],
  })
  expect(cleaned?.recent_observations.map(observation => observation.sequence)).toEqual([1, 4])
})
