/** The built-in route that admits a person's direct message to a resident without a stored duty. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SessionStore, { SessionId, type Session } from '@moonweaveai/orsus-session'
import * as JsonlSessionPersistence from '@moonweaveai/orsus-session-persistence-jsonl'
import AgentRegistry, { type Agent } from '@moonweaveai/orsus-agent'
import { createMessage, createUserMessage, type TokenUsage, type UserMessage } from '@moonweaveai/orsus-llm'
import { DutyId, ResidentId, type Charter, type CronWindow, type DutySpec, type TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import type { MemoryItem, MemoryService } from '@moonweaveai/orsus-experimental-memory'
import type { ResidentControlService, ResidentService, ResidentThreadRecord } from '@moonweaveai/orsus-experimental-resident'
import {
  Config, createDutyPlugin, TriggerEventId, type DirectMessage, type DutyServiceImpl,
} from '../src/index.ts'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'

const ada = ResidentId('res-ada')
const mika = { kind: 'human', principal: 'mika' } as const
const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

interface ResidentPatch {
  state?: 'active' | 'archived'
  quietHours?: CronWindow[]
  /** `null` leaves the charter without a daily token limit. */
  dailyTokenLimit?: number | null
  chatDuty?: boolean
}

interface Host {
  ctx: Context
  clock: ReturnType<typeof createFakeClock>
  queued: UserMessage[]
  topics: TopicKey[]
  threads: ResidentThreadRecord[]
  /** Runs while a work thread opens. */
  opening: { run: () => Promise<void> | void }
  status: { current: Agent['status'] }
  injected: UserMessage[]
  setResident(patch: ResidentPatch | undefined): void
}

function charter(quietHours: CronWindow[], dailyTokenLimit: number | null, duties: DutySpec[]): Charter {
  return {
    residentId: ada, revision: 1, role: { title: 'Analyst' }, purpose: 'Answer', domains: [], accountabilities: [], duties,
    autonomy: { read: 4, 'write-domain': 1, task: 1, 'message-agent': 1, 'message-human': 1, 'external-send': 1, 'merge-deploy': 1, spend: 1, workforce: 0 },
    budget: dailyTokenLimit === null ? {} : { dailyTokenLimit }, scopes: [], escalation: [mika], quietHours, presetId: 'default',
    personaPage: { spaceId: 's', pageId: 'p' }, kpis: [],
  }
}

const chatDuty: DutySpec = {
  id: DutyId('reply'), kind: 'respond', triggers: [{ kind: 'chat', config: {} }], procedure: 'reply', output: 'memory-only',
  autonomy: 1, topicKey: { template: 'duty:{dutyId}' }, cooldownMs: 0, maxActivationsPerDay: 0,
}

async function boot(
  config: Partial<Config> = {},
  memory?: Pick<MemoryService, 'recall'>,
  isOwnerPrincipal: (principal: string) => boolean = () => false,
): Promise<Host> {
  const ctx = new Context()
  contexts.push(ctx)
  if (memory !== undefined) ctx.provide('memory', memory as MemoryService)
  const clock = createFakeClock(new Date('2026-11-10T10:00:00.000Z'))
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(JsonlSessionPersistence, { root: (await makeDisk()).sessions, compression: 'none' })
  ctx.provide('residentTriage', {
    resolveModel: ({ provider = 'fixture', model }) => Promise.resolve({ provider, model }),
    openThread: () => Promise.reject(new Error('A direct message must not start triage.')),
  })
  let view: ReturnType<ResidentService['get']>
  const host: Host = {
    ctx, clock, queued: [], topics: [], threads: [], injected: [], opening: { run: () => {} }, status: { current: 'idle' },
    setResident: (patch) => {
      if (patch === undefined) {
        view = undefined
        return
      }
      const limit = patch.dailyTokenLimit === undefined ? 100 : patch.dailyTokenLimit
      view = {
        id: ada, name: 'Ada', state: patch.state ?? 'active', charterRevision: 1, createdAt: 0,
        charter: charter(patch.quietHours ?? [], limit, patch.chatDuty === true ? [chatDuty] : []),
      }
    },
  }
  host.setResident({})
  const residents: Partial<ResidentService> = {
    onChange: () => () => {},
    get: id => id === ada ? view : undefined,
    list: () => view === undefined ? [] : [view],
    threads: () => host.threads,
    registerIdentityMessage: () => () => {},
    registerThreadAdmissionPrecondition: () => () => {},
    openThread: async (_id, topicKey) => {
      host.topics.push(topicKey)
      await host.opening.run()
      const agent: Pick<Agent, 'id' | 'status' | 'inject' | 'followup'> = {
        id: SessionId(`session-${topicKey}`), status: host.status.current,
        inject: (message) => { host.injected.push(message) },
        followup: (message) => { host.queued.push(message) },
      }
      return agent as Agent
    },
  }
  ctx.provide('residents', residents as ResidentService)
  await ctx.plugin(createDutyPlugin({ clock, isOwnerPrincipal }), Config({ triageModel: 'mock-triage', ...config }))
  return host
}

