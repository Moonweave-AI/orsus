/** Resident threads: per-key serialization, main uniqueness, cold resume after restart, and idle close. */

import { describe, expect, it, vi } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { agentEvents } from '@moonweaveai/orsus-agent'
import { mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { createUserMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId, SessionSeq, SessionUseDenied } from '@moonweaveai/orsus-session'
import * as JsonlSessionPersistence from '@moonweaveai/orsus-session-persistence-jsonl'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import {
  classifyTopicKey, ResidentArchived, ResidentId, ResidentNotFound, threadKindOf, ThreadStoreInvalid, ThreadTopicInvalid,
  TopicKey,
} from '../src/index.ts'
import type { ResidentThreadRecord } from '../src/index.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { approval, charterDraft, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, stopHost, storedEvents, threadsOf } from './threads-fixtures.ts'
import type { Disk, Host } from './threads-fixtures.ts'

const MINUTE = 60_000
const IDLE = 120 * MINUTE

async function provisioned(host: Host, presetId = 'default'): Promise<ResidentId> {
  return (await host.ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft({ presetId }) }), approval)).id
}

function only(host: Host, id: ResidentId): ResidentThreadRecord {
  const threads = threadsOf(host, id)
  expect(threads).toHaveLength(1)
  return threads[0]!
}

/** Write raw thread records into the stored `resident` domain while no Host holds it. */
async function seedThreads(disk: Disk, records: Record<string, ResidentThreadRecord>): Promise<void> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: disk.media })
  const domain = await ctx.storageDomain.open(residentDomainSpec)
  for (const [key, record] of Object.entries(records)) await domain.table('resident_thread').put(SessionId(key), record)
  await ctx.fiber.dispose()
}

describe('topic keys', () => {
  it.each([
    ['main', 'main'], ['triage:2026-11-08', 'triage'], ['maintenance:2024-02-29', 'maintenance'],
    ['feature/login', 'work'], ['triage-board', 'work'],
  ])('%s names a %s thread', (key, kind) => {
    expect(threadKindOf(TopicKey(key))).toBe(kind)
  })

  it.each(['', 'triage:2026-02-30', 'triage:2026-13-01', 'maintenance:today', 'triage:2026-11-8'])('rejects %j', (key) => {
    expect(classifyTopicKey(TopicKey(key))).toMatchObject({ valid: false })
    expect(() => threadKindOf(TopicKey(key))).toThrow(ThreadTopicInvalid)
  })

  it('rejects an invalid key before any service lookup', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    await expect(host.ctx.residents.openThread(id, TopicKey('triage:soon'))).rejects.toMatchObject({ code: 'topic-invalid' })
    expect(threadsOf(host, id)).toEqual([])
  })
})

