/** Resident harness binding, external harness delegation, and live 5-layer prompt memory injection tests. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, type MemoryBundle } from '@moonweaveai/orsus-experimental-memory'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage, type UserMessage } from '@moonweaveai/orsus-llm'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import { registerResidentIdentity } from '../src/context.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { ResidentThreads } from '../src/threads.ts'
import { extractHarnessDirective, resolveResidentHarnessId } from '../src/types.ts'
import { approval, provisionRequest } from './harness.ts'
import { bootHost, makeDisk } from './threads-fixtures.ts'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { TopicKey } from '../src/types.ts'

describe('resident harness binding & directive resolution', () => {
  it('extracts leading [orsus:harness=<id>] directive and prefers explicit charter harnessId', () => {
    expect(extractHarnessDirective('[orsus:harness=codex]\nYou are a backend engineer.')).toBe('codex')
    expect(extractHarnessDirective('No directive here.')).toBeUndefined()
    const baseCap = { model: 'mock', skills: [], mcpServers: [], plugins: [] } as const
    expect(resolveResidentHarnessId({
      harnessId: 'antigravity',
      capabilities: { ...baseCap, systemPrompt: '[orsus:harness=codex]\nFocus on perf' },
    })).toBe('antigravity')
    expect(resolveResidentHarnessId({
      capabilities: { ...baseCap, systemPrompt: '[orsus:harness=claude-code]\nFocus on perf' },
    })).toBe('claude-code')
    expect(resolveResidentHarnessId({
      capabilities: { ...baseCap, systemPrompt: 'Plain Orsus agent' },
    })).toBe('orsus')
  })

  it('delegates external-harness Resident turns cleanly through ctx.harnessScheduler', async () => {
    const disk = await makeDisk()
    const dispatch = vi.fn().mockResolvedValue({ runId: 'hrun-ext-1' })
    const waitForRun = vi.fn().mockResolvedValue({
      runId: 'hrun-ext-1',
      harnessId: 'codex',
      status: 'completed',
      output: 'External Codex answer',
    })
    const host = await bootHost(disk, {
      setup: async (ctx) => {
        ctx.provide('harnessScheduler' as never, { dispatch, waitForRun } as never)
      },
    })

    const req = provisionRequest('Codex Architect')
    const codexResident = await host.ctx.residents.provision({
      ...req,
      charter: {
        ...req.charter,
        capabilities: {
          model: 'mock',
          skills: [],
          mcpServers: [],
          plugins: [],
          systemPrompt: '[orsus:harness=codex]\nReview architecture carefully.',
        },
      },
    }, approval)
    const nativeResident = await host.ctx.residents.provision(provisionRequest('Native Ada'), approval)
    await host.unloadResident()

    const domain = await host.ctx.storageDomain.open(residentDomainSpec)
    const residents = new Map([
      [codexResident.id, codexResident],
      [nativeResident.id, nativeResident],
    ])
    const threads = new ResidentThreads({
      ctx: host.ctx,
      triageOwner: host.ctx,
      domain,
      resident: id => residents.get(id),
      bindings: { boundResidentId: () => undefined },
      idleCloseMs: 120_000,
      memoryRecallBudgetMs: 15_000,
      clock: host.clock,
      humanDisplayName: undefined,
      extractionEnabled: false,
      denyAdmission: () => undefined,
      denyThreadAdmission: () => undefined,
    })

    const result = await threads.delegateExternalHarnessTurn(
      codexResident.id,
      'Review auth middleware',
      { cwd: '/workspaces/space-1' },
    )

    expect(result).toEqual({
      runId: 'hrun-ext-1',
      harnessId: 'codex',
      status: 'completed',
      output: 'External Codex answer',
    })
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      preferredHarness: 'codex',
      prompt: 'Review auth middleware',
      cwd: '/workspaces/space-1',
    }), undefined)

    // Native Orsus resident returns undefined (handled natively by AgentLoop)
    expect(await threads.delegateExternalHarnessTurn(nativeResident.id, 'Hello')).toBeUndefined()
  })

  it('opens threads in the main linked folder of the Space, and in its own folder without a usable one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-space-folder-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const linked: { path: string; location: { kind: string } } = { path: root, location: { kind: 'host' } }
    const host = await bootHost(await makeDisk(), {
      setup: async (ctx) => {
        ctx.provide('spaceRegistry' as never, { getSpace: () => ({ mountWorkspaceId: 'ws-1' }) } as never)
        ctx.provide('workspaceRegistry' as never, { get: (id: string) => id === 'ws-1' ? linked : undefined } as never)
      },
    })
    const resident = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const folderOf = async (topic: string) => (await host.ctx.residents.openThread(resident.id, TopicKey(topic))).session.header.cwd
    expect(await folderOf('linked')).toBe(root)
    linked.location = { kind: 'ssh' }
    expect(await folderOf('on another computer')).toContain(join('workspaces'))
    Object.assign(linked, { path: join(root, 'gone'), location: { kind: 'host' } })
    expect(await folderOf('missing')).toContain(join('workspaces'))
  })

  it('executes live Resident turns through delegateExternalHarnessTurn when external harness is ready and falls back to Orsus Native when missing', async () => {
    const disk = await makeDisk()
    const dispatch = vi.fn().mockReturnValue({ runId: 'hrun-live-1' })
    const waitForRun = vi.fn().mockResolvedValue({
      runId: 'hrun-live-1',
      harnessId: 'codex',
      status: 'completed',
      output: 'Live Codex response recorded durably',
    })
    let codexReady = true
    const host = await bootHost(disk, {
      script: [textResponse('Native fallback response')],
      setup: async (ctx) => {
        ctx.provide('harnessScheduler' as never, { dispatch, waitForRun } as never)
        ctx.provide('harnessRegistry' as never, {
          getHarness: (id: string) => id === 'codex'
            ? { installed: codexReady, health: codexReady ? 'ready' : 'missing' }
            : undefined,
          getAdapter: () => undefined,
        } as never)
      },
    })

    const req = provisionRequest('Live Codex Resident')
    const resident = await host.ctx.residents.provision({
      ...req,
      charter: {
        ...req.charter,
        capabilities: {
          model: 'mock',
          skills: [],
          mcpServers: [],
          plugins: [],
          systemPrompt: '[orsus:harness=codex]\nAudit code thoroughly.',
        },
      },
    }, approval)

    const agent = await host.ctx.residents.openThread(resident.id, TopicKey('main'))

    // 1. Codex is ready -> live turn delegates via harnessScheduler and records user + assistant messages durably.
    agent.followup(createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Audit the scheduler module' }],
    }))
    await agent.whenIdle()

    expect(dispatch).toHaveBeenCalledTimes(1)
    const [request, context] = dispatch.mock.calls[0] as [object, { parent: Agent; awaitsResult: true; pendingInput: UserMessage[] }]
    expect(request).toMatchObject({ preferredHarness: 'codex', prompt: 'Audit the scheduler module', cwd: agent.session.header.cwd })
    // The thread's own rules decide the worker's actions, and the turn records the result itself.
    expect(context.parent).toBe(agent)
    expect(context.awaitsResult).toBe(true)
    expect(context.pendingInput.map(message => message.source.kind)).toEqual(['user'])
    const eventsAfterCodex = agent.session.snapshotEvents()
    const assistantMsg = eventsAfterCodex.find(
      ev => ev.type === 'assistant/message' && ev.data.message.source.provider === 'codex',
    )
    expect(assistantMsg).toBeDefined()
    if (assistantMsg?.type === 'assistant/message') {
      expect(assistantMsg.data.message.content).toEqual([
        { type: 'text', text: 'Live Codex response recorded durably' },
      ])
    }

    // 2. Codex becomes unavailable ('missing') -> live turn falls back cleanly to Orsus Native LLM!
    codexReady = false
    dispatch.mockClear()
    agent.followup(createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Fallback to native turn' }],
    }))
    await agent.whenIdle()

    expect(dispatch).not.toHaveBeenCalled()
    const eventsAfterFallback = agent.session.snapshotEvents()
    const nativeAssistants = eventsAfterFallback.filter(
      ev => ev.type === 'assistant/message' && ev.data.message.source.provider !== 'codex',
    )
    expect(nativeAssistants.length).toBeGreaterThanOrEqual(1)
  })
})

describe('resident live 5-layer prompt-compile memory injection', () => {
  it('invokes ctx.memory.compileLayered on system-prompt/assemble and attaches memory:layered context', async () => {
    const ctx = new Context()
    const compileLayered = vi.fn(async (): Promise<MemoryBundle> => ({
      facts: [
        {
          id: 'f-res-1' as never,
          statement: 'Team deploys every Wednesday morning.',
          entities: ['Team'],
          scope: { layer: 'space', id: 'space-1' },
          validFrom: new Date('2026-11-01T00:00:00Z'),
          source: { session: SessionId('ses-prev'), seq: 2 },
          trust: 'verified',
          score: 0.91,
          untrustedMarker: false,
        },
      ],
      episodes: [],
      procedures: [],
      contradictions: [],
      tokens: 16,
      trustFloor: 'untrusted',
      omitted: 0,
    }))
    ctx.provide('memory' as never, { compileLayered } as never)
    ctx.provide('systemPrompt' as never, {
      section: () => () => {},
      context: () => () => {},
      getContextOrder: () => 50,
      getSectionOrder: () => 50,
    } as never)

    const session = Session.create(SessionId('ses-res-live'))
    const userMsg = createUserMessage({
      source: { kind: 'user', principal: 'user-alice' } as never,
      content: [{ type: 'text', text: 'When do we deploy?' }],
    })
    const fakeAgent = {
      id: session.id,
      session,
      ctx,
      inbox: { nextTurn: [userMsg] },
    } as never

    const residentView = {
      id: ResidentId('res-1'),
      name: 'Ada',
      state: 'active',
      charter: {
        role: 'Engineer',
        purpose: 'Ship safely',
        personaPage: { spaceId: 'space-1', pageId: 'p-1' },
        duties: [],
        escalation: [],
      },
    } as never
    const dispose = registerResidentIdentity(
      fakeAgent,
      () => residentView,
      () => residentView,
      undefined,
      () => 'Ada summary',
    )

    const assembly: {
      sections: Record<string, never>[]
      contexts: { name: string; text: string; interpolate?: boolean }[]
      tools: Record<string, never>[]
      variables: Record<string, never>
    } = {
      sections: [],
      contexts: [],
      tools: [],
      variables: {},
    }
    const dynamicCtx = ctx as Context & {
      waterfall(
        name: string,
        value: typeof assembly,
        meta: { readonly agent: unknown; readonly session: Session },
        next: () => Promise<typeof assembly>,
      ): Promise<typeof assembly>
    }
    await dynamicCtx.waterfall(
      'system-prompt/assemble',
      assembly,
      { agent: fakeAgent, session },
      () => Promise.resolve(assembly),
    )

    expect(compileLayered).toHaveBeenCalledWith(expect.objectContaining({
      residentId: ResidentId('res-1'),
      spaceId: 'space-1',
      principalId: 'user-alice',
      query: 'When do we deploy?',
    }))
    const injected = assembly.contexts.find(entry => entry.name === 'memory:layered')
    expect(injected?.text).toContain('Team deploys every Wednesday morning.')

    dispose()
    await ctx.fiber.dispose()
  })

  it.each<[string, (request: { signal?: AbortSignal | undefined }) => Promise<MemoryBundle>]>([
    ['never answers', () => Promise.withResolvers<MemoryBundle>().promise],
    ['stops its own work at the time limit', ({ signal }) => {
      const pending = Promise.withResolvers<MemoryBundle>()
      signal?.addEventListener('abort', () => { pending.reject(new Error('stopped')) })
      return pending.promise
    }],
  ])('lets a request go on when memory %s, and stops asking for the rest of that turn', async (_case, answer) => {
    const ctx = new Context()
    const compileLayered = vi.fn(answer)
    ctx.provide('memory' as never, { compileLayered } as never)
    ctx.provide('systemPrompt' as never, {
      section: () => () => {}, context: () => () => {}, getContextOrder: () => 50, getSectionOrder: () => 50,
    } as never)
    const session = Session.create(SessionId('ses-res-slow'))
    const inbox = { nextTurn: [createUserMessage({ source: { kind: 'user' } as never, content: [{ type: 'text', text: 'Hello' }] })] }
    const agent = { id: session.id, session, ctx, inbox } as never
    const view = {
      id: ResidentId('res-1'), name: 'Ada', state: 'active',
      charter: { role: 'Engineer', purpose: 'Ship', personaPage: { spaceId: 'space-1', pageId: 'p-1' }, duties: [], escalation: [] },
    } as never
    const dispose = registerResidentIdentity(agent, () => view, () => view, undefined, undefined, undefined, undefined, 100)
    const assemble = async () => {
      const assembly = { sections: [], contexts: [] as { name: string }[], tools: [], variables: {} }
      const assembling = ctx as Context & {
        waterfall(name: string, value: unknown, meta: unknown, next: () => Promise<unknown>): Promise<unknown>
      }
      await assembling.waterfall('system-prompt/assemble', assembly, { agent, session }, () => Promise.resolve(assembly))
      return assembly.contexts
    }

    expect(await assemble()).toEqual([])
    expect(await assemble()).toEqual([])
    expect(compileLayered).toHaveBeenCalledTimes(1)
    expect(compileLayered).toHaveBeenCalledWith(expect.objectContaining({ deadlineMs: 100, modelSteps: false }))
    expect(compileLayered.mock.calls[0]?.[0].signal?.aborted).toBe(true)

    dispose()
    await ctx.fiber.dispose()
  })
})