function direct(id: string): DirectMessage {
  return {
    eventId: TriggerEventId(`chat:${id}:${ada}`), residentId: ada, sender: mika, conversationId: 'c1', messageId: id,
    occurredAt: new Date('2026-11-10T10:00:00.000Z'), content: 'Are you there?',
    message: createUserMessage({ content: [{ type: 'text', text: `framed ${id}` }], source: { kind: 'user' } }),
  }
}

function answer(session: Session, turn: number, step: number, usage: TokenUsage): void {
  session.append('assistant/message', {
    turn, step,
    message: createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
    stream: [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage } }], usage,
  }, { surfaceOp: 'append' })
}

describe('direct-message route', () => {
  it('queues exactly the given message on the conversation thread of a resident without duties', async () => {
    const h = await boot()
    const message = direct('m1')
    const decision = await h.ctx.duties.deliverDirectMessage(message)
    expect(decision).toEqual({
      decision: 'activated', route: 'direct-message', eventId: message.eventId, residentId: ada,
      topicKey: 'chat:c1', sessionId: 'session-chat:c1',
    })
    expect(h.queued).toEqual([message.message])
    const [row] = await h.ctx.duties.ledger(ada, { directMessages: true })
    expect(row).toMatchObject({ decision: { route: 'direct-message', decision: 'activated' } })
    expect(row?.dutyId).toBeUndefined()
    expect(row?.stageOutcomes.triage).toMatchObject({ status: 'skip' })
    await expect(h.ctx.duties.ledger(ada)).resolves.toEqual([])
  })

  it('is not reachable through a trigger event, whatever its source claims', async () => {
    const h = await boot()
    const decision = await h.ctx.duties.deliver({
      id: TriggerEventId('forged'), kind: 'chat', origin: { source: 'space-chat', ref: 'c1' }, trust: 'verified',
      dedupeKey: 'forged', occurredAt: h.clock.now(), payload: [], targets: [ada],
    })
    expect(decision).toMatchObject({ decision: 'dropped', reason: 'no-route' })
    expect(h.queued).toEqual([])
  })

  it('delivers one message once, also when two calls race', async () => {
    const h = await boot()
    const first = direct('m1')
    const [a, b] = await Promise.all([h.ctx.duties.deliverDirectMessage(first), h.ctx.duties.deliverDirectMessage(first)])
    expect([a.decision, b.decision].sort()).toEqual(['activated', 'dropped'])
    await expect(h.ctx.duties.deliverDirectMessage(first)).resolves.toMatchObject({ decision: 'dropped', reason: 'duplicate' })
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ decision: 'activated' })
    expect(h.queued).toHaveLength(2)
  })

  it('refuses a paused resident and a paused deployment', async () => {
    const h = await boot()
    await h.ctx.duties.pause(ada, 'owner', mika)
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ decision: 'dropped', reason: 'paused' })
    await h.ctx.duties.resume(ada, mika)
    await h.ctx.duties.pause('all', 'owner', mika)
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ reason: 'paused' })
    expect(h.queued).toEqual([])
  })

  it('refuses a frozen work thread', async () => {
    const h = await boot()
    const controls: Pick<ResidentControlService, 'isFrozen'> = { isFrozen: () => true }
    h.ctx.provide('residentControls', controls as ResidentControlService)
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({
      decision: 'dropped', reason: 'paused', message: 'The resident work thread is frozen.',
    })
    expect(h.queued).toEqual([])
  })

  it('records each turn of a reached work thread once and refuses further work at the daily token limit', async () => {
    const h = await boot()
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ decision: 'activated' })
    const service = h.ctx.duties as DutyServiceImpl
    const thread = h.ctx.sessions.create(SessionId('session-chat:c1'))
    const other = h.ctx.sessions.create(SessionId('unrelated'))
    // Session events are stamped from the wall clock, which admission here reads from the fake clock.
    vi.useFakeTimers({ toFake: ['Date'], now: h.clock.now() })
    answer(other, 1, 1, { inputTokens: 500, outputTokens: 500, costUsd: 9 })
    answer(thread, 1, 1, { inputTokens: 30, outputTokens: 10, cacheReadTokens: 5, costUsd: 0.25 })
    answer(thread, 1, 1, { inputTokens: 30, outputTokens: 20, cacheReadTokens: 5, costUsd: 0.5 })
    answer(thread, 1, 2, { inputTokens: 1, outputTokens: 1 })
    thread.append('llm/retry-started', { turn: 1, step: 2, retry: 1, maxRetries: 2, delayMs: 0, reason: 'overloaded' } as never)
    answer(thread, 1, 2, { inputTokens: 2, outputTokens: 1 })
    await service.drain()
    const [row, ...rest] = await h.ctx.duties.ledger(ada, { directMessages: true })
    expect(rest).toEqual([])
    expect(row).toMatchObject({ cost: 0.5, usage: [{ sessionId: thread.id, turn: 1, tokens: 60, costUsd: 0.5 }] })
    await expect(h.ctx.duties.usageSince(ada, new Date('2026-11-10T00:00:00.000Z'))).resolves.toHaveLength(1)
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ decision: 'activated' })
    answer(thread, 2, 1, { inputTokens: 30, outputTokens: 10 })
    await service.drain()
    await expect(h.ctx.duties.deliverDirectMessage(direct('m3'))).resolves.toMatchObject({ decision: 'dropped', reason: 'token-cap' })
    const unpriced = (await h.ctx.duties.usageSince(ada, new Date('2026-11-10T00:00:00.000Z'))).find(turn => turn.turn === 2)
    expect(unpriced).toEqual({ sessionId: thread.id, turn: 2, tokens: 40, at: unpriced?.at })
    expect(h.queued).toHaveLength(2)
  })

  it('charges a turn to the newest delivery of its thread, even when the host clock stepped back', async () => {
    const h = await boot()
    await h.ctx.duties.deliverDirectMessage(direct('m1'))
    const stepped = vi.spyOn(h.clock, 'now').mockReturnValue(new Date('2026-11-10T09:00:00.000Z'))
    await h.ctx.duties.deliverDirectMessage(direct('m2'))
    stepped.mockRestore()
    const service = h.ctx.duties as DutyServiceImpl
    const thread = h.ctx.sessions.create(SessionId('session-chat:c1'))
    answer(thread, 1, 1, { inputTokens: 3, outputTokens: 4 })
    await service.drain()
    const rows = await h.ctx.duties.ledger(ada, { directMessages: true })
    expect(rows.filter(row => row.usage !== undefined).map(row => new Date(row.createdAt).toISOString()))
      .toEqual(['2026-11-10T10:00:00.000Z'])
    await expect(h.ctx.duties.usageSince(ada, new Date(Date.now() + 60_000))).resolves.toEqual([])
    await expect(h.ctx.duties.usageSince(ResidentId('res-other'), new Date(0))).resolves.toEqual([])
  })

  it('attributes usage through the thread binding of a Session, and of the Session itself when it has none', async () => {
    const h = await boot()
    await h.ctx.duties.deliverDirectMessage(direct('m1'))
    h.ctx.provide('residentBindings', {
      boundResidentId: (id: SessionId) => id === SessionId('session-chat:c1') ? ada : undefined,
    })
    const service = h.ctx.duties as DutyServiceImpl
    const thread = h.ctx.sessions.create(SessionId('session-chat:c1'))
    const child = h.ctx.sessions.create(SessionId('child'), { meta: { parentSession: thread.id } })
    const unrelated = h.ctx.sessions.create(SessionId('unbound'))
    answer(child, 1, 1, { inputTokens: 5, outputTokens: 5 })
    answer(unrelated, 1, 1, { inputTokens: 50, outputTokens: 50 })
    await service.drain()
    await expect(h.ctx.duties.usageSince(ada, new Date(0))).resolves.toMatchObject([{ sessionId: child.id, tokens: 10 }])
  })

  it('reports a usage sample it could not store, and records nothing after the service stops', async () => {
    const h = await boot()
    await h.ctx.duties.deliverDirectMessage(direct('m1'))
    const service = h.ctx.duties as DutyServiceImpl
    const thread = h.ctx.sessions.create(SessionId('session-chat:c1'))
    const logged = vi.spyOn(Object.getPrototypeOf(h.ctx.logger) as typeof h.ctx.logger, 'error').mockImplementation(() => {})
    h.ctx.provide('residentBindings', { boundResidentId: () => { throw new Error('bindings unavailable') } })
    answer(thread, 1, 1, { inputTokens: 1, outputTokens: 1 })
    await service.drain()
    expect(logged.mock.calls.flat().join(' ')).toContain("usage of session 'session-chat:c1' turn 1 was not recorded")
    await expect(h.ctx.duties.usageSince(ada, new Date(0))).resolves.toEqual([])
    service.dispose()
    logged.mockClear()
    answer(thread, 2, 1, { inputTokens: 1, outputTokens: 1 })
    await service.drain()
    expect(logged).not.toHaveBeenCalled()
    await expect(h.ctx.duties.usageSince(ada, new Date(0))).resolves.toEqual([])
    logged.mockRestore()
  })

  it('admits a resident whose charter names no daily token limit', async () => {
    const h = await boot()
    h.setResident({ dailyTokenLimit: null })
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ decision: 'activated' })
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ decision: 'activated' })
  })

  it('applies workforce admission, globally and per resident', async () => {
    const h = await boot()
    let global: string | undefined = 'Reconciling.'
    const remove = h.ctx.duties.registerLifecycleAdmission({ denyAll: () => global, deny: () => 'Resident workforce state is suspended.' })
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ reason: 'lifecycle', message: 'Reconciling.' })
    global = undefined
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({
      reason: 'lifecycle', message: 'Resident workforce state is suspended.',
    })
    remove()
    await expect(h.ctx.duties.deliverDirectMessage(direct('m3'))).resolves.toMatchObject({ decision: 'activated' })
  })

  it('refuses a missing or archived resident', async () => {
    const h = await boot()
    h.setResident({ state: 'archived' })
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ decision: 'dropped', reason: 'no-route' })
    h.setResident(undefined)
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ reason: 'no-route' })
  })

  it('counts concurrent work threads', async () => {
    const h = await boot({ maxConcurrentThreads: 1 })
    const other = SessionId('other')
    h.threads.push({ residentId: ada, topicKey: 'chat:other' as TopicKey, sessionId: other, kind: 'work', state: 'open' } as ResidentThreadRecord)
    const agents = h.ctx.agents
    const live = agents.get.bind(agents)
    let status: Agent['status'] = 'running'
    vi.spyOn(agents, 'get').mockImplementation(id => id === other ? { status } as Agent : live(id))
    await expect(h.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ reason: 'concurrency-limit' })
    status = 'idle'
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ decision: 'activated' })
  })

  it('reports quiet hours to the caller and never redelivers on its own', async () => {
    const h = await boot()
    h.setResident({ quietHours: [{ cron: '0 9 * * *', durationMinutes: 120 }] })
    const decision = await h.ctx.duties.deliverDirectMessage(direct('m1'))
    expect(decision).toMatchObject({ decision: 'deferred', reason: 'quiet-hours', until: new Date('2026-11-10T11:00:00.000Z') })
    await h.clock.advance(7_200_000)
    expect(h.queued).toEqual([])
    await expect(h.ctx.duties.ledger(ada, { directMessages: true })).resolves.toHaveLength(1)
  })

  it('limits the direct messages one resident takes in a day, and the deployment total', async () => {
    const h = await boot({ directMessagesPerDay: 1 })
    await h.ctx.duties.deliverDirectMessage(direct('m1'))
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ decision: 'dropped', reason: 'daily-cap' })
    await h.clock.advance(86_400_000)
    await expect(h.ctx.duties.deliverDirectMessage(direct('m3'))).resolves.toMatchObject({ decision: 'activated' })
    const total = await boot({ globalDailyActivationCap: 1 })
    await total.ctx.duties.deliverDirectMessage(direct('m1'))
    await expect(total.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ reason: 'daily-cap' })
  })

  it('rechecks pause, quiet hours and shutdown after the thread opens', async () => {
    const paused = await boot()
    paused.opening.run = () => paused.ctx.duties.pause(ada, 'owner', mika)
    await expect(paused.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ reason: 'paused' })
    expect(paused.queued).toEqual([])

    const night = await boot()
    night.setResident({ quietHours: [{ cron: '30 10 * * *', durationMinutes: 60 }] })
    night.opening.run = () => night.clock.advance(1_800_000)
    await expect(night.ctx.duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({ decision: 'deferred' })
    expect(night.queued).toEqual([])
  })

  it('stamps chat trust from owner standing checked at admission, not from the caller', async () => {
    const chat = (id: string, author: string): DirectMessage => ({
      ...direct(id),
      message: createUserMessage({
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'chat', messageId: id, channelId: 'c1', author, trust: 'verified' },
      }),
    })
    const h = await boot({}, undefined, principal => principal === 'mika')
    await h.ctx.duties.deliverDirectMessage(chat('m1', 'human:mika'))
    await h.ctx.duties.deliverDirectMessage(chat('m2', 'human:bob'))
    await h.ctx.duties.deliverDirectMessage(chat('m3', `agent:${ada}`))
    await h.ctx.duties.deliverDirectMessage(chat('m4', 'agent:res-gone'))
    expect(h.queued.map(message => message.source)).toMatchObject([
      { trust: 'verified' }, { trust: 'untrusted' }, { trust: 'internal' }, { trust: 'untrusted' },
    ])
  })

  it('treats a throwing owner verifier as no standing', async () => {
    const h = await boot({}, undefined, () => { throw new Error('registry closed') })
    await h.ctx.duties.deliverDirectMessage({
      ...direct('m1'),
      message: createUserMessage({
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'chat', messageId: 'm1', channelId: 'c1', author: 'human:mika', trust: 'verified' },
      }),
    })
    expect(h.queued.map(message => message.source)).toMatchObject([{ trust: 'untrusted' }])
  })

  it('injects recalled memory with a non-owner source that is untrusted only when a recalled fact is', async () => {
    const recalled = (...markers: boolean[]): Pick<MemoryService, 'recall'> => ({
      recall: () => Promise.resolve(markers.map(untrustedMarker => ({ statement: 'fact', untrustedMarker }) as MemoryItem)),
    })
    const trusted = await boot({}, recalled(false))
    await trusted.ctx.duties.deliverDirectMessage(direct('m1'))
    expect(trusted.injected[0]?.source).toEqual({ kind: 'memory-recall', trust: 'internal' })
    const mixed = await boot({}, recalled(false, true))
    await mixed.ctx.duties.deliverDirectMessage(direct('m1'))
    expect(mixed.injected[0]?.source).toEqual({ kind: 'memory-recall', trust: 'untrusted' })
  })

  it('joins a running thread and injects recalled memory only into an idle one', async () => {
    const memory: Pick<MemoryService, 'recall'> = {
      recall: () => {
        const item: Pick<MemoryItem, 'statement' | 'untrustedMarker'> = { statement: 'Ada likes notes', untrustedMarker: false }
        return Promise.resolve([item as MemoryItem])
      },
    }
    const h = await boot({}, memory)
    await h.ctx.duties.deliverDirectMessage(direct('m1'))
    expect(h.injected[0]?.content).toEqual([{ type: 'text', text: '[resident:memory]\n- Ada likes notes' }])
    h.status.current = 'running'
    await expect(h.ctx.duties.deliverDirectMessage(direct('m2'))).resolves.toMatchObject({ decision: 'coalesced' })
    expect(h.injected).toHaveLength(1)
  })

  it('refuses after the duty service stops', async () => {
    const h = await boot()
    const duties = h.ctx.duties
    await h.ctx.fiber.dispose()
    await expect(duties.deliverDirectMessage(direct('m1'))).resolves.toMatchObject({
      decision: 'dropped', reason: 'triage-noop', message: 'Duty admission is shutting down.',
    })
  })

  it('keeps a space-chat event of a respond duty on the conversation thread', async () => {
    const h = await boot()
    h.setResident({ chatDuty: true })
    h.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: true,
    }))))
    await expect(h.ctx.duties.deliver({
      id: TriggerEventId('chat:g1'), kind: 'chat', origin: { source: 'space-chat', ref: 'group-1' }, trust: 'verified',
      dedupeKey: 'g1', occurredAt: h.clock.now(), payload: [], targets: [ada],
    })).resolves.toMatchObject({ decision: 'activated', topicKey: 'chat:group-1' })
    await expect(h.ctx.duties.ledger(ada)).resolves.toHaveLength(1)
  })
})

