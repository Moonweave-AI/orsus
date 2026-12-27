/**
 * Embedded SQLite integration test for MM-2 automatic retain lifecycle flushing (zero API keys):
 * proves a fact mentioned in turn N of Session A is automatically flushed into durable bitemporal
 * memory on Session close or idle and is immediately recallable in a brand-new Session B.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, formatCompiledMemoryPrompt } from '@moonweaveai/orsus-experimental-memory'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { SessionId, SessionStore } from '@moonweaveai/orsus-session'
import { createMemoryMathAdapter } from '../src/adapters/math-adapter.ts'
import { DEFAULT_EMBEDDING_SPACE_ID } from '../src/config.ts'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { createStubModelPort, makePrincipal, modelFixtureRows } from './helpers.ts'

const activeContexts = new Set<Context>()

afterEach(async () => {
  for (const ctx of [...activeContexts].reverse()) await ctx.fiber.dispose()
  activeContexts.clear()
})

function createDeterministicWriterModelPort(): MemoryModelPort {
  return createStubModelPort({
    customJsonHandler(input) {
      if (input.task_type === 'extract_window') {
        const units = modelFixtureRows(input, 'units')
        const assertions: {
          readonly statement: string
          readonly valid_from: string
          readonly valid_to: null
          readonly relations: readonly { readonly source: string; readonly relation: string; readonly target: string }[]
          readonly unit_indices: readonly number[]
        }[] = []
        const episodes: {
          readonly narrative_text: string
          readonly valid_from: string
          readonly valid_to: null
          readonly unit_indices: readonly number[]
        }[] = []
        units.forEach((unit, idx) => {
          const text = typeof unit['text'] === 'string' ? unit['text'] : ''
          const eventTime = typeof unit['event_time'] === 'string' ? unit['event_time'] : '2026-11-15T12:00:00.000Z'
          if (text.includes('deployment freeze window')) {
            episodes.push({
              narrative_text: 'User stated the weekly deployment freeze schedule.',
              valid_from: eventTime,
              valid_to: null,
              unit_indices: [idx],
            })
            assertions.push({
              statement: 'The deployment freeze window is Thursdays at 16:00 UTC.',
              valid_from: eventTime,
              valid_to: null,
              relations: [{ source: 'deployment freeze window', relation: 'scheduled_at', target: 'Thursday 16:00 UTC' }],
              unit_indices: [idx],
            })
          }
          if (text.includes('staging database maintenance')) {
            episodes.push({
              narrative_text: 'User stated the staging database maintenance window.',
              valid_from: eventTime,
              valid_to: null,
              unit_indices: [idx],
            })
            assertions.push({
              statement: 'Staging database maintenance runs on Sundays at 03:00 UTC.',
              valid_from: eventTime,
              valid_to: null,
              relations: [{ source: 'staging database', relation: 'maintenance_window', target: 'Sunday 03:00 UTC' }],
              unit_indices: [idx],
            })
          }
        })
        return { episodes, assertions }
      }
      if (input.task_type === 'reconcile_state') {
        const candidates = modelFixtureRows(input, 'candidates')
        return {
          decisions: candidates.map(cand => ({
            assertion_index: typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0,
            op: 'ADD',
            target_fact_ids: [],
            refined_statement: null,
            effective_at: null,
          })),
        }
      }
      return undefined
    },
  })
}

async function waitForCondition(predicate: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Condition did not become true within ${String(timeoutMs)}ms`)
}

async function mountEmbeddedLifecycleFixture(options: {
  readonly idleFlushMs: number
  readonly flushDeadlineMs: number
  /** Fills the storage before the plugin starts, as an earlier process would. */
  readonly before?: (pipeline: MemoryPipeline) => Promise<void>
}) {
  const ctx = new Context()
  activeContexts.add(ctx)
  await ctx.plugin(SessionStore)
  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  await storage.registerEmbeddingSpace({
    tenant_id: 'default',
    embedding_space_id: DEFAULT_EMBEDDING_SPACE_ID,
    model_id: 'Qwen/Qwen3-Embedding-0.6B',
    model_revision: 'pinned-test-rev-001',
    tokenizer_revision: 'pinned-test-rev-001',
    dimensions: 1024,
    pooling: 'last_valid_token',
    normalize: true,
    query_template_version: 'memory-query-v1',
    document_template_version: 'none',
    status: 'active',
    created_at: '2026-11-15T00:00:00.000Z',
  })
  const pipeline = new MemoryPipeline({
    storage,
    models: createDeterministicWriterModelPort(),
    math: createMemoryMathAdapter(),
    config: {
      retain: {
        idle_flush_ms: options.idleFlushMs,
        flush_deadline_ms: options.flushDeadlineMs,
      },
      recall: {
        max_gap_rounds: 0,
      },
    },
  })
  await options.before?.(pipeline)
  applyMemoryPipelineBridge(ctx, {
    pipeline,
    tenantId: 'default',
    storageMode: 'embedded',
    embeddedPath: ':memory:',
    onDispose: () => { storage.close() },
  })
  return { ctx, pipeline }
}