describe('openThread', () => {
  it('forks and resumes an ordinary Session with a cold persisted parent', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: [textResponse('Parent done.'), textResponse('Child done.')] })
    const parentId = SessionId('ordinary-parent')
    const childId = SessionId('ordinary-child')
    const parent = await first.ctx.agents.create({ sessionId: parentId, agentOptions: { provider: 'mock', model: 'mock' } })
    await prompt(first.ctx, parentId, 'Persist the parent.')
    await parent.dispose()
    expect(first.ctx.sessions.get(parentId)).toBeUndefined()

    await first.ctx.agents.create({ sessionId: childId, meta: { parentSession: parentId }, agentOptions: { provider: 'mock', model: 'mock' } })
    await prompt(first.ctx, childId, 'Persist the child.')
    await stopHost(first.ctx)

    const restarted = await bootHost(disk)
    const resumed = await restarted.ctx.agents.resume({ resumeSessionId: childId })
    expect(resumed.agent.session.header.parentSession).toBe(parentId)
    expect(restarted.ctx.residentBindings.boundResidentId(childId)).toBeUndefined()
    expect(restarted.ctx.sessions.get(parentId)).toBeUndefined()
  })

  it('keeps a cold bound ancestor subject to its live Resident admission policy', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: [textResponse('Resident turn done.')] })
    const residentId = await provisioned(first)
    const parent = await first.ctx.residents.openThread(residentId, TopicKey('main'))
    await prompt(first.ctx, parent.id, 'Persist the resident thread.')
    await stopHost(first.ctx)

    const restarted = await bootHost(disk)
    expect(restarted.ctx.sessions.get(parent.id)).toBeUndefined()
    restarted.ctx.residents.registerAdmissionPrecondition({ deny: id => id === residentId ? 'Admissions held.' : undefined })
    const child = SessionId('denied-cold-resident-child')
    await expect(restarted.ctx.agents.create({ sessionId: child, meta: { parentSession: parent.id } }))
      .rejects.toBeInstanceOf(SessionUseDenied)
    expect(restarted.ctx.sessions.get(child)).toBeUndefined()
    expect(await restarted.ctx.sessionPersistence.stat(child)).toBeUndefined()
  })

  it('serializes concurrent calls for one key so every caller receives the same Agent', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const agents = await Promise.all(Array.from({ length: 5 }, () => host.ctx.residents.openThread(id, TopicKey('feature/a'))))
    expect(new Set(agents).size).toBe(1)
    const record = only(host, id)
    expect(record).toMatchObject({ residentId: id, topicKey: 'feature/a', kind: 'work', state: 'open', sessionId: agents[0]!.id })
    expect(host.ctx.agents.get(record.sessionId)).toBe(agents[0])
  })

  it('opens separate threads for separate keys and kinds', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const [work, triage, maintenance] = await Promise.all([
      host.ctx.residents.openThread(id, TopicKey('feature/a')),
      host.ctx.residentTriage.openThread(id, '2026-11-08', {
        model: {}, signal: new AbortController().signal, setup: () => undefined,
      }),
      host.ctx.residents.openThread(id, TopicKey('maintenance:2026-11-08')),
    ])
    expect(new Set([work.id, triage.agent.id, maintenance.id]).size).toBe(3)
    expect(threadsOf(host, id).map(record => [record.topicKey, record.kind])).toEqual([
      ['feature/a', 'work'], ['maintenance:2026-11-08', 'maintenance'], ['triage:2026-11-08', 'triage'],
    ])
  })

  it('applies the charter model, instructions and MCP grants on the same running thread after an amendment', async () => {
    const host = await bootHost(await makeDisk(), { script: [textResponse('first'), textResponse('second')] })
    const caps = { model: 'mock/first', systemPrompt: 'Use metric units.', skills: [], mcpServers: ['library'], plugins: [] }
    const resident = await host.ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft({ capabilities: caps }) }), approval)
    const agent = await host.ctx.residents.openThread(resident.id, TopicKey('main'))
    const execute = vi.fn(() => Promise.resolve('catalogue'))
    host.ctx.tools.register({ name: 'library_lookup', mcpServer: 'library', description: 'Look up a title', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute })
    const lookup = () => host.ctx.tools.execute({ agent, name: 'library_lookup', arguments: {},
      callId: ToolCallId('library-call'), signal: new AbortController().signal })
    await prompt(host.ctx, agent.id, 'Summarize the evidence.')
    expect(agent.session.requestHeader()?.config.model).toBe('first')
    expect(JSON.stringify(host.adapter.requests[0])).toContain(caps.systemPrompt)
    await lookup()
    expect(execute).toHaveBeenCalledTimes(1)
    await host.ctx.residents.amendCharter(resident.id, { capabilities: { ...caps, model: 'mock/second',
      systemPrompt: 'Cite each source.', mcpServers: [] } }, resident.charterRevision, approval)
    expect((await lookup()).error?.message).toContain('does not grant this MCP server')
    expect(execute).toHaveBeenCalledTimes(1)
    await prompt(host.ctx, agent.id, 'Continue the review.')
    expect(agent.session.requestHeader()?.config.model).toBe('second')
    expect(JSON.stringify(host.adapter.requests[1])).toContain('Cite each source.')
  })

  it('keeps opt-in tool authority closed across absent delegates and Resident unload', async () => {
    const host = await bootHost(await makeDisk(), { config: { requireToolPolicy: true } })
    const { ctx } = host
    const agent = await ctx.residents.openThread(await provisioned(host), TopicKey('main'))
    const execute = vi.fn(() => Promise.resolve('ran'))
    ctx.tools.register({
      name: 'owner_probe', description: 'Probe', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute,
    })
    const run = () => ctx.tools.execute({ agent, name: 'owner_probe', arguments: {}, callId: ToolCallId('c'), signal: new AbortController().signal })
    expect((await run()).error?.message).toContain('Resident tool policy is unavailable')

    const seat = ctx.residentToolPolicy
    const guard = () => undefined
    const stop = seat.register(guard)
    expect(() => seat.register(guard)).toThrow('Resident tool policy is unavailable')
    stop()
    const replacement = seat.register(guard)
    stop()
    expect((await run()).isError).toBe(false)
    expect(execute).toHaveBeenCalledOnce()

    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const unwrap = ctx.on('tools/execute', async (_exec, next) => {
      entered.resolve(undefined)
      await release.promise
      return next()
    })
    const suspended = run()
    try {
      await entered.promise
      await host.unloadResident()
    } finally {
      release.resolve(undefined)
      unwrap()
      replacement()
    }
    expect((await suspended).error?.message).toContain('requires its resident owner')
    expect(() => seat.register(guard)).toThrow('Resident tool policy is unavailable')
    expect(execute).toHaveBeenCalledOnce()
  })

  it('leaves ordinary bound work callable when Resident tool policy is disabled', async () => {
    const host = await bootHost(await makeDisk())
    const { ctx } = host
    const agent = await ctx.residents.openThread(await provisioned(host), TopicKey('main'))
    expect(ctx.get('residentToolPolicy')).toBeUndefined()
    const execute = vi.fn(() => Promise.resolve('ran'))
    ctx.tools.register({
      name: 'owner_probe', description: 'Probe', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute,
    })
    const result = await ctx.tools.execute({
      agent, name: 'owner_probe', arguments: {}, callId: ToolCallId('c'), signal: new AbortController().signal,
    })
    expect(result.isError).toBe(false)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('cannot publish a previously released restricted Session a second time', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const handle = await host.ctx.residentTriage.openThread(id, '2026-11-08', {
      model: {}, signal: new AbortController().signal, setup: () => undefined,
    })
    const { session } = handle.agent
    await handle.dispose()
    expect(() => host.ctx.sessions.enter(session)).toThrow('opens only through Duty')
  })

  it('rejects configured startup without the Resident owner before either Session or Agent publishes', async () => {
    const disk = await makeDisk()
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(JsonlSessionPersistence, { root: disk.sessions, compression: 'none' })
      const id = SessionId('resident-11111111-1111-4111-8111-111111111111')
      const stop = ctx.sessions.registerUseAuthority('resident', request =>
        request.sessionId === id ? { allowed: true } : undefined)
      const handle = await ctx.sessionPersistence.create(ctx.sessions.prepare(id).header)
      try {
        await handle.append([{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }])
      } finally {
        await handle.close()
      }
      await stop()
      const artifact = (await readdir(disk.sessions, { recursive: true })).find(path => path.endsWith('.jsonl'))
      if (artifact === undefined) throw new Error('expected the interrupted Session to be durable')
      const path = join(disk.sessions, artifact)
      const before = await readFile(path)
      const rejected = Promise.withResolvers<Error>()
      const publishedSession = vi.fn()
      const publishedAgent = vi.fn()
      ctx.on('session/created', publishedSession)
      ctx.on('agent/created', publishedAgent)
      ctx.on('agent-loop/config-start-failed', ({ sessionId, error }) => {
        if (sessionId === id && error instanceof Error) rejected.resolve(error)
      })
      await ctx.plugin(AgentLoop, { agents: [{ id: 'protected-resume', resumeSessionId: id }] })

      expect(await rejected.promise).toBeInstanceOf(SessionUseDenied)
      expect(ctx.agents.get(id)).toBeUndefined()
      expect(ctx.sessions.get(id)).toBeUndefined()
      expect(publishedSession).not.toHaveBeenCalled()
      expect(publishedAgent).not.toHaveBeenCalled()
      expect(await readFile(path)).toEqual(before)
      expect(await storedEvents(ctx, id)).toEqual([expect.objectContaining({ type: 'turn/start' })])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('records the charter preset on the new Session', async () => {
    const host = await bootHost(await makeDisk(), { presets: ['default', 'analyst'] })
    const id = await provisioned(host, 'analyst')
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(agent.session.header.agentPreset).toBe('analyst')
    expect(host.ctx.agentPresets.composedPreset(agent.ctx)).toBe('analyst')
  })

  it('offers each thread to charter-attach listeners and fails an environment section nobody claims', async () => {
    const host = await bootHost(await makeDisk())
    const withEnvironment = (await host.ctx.residents.provision(
      provisionRequest('Env', { charter: charterDraft({ environment: { mode: 'own' } }) }), approval,
    )).id
    await expect(host.ctx.residents.openThread(withEnvironment, TopicKey('feature/a'))).rejects.toThrow('resident/charter-attach')
    const seen: string[] = []
    host.ctx.on('resident/charter-attach', (attachment) => {
      seen.push(attachment.charter().environment?.mode ?? 'none')
      attachment.claim()
      return undefined
    })
    await host.ctx.residents.openThread(withEnvironment, TopicKey('feature/b'))
    expect(seen).toEqual(['own'])
  })

  it('refuses unknown and archived residents without writing', async () => {
    const host = await bootHost(await makeDisk())
    await expect(host.ctx.residents.openThread(ResidentId('nobody'), TopicKey('feature/a'))).rejects.toBeInstanceOf(ResidentNotFound)
    const id = await provisioned(host)
    await host.ctx.residents.archive(id, approval)
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toBeInstanceOf(ResidentArchived)
    expect(threadsOf(host, id)).toEqual([])
  })

  it.each(['archive', 'unload'])('keeps the Agent unpublished when %s wins during preset setup', async (operation) => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const { agents, residents } = host.ctx
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
    const create = agents.create
    const ready = Promise.withResolvers<{ sessionId: SessionId; signal: AbortSignal }>()
    const allowCommit = Promise.withResolvers<undefined>()
    const published = vi.fn()
    host.ctx.on('agent/created', published)
    const creation = vi.spyOn(agents, 'create').mockImplementationOnce(function (this: typeof agents, options) {
      const signal = options.signal
      if (signal === undefined) throw new Error('resident open must own an admission signal')
      return create.call(this, {
        ...options,
        async setup(agentCtx, agent) {
          const commit = await options.setup?.(agentCtx, agent)
          ready.resolve({ sessionId: agent.id, signal })
          await allowCommit.promise
          return commit
        },
      })
    })
    const opening = residents.openThread(id, TopicKey('feature/a')).finally(() => { creation.mockRestore() })
    const code = operation === 'archive' ? 'archived' : 'threads-closed'
    const rejected = expect(opening).rejects.toMatchObject({ code })
    const { sessionId, signal } = await ready.promise
    await residents.provision(provisionRequest('Lin'), approval)
    expect(signal.aborted).toBe(false)
    const reasonWhenArchived = vi.fn()
    host.ctx.on('domain/changed', (change) => {
      if (change.domain === 'resident' && change.table === 'residents') reasonWhenArchived(signal.reason)
    })
    try {
      if (operation === 'archive') {
        await residents.archive(id, approval)
        expect(reasonWhenArchived).toHaveBeenCalledWith(expect.any(ResidentArchived))
      } else {
        await host.unloadResident()
        expect(signal.reason).toMatchObject({ code })
      }
    } finally {
      allowCommit.resolve(undefined)
    }
    await rejected
    expect(published).not.toHaveBeenCalled()
    expect(agents.get(sessionId)).toBeUndefined()
    await expect(residents.openThread(id, TopicKey('feature/a'))).rejects.toMatchObject({ code })
  })

  it('rejects an open that races archive and releases its newly created Agent', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const { agents } = host.ctx
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
    const create = agents.create
    const created = Promise.withResolvers<SessionId>()
    const returnHandle = Promise.withResolvers<undefined>()
    const creation = vi.spyOn(agents, 'create').mockImplementationOnce(async function (this: typeof agents, options) {
      const handle = await create.call(this, options)
      created.resolve(handle.agent.id)
      await returnHandle.promise
      return handle
    })
    const opening = host.ctx.residents.openThread(id, TopicKey('feature/a')).finally(() => { creation.mockRestore() })
    const rejected = expect(opening).rejects.toBeInstanceOf(ResidentArchived)
    const sessionId = await created.promise
    try {
      await host.ctx.residents.archive(id, approval)
    } finally {
      returnHandle.resolve(undefined)
    }
    await rejected
    expect(agents.get(sessionId)).toBeUndefined()
    expect(only(host, id).sessionId).toBe(sessionId)
  })

  it('keeps the record open when Agent creation fails and creates the Session under it on the next call', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host, 'missing')
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toThrow()
    const record = only(host, id)
    expect(record.state).toBe('open')
    await host.ctx.agentPresets.register({ id: 'missing', plugins: [] })
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(agent.id).toBe(record.sessionId)
  })
})