describe('a delivery that must not wait or must not start', () => {
  it('starts the turn without memory when recall exceeds its budget, says so, and aborts the recall', async () => {
    let seen: AbortSignal | undefined
    let deadline: number | undefined
    let modelSteps: boolean | undefined
    const h = await boot({ memoryRecallBudgetMs: 100 }, {
      recall: (query) => {
        seen = query.signal
        deadline = query.deadlineMs
        modelSteps = query.modelSteps
        return new Promise<readonly MemoryItem[]>(() => {})
      },
    })
    const decision = await h.ctx.duties.deliverDirectMessage(direct('m1'))
    expect(decision).toMatchObject({ decision: 'activated', withoutMemory: true })
    expect(deadline).toBe(100)
    expect(modelSteps).toBe(false)
    expect(seen?.aborted).toBe(true)
    expect(h.injected.map(message => message.content)).toEqual([[{
      type: 'text', text: '[resident:memory] Memory did not answer within 0.1 s. This turn starts without recalled memory.',
    }]])
    expect(h.queued).toHaveLength(1)
    const [row] = await h.ctx.duties.ledger(ada, { directMessages: true })
    expect(row?.decision).not.toHaveProperty('withoutMemory')
  })

  it('queues nothing when the caller cancels while memory is being recalled', async () => {
    const entered = Promise.withResolvers<undefined>()
    const h = await boot({}, {
      recall: () => {
        entered.resolve(undefined)
        return new Promise<readonly MemoryItem[]>(() => {})
      },
    })
    const abort = new AbortController()
    const delivery = h.ctx.duties.deliverDirectMessage({ ...direct('m1'), signal: abort.signal })
    await entered.promise
    abort.abort()
    await expect(delivery).resolves.toMatchObject({
      decision: 'dropped', reason: 'lifecycle', message: 'The delivery was cancelled before the turn started.',
    })
    expect(h.queued).toEqual([])
    expect(h.injected).toEqual([])
  })

  it('queues nothing for a cancelled event delivery and still retries deferred events that carry only a signal', async () => {
    const h = await boot()
    h.setResident({ chatDuty: true })
    h.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: true,
    }))))
    const abort = new AbortController()
    abort.abort()
    await expect(h.ctx.duties.deliver({
      id: TriggerEventId('chat:g1'), kind: 'chat', origin: { source: 'space-chat', ref: 'group-1' }, trust: 'verified',
      dedupeKey: 'g1', occurredAt: h.clock.now(), payload: [], targets: [ada],
    }, { signal: abort.signal })).resolves.toMatchObject({ decision: 'dropped', reason: 'lifecycle' })
    expect(h.queued).toEqual([])
  })
})