function openSession(ctx: Context, id: SessionId) {
  const session = ctx.sessions.prepare(id)
  const close = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  return { session, close }
}

describe('MM-2 embedded retain lifecycle integration (Session A -> flush -> Session B recall)', () => {
  it('flushes Session A automatically on Session close so a brand-new Session B recalls the derived fact', async () => {
    const { ctx, pipeline } = await mountEmbeddedLifecycleFixture({ idleFlushMs: 60_000, flushDeadlineMs: 10_000 })
    const resident = ResidentId('alice')
    const namespace = `agent_private:${resident}` as const
    const principal = makePrincipal('default', [namespace])

    // Turn N in Session A records an observation without calling flushSession manually.
    const { session: sessionA, close: closeSessionA } = openSession(ctx, SessionId('session-a-close'))
    sessionA.append('turn/start', { turn: 1 })
    await pipeline.ingest(principal, {
      idempotency_key: 'session-a-turn-1',
      namespace,
      session_id: sessionA.id,
      source_id: 'chat',
      source_event_id: 'turn-1',
      event_time: '2026-11-15T12:00:00.000Z',
      speaker_id: 'owner',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Our deployment freeze window is Thursdays at 16:00 UTC.',
    })
    sessionA.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Fact is not derived yet while idle window (60s) has not elapsed and Session A is still open.
    const beforeClose = await ctx.memoryEngine!.queryFactsAsOf(resident, {
      validAt: '2026-11-16T00:00:00.000Z',
      query: 'deployment freeze window',
    })
    expect(beforeClose.facts).toHaveLength(0)

    // Closing Session A triggers automatic non-blocking retain flush.
    closeSessionA()

    // Open brand-new Session B and wait for the flushed fact to become recallable.
    const sessionB = ctx.sessions.create(SessionId('session-b-close'))
    expect(sessionB.id).not.toBe(sessionA.id)

    await waitForCondition(async () => {
      const asOf = await ctx.memoryEngine!.queryFactsAsOf(resident, {
        validAt: '2026-11-16T00:00:00.000Z',
        query: 'deployment freeze window',
      })
      return asOf.facts.some(fact => fact.statement.includes('Thursdays at 16:00 UTC'))
    })

    const recalled = await ctx.memoryEngine!.searchWithEvidenceGaps(resident, {
      query: 'When is the deployment freeze window?',
      scopes: [{ layer: 'agent', id: resident }],
    })
    expect(recalled.renderedContext).toContain('deployment freeze window')
    expect(recalled.candidates.some(c => c.objectKind === 'fact' && c.text.includes('Thursdays at 16:00 UTC'))).toBe(true)

    const doctor = await ctx.memoryEngine!.runDoctor!()
    expect(doctor.status).toBe('ready')
    expect(doctor.retainFlush).toMatchObject({ ready: true, degraded: false })
  })

  it('continues after a restart with the turns a closed process saved, and leaves indexed workspace pages alone', async () => {
    const resident = ResidentId('erin')
    const namespace = `agent_private:${resident}` as const
    const { ctx, pipeline } = await mountEmbeddedLifecycleFixture({
      idleFlushMs: 60,
      flushDeadlineMs: 10_000,
      before: async (earlier) => {
        for (const [sessionId, sourceId] of [['closed-chat', 'orsus-session'], ['orsus-workspace:s1', 'orsus-workspace']] as const) {
          await earlier.ingest(makePrincipal('default', [namespace]), {
            idempotency_key: sessionId, namespace, session_id: sessionId, source_id: sourceId, source_event_id: 'turn-1',
            event_time: '2026-11-15T12:00:00.000Z', speaker_id: 'owner', speaker_role: 'user', source_kind: 'direct_statement',
            content: 'Our deployment freeze window is Thursdays at 16:00 UTC.',
          })
        }
      },
    })
    await waitForCondition(async () => (await ctx.memoryEngine!.queryFactsAsOf(resident, {
      validAt: '2026-11-16T00:00:00.000Z', query: 'deployment freeze window',
    })).facts.length > 0)
    expect(await pipeline.storage.pendingRetainSessions('default', [namespace], ['closed-chat', 'orsus-workspace:s1']))
      .toEqual([{ namespace, sessionId: 'orsus-workspace:s1' }])
  })

  it('flushes Session A automatically after idleFlushMs so Session B recalls the derived fact while Session A stays open', async () => {
    const { ctx, pipeline } = await mountEmbeddedLifecycleFixture({ idleFlushMs: 60, flushDeadlineMs: 10_000 })
    const resident = ResidentId('bob')
    const namespace = `agent_private:${resident}` as const
    const principal = makePrincipal('default', [namespace])

    const sessionA = ctx.sessions.create(SessionId('session-a-idle'))
    sessionA.append('turn/start', { turn: 1 })
    await pipeline.ingest(principal, {
      idempotency_key: 'session-a-idle-turn-1',
      namespace,
      session_id: sessionA.id,
      source_id: 'chat',
      source_event_id: 'turn-1',
      event_time: '2026-11-15T12:00:00.000Z',
      speaker_id: 'owner',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Our staging database maintenance runs on Sundays at 03:00 UTC.',
    })
    sessionA.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Session A remains open; after idleFlushMs elapses, automatic flush extracts the fact for Session B.
    const sessionB = ctx.sessions.create(SessionId('session-b-idle'))
    expect(sessionB.id).not.toBe(sessionA.id)

    await waitForCondition(async () => {
      const asOf = await ctx.memoryEngine!.queryFactsAsOf(resident, {
        validAt: '2026-11-16T00:00:00.000Z',
        query: 'staging database maintenance',
      })
      return asOf.facts.some(fact => fact.statement.includes('Sundays at 03:00 UTC'))
    })

    expect(ctx.sessions.get(sessionA.id)).toBeDefined()
    const doctor = await ctx.memoryEngine!.runDoctor!()
    expect(doctor.retainFlush).toMatchObject({ ready: true, degraded: false })
  })

  it('derives a fact from a published conversation turn in the owner global scope and recalls it in a new Session', async () => {
    const { ctx, pipeline } = await mountEmbeddedLifecycleFixture({ idleFlushMs: 60, flushDeadlineMs: 10_000 })
    const sessionA = ctx.sessions.create(SessionId('conversation-a'))
    sessionA.append('turn/start', { turn: 1 })
    sessionA.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await ctx.memory.retainConversationTurn?.({ layer: 'global', id: 'default' }, sessionA.id, [
      { seq: 2, speaker: 'human', speakerIdentityKind: 'role', role: 'user', at: new Date('2026-11-15T12:00:00.000Z'), text: 'Our deployment freeze window is Thursdays at 16:00 UTC.' },
      { seq: 3, speaker: 'resident', role: 'assistant', at: new Date('2026-11-15T12:00:01.000Z'), text: 'Noted.' },
    ])

    const stored = await pipeline.storage.listSessionObservations('default', 'user:default', sessionA.id, 1, 5)
    expect(stored.map(row => [row.speaker_role, row.content])).toEqual([
      ['user', 'Our deployment freeze window is Thursdays at 16:00 UTC.'],
      ['assistant', 'Noted.'],
    ])

    await waitForCondition(async () => {
      const bundle = await ctx.memory.compileLayered({ sessionId: 'conversation-b', query: 'When is the deployment freeze window?' })
      return formatCompiledMemoryPrompt(bundle).includes('Thursdays at 16:00 UTC')
    })
  })

  it('stores a retried resident-scoped conversation source once under the resident identity', async () => {
    const { ctx, pipeline } = await mountEmbeddedLifecycleFixture({ idleFlushMs: 0, flushDeadlineMs: 10_000 })
    const session = SessionId('resident-conversation')
    const resident = ResidentId('org-agent')
    const scope = { layer: 'agent', id: resident } as const
    const sources = [{
      seq: 2, speaker: 'resident', role: 'assistant', at: new Date('2026-11-15T12:00:00.000Z'), text: 'The checklist is ready.',
    }] as const

    await ctx.memory.retainConversationTurn?.(scope, session, sources)
    await ctx.memory.retainConversationTurn?.(scope, session, sources)

    const rows = await pipeline.storage.listSessionObservations('default', 'agent_private:org-agent', session, 1, 5)
    expect(rows).toMatchObject([{
      speaker_id: resident, source_id: 'orsus-session', source_event_id: JSON.stringify([session, 2]),
      original_source_id: `orsus-session:${JSON.stringify([session, 2])}`,
    }])
    await expect(pipeline.storage.listSessionObservations('default', 'user:default', session, 1, 5)).resolves.toEqual([])
  })
})