describe('main thread', () => {
  it('is unique per resident across concurrent calls and Host restarts', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: [textResponse('hello')] })
    const id = await provisioned(first)
    const mains = await Promise.all(Array.from({ length: 3 }, () => first.ctx.residents.openThread(id, TopicKey('main'))))
    expect(new Set(mains).size).toBe(1)
    await prompt(first.ctx, mains[0]!.id, 'hi')
    await first.clock.advance(10 * IDLE)
    expect(only(first, id)).toMatchObject({ kind: 'main', state: 'open' })
    await stopHost(first.ctx)

    const second = await bootHost(disk)
    const resumed = await second.ctx.residents.openThread(id, TopicKey('main'))
    expect(resumed.id).toBe(mains[0]!.id)
    expect(only(second, id)).toMatchObject({ kind: 'main', state: 'open', sessionId: mains[0]!.id })
  })
})

describe('stored thread integrity', () => {
  it('refuses to start over inconsistent records and leaves them unchanged', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk)
    const id = await provisioned(first)
    await stopHost(first.ctx)
    const record = (sessionId: string, topicKey: string, kind: ResidentThreadRecord['kind'], state: ResidentThreadRecord['state'] = 'open', residentId: string = id): ResidentThreadRecord => ({
      residentId: ResidentId(residentId), topicKey: TopicKey(topicKey), sessionId: SessionId(sessionId), kind, state, lastActivityAt: 0,
    })
    await seedThreads(disk, {
      'main-1': record('main-1', 'main', 'main'),
      'main-2': record('main-2', 'main', 'main'),
      'main-3': record('main-3', 'main', 'main', 'closed'),
      'work-1': record('work-1', 'duplicate/work', 'work', 'closed'),
      'work-2': record('work-2', 'duplicate/work', 'work'),
      'moved': record('elsewhere', 'feature/a', 'work'),
      'ghost': record('ghost', 'feature/b', 'work', 'open', 'nobody'),
      'odd': record('odd', 'triage:never', 'triage'),
      'wrong': record('wrong', 'feature/c', 'main'),
      'stray': record('other', 'feature/d', 'work', 'open', 'nobody'),
    })
    const before = disk.media.records('resident', 'resident_thread')
    const refusal = await bootHost(disk).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(ThreadStoreInvalid)
    const issues = (refusal as ThreadStoreInvalid).issues.map(issue => `${issue.kind} ${issue.key}`)
    expect(issues).toHaveLength(10)
    expect(issues).toEqual(expect.arrayContaining([
      'duplicate-topic main-2', 'main-closed main-3', 'key-mismatch moved',
      'duplicate-topic main-3', 'duplicate-topic work-2',
      'kind-mismatch wrong', 'kind-mismatch odd', 'unknown-resident ghost',
      'key-mismatch stray', 'unknown-resident stray',
    ]))
    expect(issues.indexOf('duplicate-topic main-2')).toBeLessThan(issues.indexOf('main-closed main-3'))
    expect(issues.indexOf('key-mismatch stray')).toBe(issues.indexOf('unknown-resident stray') - 1)
    expect((refusal as ThreadStoreInvalid).message).toContain("key-mismatch for 'moved'")
    expect(disk.media.records('resident', 'resident_thread')).toEqual(before)
  })
})

