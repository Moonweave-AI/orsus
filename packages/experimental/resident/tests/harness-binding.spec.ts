/** Resident harness binding, external harness delegation, and live 5-layer prompt memory injection tests. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, type MemoryBundle } from '@moonweaveai/orsus-experimental-memory'
import { createUserMessage } from '@moonweaveai/orsus-llm'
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
    }))

    // Native Orsus resident returns undefined (handled natively by AgentLoop)
    expect(await threads.delegateExternalHarnessTurn(nativeResident.id, 'Hello')).toBeUndefined()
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
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      preferredHarness: 'codex',
      prompt: 'Audit the scheduler module',
    }))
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
})