describe('stored thread integrity with one issue', () => {
  it('names the single issue', async () => {
    const disk = await makeDisk()
    await seedThreads(disk, {
      ghost: { residentId: ResidentId('nobody'), topicKey: TopicKey('feature/a'), sessionId: SessionId('ghost'), kind: 'work', state: 'closed', lastActivityAt: 0 },
    })
    await expect(bootHost(disk)).rejects.toThrow("Stored resident threads are inconsistent (1 issue): unknown-resident for 'ghost'")
  })
})

describe('cold resume', () => {
  it('resumes the same Session and resident charter through five Host restarts', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: [textResponse('noted')] })
    const id = await provisioned(first)
    const agent = await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await prompt(first.ctx, agent.id, 'remember the login bug')
    await stopHost(first.ctx)

    const start = Date.parse('2026-11-08T09:00:00.000Z')
    for (let restart = 1; restart <= 5; restart++) {
      const resumedAt = new Date(start + restart * MINUTE)
      const host = await bootHost(disk, { start: resumedAt })
      expect(host.ctx.agents.get(agent.id)).toBeUndefined()
      expect(host.ctx.residents.get(id)?.charter).toMatchObject({ residentId: id, revision: 1 })

      const resumed = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
      expect(resumed.id).toBe(agent.id)
      expect(resumed.session.snapshotEvents().some(event => event.type === 'user/message')).toBe(true)
      expect(only(host, id)).toMatchObject({ state: 'open', lastActivityAt: resumedAt.getTime() })
      await stopHost(host.ctx)
    }
  })

  it('creates the Session under the stored id when the Agent never wrote an event', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk)
    const id = await provisioned(first)
    const agent = await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await stopHost(first.ctx)

    const second = await bootHost(disk)
    const reopened = await second.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(reopened.id).toBe(agent.id)
    expect(threadsOf(second, id)).toHaveLength(1)
  })

  it('reports a resume failure other than a missing Session', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: [textResponse('noted')], presets: ['default', 'analyst'] })
    const id = await provisioned(first, 'analyst')
    const agent = await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await prompt(first.ctx, agent.id, 'start')
    await stopHost(first.ctx)

    const second = await bootHost(disk)
    await expect(second.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toThrow()
    expect(second.ctx.agents.get(agent.id)).toBeUndefined()
    expect(only(second, id).state).toBe('open')
  })
})

describe('idle close', () => {
  it('closes a work thread idle for the configured time, releases its Agent, and keeps its Session', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, { script: [textResponse('done')] })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await prompt(host.ctx, agent.id, 'fix it')

    await host.clock.advance(IDLE - MINUTE)
    expect(only(host, id).state).toBe('open')
    await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await host.clock.advance(IDLE - MINUTE)
    expect(only(host, id).state).toBe('open')
    await host.clock.advance(MINUTE)
    expect(only(host, id).state).toBe('closed')
    expect(host.ctx.agents.get(agent.id)).toBeUndefined()
    expect((await storedEvents(host.ctx, agent.id)).length).toBeGreaterThan(0)

    const next = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(next).not.toBe(agent)
    expect(next.id).toBe(agent.id)
    expect(next.session.snapshotEvents().some(event => event.type === 'user/message')).toBe(true)
    expect(only(host, id)).toMatchObject({ state: 'open', sessionId: agent.id })
  })

  it('keeps main, triage, and maintenance threads open', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    for (const key of ['main', 'maintenance:2026-11-08']) await host.ctx.residents.openThread(id, TopicKey(key))
    await host.ctx.residentTriage.openThread(id, '2026-11-08', {
      model: {}, signal: new AbortController().signal, setup: () => undefined,
    })
    await host.clock.advance(3 * IDLE)
    expect(threadsOf(host, id).every(record => record.state === 'open')).toBe(true)
  })

  it('counts a running Agent as active and restarts the idle time when it becomes idle', async () => {
    const host = await bootHost(await makeDisk(), { script: ['hang'] })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    const running = new Promise<void>((resolve) => {
      host.ctx.on('agent/status', ({ agent: changed, status }) => { if (changed.id === agent.id && status === 'running') resolve() })
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'work' }], source: { kind: 'user' } }))
    await running
    await host.clock.advance(IDLE)
    expect(only(host, id).state).toBe('open')
    await host.clock.advance(MINUTE)
    agent.cancel({ kind: 'user' })
    await agent.whenIdle()
    await waitFor(() => only(host, id).lastActivityAt === host.clock.now().getTime())
    await host.clock.advance(IDLE - MINUTE)
    expect(only(host, id).state).toBe('open')
    await host.clock.advance(MINUTE)
    expect(only(host, id).state).toBe('closed')
  })

  it('closes stale open work threads found at start whose Agents are not live', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk)
    const id = await provisioned(first)
    await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await stopHost(first.ctx)

    const second = await bootHost(disk, { start: new Date('2026-11-08T12:00:00.000Z') })
    await second.clock.advance(1)
    const closed = only(second, id)
    expect(closed.state).toBe('closed')
    await stopHost(second.ctx)

    const third = await bootHost(disk)
    expect(third.clock.pendingTimers).toBe(0)
    const reopened = await third.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(only(third, id)).toMatchObject({ state: 'open', sessionId: reopened.id })
    expect(reopened.id).toBe(closed.sessionId)
  })

  it('closes the record of a thread whose Agent another owner resumed and leaves that Agent running', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: [textResponse('one')] })
    const id = await provisioned(first)
    const agent = await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await prompt(first.ctx, agent.id, 'start')
    await stopHost(first.ctx)

    const second = await bootHost(disk, { script: [textResponse('direct'), textResponse('two')] })
    const handle = await second.ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: { provider: 'mock', model: 'mock' } })
    await prompt(second.ctx, agent.id, 'continue directly')
    expect(second.adapter.requests[0]?.messages).toContainEqual(expect.objectContaining({
      source: expect.objectContaining({ kind: 'runtime-context', sections: expect.arrayContaining([
        expect.objectContaining({ name: 'resident:identity' }),
      ]) as object }) as object,
    }))
    expect(await second.ctx.residents.openThread(id, TopicKey('feature/a'))).toBe(handle.agent)
    await second.clock.advance(IDLE)
    expect(only(second, id).state).toBe('closed')
    expect(second.ctx.agents.get(agent.id)).toBe(handle.agent)
    await prompt(second.ctx, agent.id, 'continue')
    expect(only(second, id).state).toBe('closed')
    await handle.dispose()
  })

  it('logs a failed close, keeps the thread open, and retries after another idle period', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk)
    const id = await provisioned(host)
    await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    disk.media.failNextWrites(1, new Error('disk full'))
    await host.clock.advance(IDLE)
    expect(host.warn).toHaveBeenCalledWith(expect.stringContaining('idle close failed: Error: disk full'))
    expect(only(host, id).state).toBe('open')
    await host.clock.advance(IDLE)
    expect(only(host, id).state).toBe('closed')
  })

  it('retries after Agent disposal fails without counting its stale idle event', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const { agents } = host.ctx
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
    const create = agents.create
    const creation = vi.spyOn(agents, 'create').mockImplementationOnce(async function (this: typeof agents, options) {
      const handle = await create.call(this, options)
      return {
        agent: handle.agent,
        async dispose() {
          agentEvents(host.ctx, handle.agent).emit('agent/status', { status: 'idle' })
          await handle.dispose()
          throw new Error('disposal failed')
        },
      }
    })
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a')).finally(() => { creation.mockRestore() })
    const original = only(host, id)

    await host.clock.advance(IDLE)
    expect(host.warn).toHaveBeenCalledWith(expect.stringContaining('idle close failed: Error: disposal failed'))
    expect(host.ctx.agents.get(agent.id)).toBeUndefined()
    expect(only(host, id)).toEqual(original)
    await host.clock.advance(IDLE)
    expect(only(host, id)).toMatchObject({ state: 'closed', sessionId: agent.id })
  })

  it('logs a failed activity write', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, { script: [textResponse('done')] })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    disk.media.failNextWrites(1, new Error('disk full'))
    await prompt(host.ctx, agent.id, 'go')
    await waitFor(() => host.warn.mock.calls.length > 0)
    expect(host.warn).toHaveBeenCalledWith(expect.stringContaining('recording activity failed: Error: disk full'))
  })

  it('keeps an idle thread open through the platform timer limit', async () => {
    const timeout = Math.ceil(MAX_CLOCK_DELAY_MS / MINUTE) + 1
    const host = await bootHost(await makeDisk(), { config: { threadIdleCloseMinutes: timeout } })
    const id = await provisioned(host)
    await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await host.clock.advance(MAX_CLOCK_DELAY_MS)
    expect(only(host, id).state).toBe('open')
    await host.clock.advance(timeout * MINUTE - MAX_CLOCK_DELAY_MS)
    expect(only(host, id).state).toBe('closed')
  })

  it('drains an in-flight idle close before releasing the domain and refuses queued opens', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk)
    const id = await provisioned(host)
    const { agents, residents } = host.ctx
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
    const create = agents.create
    const disposing = Promise.withResolvers<undefined>()
    const allowDispose = Promise.withResolvers<undefined>()
    const creation = vi.spyOn(agents, 'create').mockImplementationOnce(async function (this: typeof agents, options) {
      const handle = await create.call(this, options)
      return {
        agent: handle.agent,
        async dispose() {
          disposing.resolve(undefined)
          await allowDispose.promise
          await handle.dispose()
        },
      }
    })
    const topic = TopicKey('feature/a')
    const agent = await residents.openThread(id, topic).finally(() => { creation.mockRestore() })
    const advancing = host.clock.advance(IDLE)
    await disposing.promise
    const queued = expect(residents.openThread(id, topic)).rejects.toMatchObject({ code: 'threads-closed' })
    const unloading = host.unloadResident()
    try {
      await expect(residents.openThread(id, TopicKey('feature/b'))).rejects.toMatchObject({ code: 'threads-closed' })
      expect(only(host, id).state).toBe('open')
    } finally {
      allowDispose.resolve(undefined)
    }
    await Promise.all([advancing, unloading, queued])
    expect(only(host, id)).toMatchObject({ state: 'closed', sessionId: agent.id })
    expect(host.warn).not.toHaveBeenCalled()
  })

  it('stops closing threads after the plugin unloads', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk)
    const id = await provisioned(host)
    await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(host.clock.pendingTimers).toBe(1)
    await stopHost(host.ctx)
    expect(host.clock.pendingTimers).toBe(0)
  })

  it('reads thread records through the read-only projection', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk)
    const id = await provisioned(host)
    expect(host.ctx.residents.threads(id)).toEqual([])
    await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await host.ctx.residents.openThread(id, TopicKey('main'))
    const list = host.ctx.residents.threads(id)
    expect(list).toHaveLength(2)
    expect(list.map(t => t.topicKey)).toEqual(expect.arrayContaining(['feature/a', 'main']))
  })

  it('omits thread records of other residents from the projection', async () => {
    const host = await bootHost(await makeDisk())
    const ada = await provisioned(host)
    const other = (await host.ctx.residents.provision(provisionRequest('Bo', { charter: charterDraft() }), approval)).id
    await host.ctx.residents.openThread(other, TopicKey('main'))
    expect(host.ctx.residents.threads(ada)).toEqual([])
    expect(host.ctx.residents.threads(other)).toHaveLength(1)
  })
})

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('condition not reached')
}

describe('restricted daily triage ownership', () => {
  it('rejects ordinary opens and keeps the daily Session under the worker owner', async () => {
    const host = await bootHost(await makeDisk(), { script: [textResponse('done')] })
    const id = await provisioned(host)
    const topic = TopicKey('triage:2026-11-13')
    await expect(host.ctx.residents.openThread(id, topic)).rejects.toMatchObject({ code: 'triage-owned' })
    expect(await host.ctx.residentTriage.resolveModel({ model: 'mock' })).toMatchObject({ provider: 'mock', model: 'mock' })
    expect(await host.ctx.residentTriage.resolveModel({ provider: 'mock', model: 'mock' }))
      .toMatchObject({ provider: 'mock', model: 'mock' })
    const commit = vi.fn()
    const request = {
      model: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal,
      setup: async () => ({ commit }),
    }
    const handle = await host.ctx.residentTriage.openThread(id, '2026-11-13', request)
    expect(commit).toHaveBeenCalledOnce()
    const execute = vi.fn(async () => 'ran')
    host.ctx.tools.register({
      name: 'triage_probe', description: 'Probe', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute,
    })
    const refused = await host.ctx.tools.execute({
      agent: handle.agent, name: 'triage_probe', arguments: {}, callId: ToolCallId('triage-probe'),
      signal: new AbortController().signal,
    })
    expect(refused.error?.message).toContain('Resident triage cannot execute tools.')
    expect(execute).not.toHaveBeenCalled()

    await expect(host.ctx.residentTriage.openThread(id, '2026-11-13', request))
      .rejects.toMatchObject({ code: 'triage-owned' })
    handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'triage' }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
    expect(handle.agent.session.snapshotEvents().some(event => event.type === 'assistant/message')).toBe(true)
    const sessionId = handle.agent.id
    await handle.dispose()
    const resumed = await host.ctx.residentTriage.openThread(id, '2026-11-13', request)
    expect(resumed.agent.id).toBe(sessionId)
  })
})

it.each([false, true])('refuses triage setup without isolated prompt services (tools present: %s)', async (withTools) => {
  const host = await bootHost(await makeDisk())
  const id = await provisioned(host)
  const handle = await host.ctx.agents.create({
    sessionId: SessionId('triage-setup-fixture'), agentOptions: { provider: 'mock', model: 'mock' },
  })
  const isolated = new Context()
  if (withTools) isolated.provide('tools', host.ctx.tools)
  const create = vi.spyOn(host.ctx.agents, 'create').mockImplementationOnce(async (options) => {
    await options.setup?.(isolated, handle.agent)
    return handle
  })
  try {
    await expect(host.ctx.residentTriage.openThread(id, '2026-11-14', {
      model: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal,
      setup: async () => undefined,
    })).rejects.toThrow('Resident triage requires Agent tool and prompt isolation.')
  } finally {
    create.mockRestore()
    await isolated.fiber.dispose()
  }
})

describe('per-agent MCP and plugin runtime tool restrictions', () => {
  it('hides and refuses unauthorized MCP tools and updates visibility reactively on charter amendment and late registration', async () => {
    const host = await bootHost(await makeDisk())
    const caps = {
      model: 'mock/mock',
      systemPrompt: '',
      skills: [],
      mcpServers: ['allowed'],
      plugins: [],
      pluginPermissions: {},
    }
    const resident = await host.ctx.residents.provision(
      provisionRequest('Ada', { charter: charterDraft({ capabilities: caps }) }),
      approval,
    )
    const runAllowed = vi.fn(async () => 'ok-allowed')
    const runSecret = vi.fn(async () => 'ok-secret')
    host.ctx.tools.register({
      name: 'mcp__allowed__ping', mcpServer: 'allowed', description: 'Allowed MCP', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: runAllowed,
    })
    host.ctx.tools.register({
      name: 'mcp__secret__dump', mcpServer: 'secret', description: 'Secret MCP', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: runSecret,
    })

    const agent = await host.ctx.residents.openThread(resident.id, TopicKey('mcp-isolation'))
    const schemaNames = () => host.ctx.tools.schemas(agent).map(item => item.name)
    expect(schemaNames()).toContain('mcp__allowed__ping')
    expect(schemaNames()).not.toContain('mcp__secret__dump')

    const refused = await host.ctx.tools.execute({
      agent, name: 'mcp__secret__dump', arguments: {}, callId: ToolCallId('mcp-denied'),
      signal: new AbortController().signal,
    })
    expect(refused.isError).toBe(true)
    expect(refused.error?.message).toContain('does not grant this MCP server')
    expect(runSecret).not.toHaveBeenCalled()

    // Late-registered MCP tool for an ungranted server is hidden immediately too.
    host.ctx.tools.register({
      name: 'mcp__late__read', description: 'Late MCP by name', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: async () => 'late',
    })
    expect(schemaNames()).not.toContain('mcp__late__read')

    // Amending charter to grant 'secret' restores visibility and execution immediately.
    await host.ctx.residents.amendCharter(
      resident.id,
      { capabilities: { ...caps, mcpServers: ['allowed', 'secret'] } },
      resident.charterRevision,
      approval,
    )
    expect(schemaNames()).toContain('mcp__secret__dump')
    const ok = await host.ctx.tools.execute({
      agent, name: 'mcp__secret__dump', arguments: {}, callId: ToolCallId('mcp-ok'),
      signal: new AbortController().signal,
    })
    expect(ok.isError).toBe(false)
    expect(runSecret).toHaveBeenCalledOnce()
  })

  it('hides and refuses non-exempt plugins turned off or write tools limited to read while keeping core exempt plugins accessible', async () => {
    const host = await bootHost(await makeDisk())
    const caps = {
      model: 'mock/mock',
      systemPrompt: '',
      skills: [],
      mcpServers: [],
      plugins: ['@moonweaveai/orsus-tool-web'],
      pluginPermissions: { '@moonweaveai/orsus-tool-web': 'read' as const },
    }
    const resident = await host.ctx.residents.provision(
      provisionRequest('Bo', { charter: charterDraft({ capabilities: caps }) }),
      approval,
    )
    const runBlocked = vi.fn(async () => 'blocked')
    const runWebRead = vi.fn(async () => 'read-ok')
    const runWebWrite = vi.fn(async () => 'write-ok')
    const runCore = vi.fn(async () => 'core-ok')

    const registerAttested = (
      pluginName: string,
      toolName: string,
      effect: 'read' | 'write',
      execute: () => Promise<string>,
    ) => {
      const def = {
        name: toolName, description: toolName, parameters: {},
        output: { schema: { type: 'string' as const }, render: () => [] }, execute,
      }
      host.ctx.tools.register(def)
      host.ctx.tools.attestEffect(def, { plugin: pluginName, effect })
    }

    registerAttested('@moonweaveai/orsus-tool-bash', 'blocked_bash', 'write', runBlocked)
    registerAttested('@moonweaveai/orsus-tool-web', 'web_read_only', 'read', runWebRead)
    registerAttested('@moonweaveai/orsus-tool-web', 'web_write_only', 'write', runWebWrite)
    registerAttested('@moonweaveai/orsus-experimental-tool-resident', 'core_org_ping', 'read', runCore)

    const agent = await host.ctx.residents.openThread(resident.id, TopicKey('plugin-isolation'))
    const schemaNames = () => host.ctx.tools.schemas(agent).map(item => item.name)

    expect(schemaNames()).not.toContain('blocked_bash')
    expect(schemaNames()).not.toContain('web_write_only')
    expect(schemaNames()).toContain('web_read_only')
    expect(schemaNames()).toContain('core_org_ping')

    const blockedRes = await host.ctx.tools.execute({
      agent, name: 'blocked_bash', arguments: {}, callId: ToolCallId('plug-off'),
      signal: new AbortController().signal,
    })
    expect(blockedRes.isError).toBe(true)
    expect(blockedRes.error?.message).toContain('does not grant plugin')
    expect(runBlocked).not.toHaveBeenCalled()

    const writeDenied = await host.ctx.tools.execute({
      agent, name: 'web_write_only', arguments: {}, callId: ToolCallId('plug-read-only'),
      signal: new AbortController().signal,
    })
    expect(writeDenied.isError).toBe(true)
    expect(writeDenied.error?.message).toContain('only allows read access')
    expect(runWebWrite).not.toHaveBeenCalled()

    const readAllowed = await host.ctx.tools.execute({
      agent, name: 'web_read_only', arguments: {}, callId: ToolCallId('plug-read-ok'),
      signal: new AbortController().signal,
    })
    expect(readAllowed.isError).toBe(false)
    expect(runWebRead).toHaveBeenCalledOnce()

    const coreAllowed = await host.ctx.tools.execute({
      agent, name: 'core_org_ping', arguments: {}, callId: ToolCallId('plug-core-ok'),
      signal: new AbortController().signal,
    })
    expect(coreAllowed.isError).toBe(false)
    expect(runCore).toHaveBeenCalledOnce()
  })
})
