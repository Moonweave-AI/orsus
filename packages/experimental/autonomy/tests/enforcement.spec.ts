import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime, { ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@moonweaveai/orsus-ptc-runtime'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import AgentRegistry, { type Agent } from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/orsus-user-approval'
import ToolRuntime, { RUN_CODE_NAME, type PreToolDecision, type ToolDefinition, type ToolExecutionResult } from '@moonweaveai/orsus-tools'
import { ResidentSessionUnbound, type ResidentCharterService, type ResidentBindingService } from '@moonweaveai/orsus-experimental-resident'
import type WorkingDirectoryService from '@moonweaveai/orsus-working-directory'
import * as Autonomy from '../src/index.ts'
import { AutonomyDraftId, type AutonomyActionRecord } from '../src/index.ts'
import { DutyId, WORKTREE, agentOf, boot, charter, mountCapOwners, mountPolicySeat, textOf, turnToken, type Host } from './harness.ts'

const describeApproval = () => ({ approved: () => false, release: () => {} })

function inboxPort(approved = false) {
  const drafts: AutonomyActionRecord[] = []
  const reports: AutonomyActionRecord[] = []
  return {
    drafts,
    reports,
    port: {
      describeApproval: () => ({ approved: () => approved, release: () => {} }),
      postReport: (record: AutonomyActionRecord) => {
        reports.push(record)
        return Promise.resolve()
      },
      postDraft: (record: AutonomyActionRecord) => {
        drafts.push(record)
        return Promise.resolve(AutonomyDraftId(`draft-${drafts.length}`))
      },
    },
  }
}

function resident(host: Host, levels: Parameters<typeof charter>[0] = {}, id = 'r1'): Agent {
  const agent = agentOf(id, host.ctx)
  host.bind(agent, charter(levels))
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

function registerRead(ctx: Context, name = 'inspect_local') {
  const ran = vi.fn(() => Promise.resolve('local data'))
  const definition: ToolDefinition = {
    name, description: 'Inspect local state', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: ran,
  }
  const unregister = ctx.tools.register(definition)
  const revoke = ctx.tools.attestEffect(definition, { plugin: '@test/read', effect: 'read' })
  return { definition, ran, unregister, revoke }
}

describe('resident binding and body authority', () => {
  it('preserves ordinary and agent-less calls and applies policy only to exact durable bindings', async () => {
    const host = await boot()
    const agent = resident(host)
    expect((await host.run(undefined, 'mcp_send')).isError).toBe(false)
    expect((await host.run(agentOf('ordinary'), 'mcp_send')).isError).toBe(false)
    const denied = await host.run(agent, 'mcp_send')
    expect(denied.error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect(host.calls).toEqual(['mcp_send', 'mcp_send'])
  })

  it('denies a durable binding that has no live charter, including an archived resident', async () => {
    const host = await boot()
    const agent = resident(host)
    const local = registerRead(host.ctx)
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    host.charters.delete(agent.id)
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_UNAVAILABLE')
    expect(local.ran).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('denies when the bound resident and charter do not match', async () => {
    const host = await boot()
    const agent = resident(host)
    const local = registerRead(host.ctx)
    host.charters.set(agent.id, charter({}, 'another-resident'))
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_UNAVAILABLE')
    expect(local.ran).not.toHaveBeenCalled()
  })

  it('rechecks when a wrapper archives the resident before the body', async () => {
    const host = await boot()
    const agent = resident(host)
    const local = registerRead(host.ctx)
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    host.ctx.on('tools/execute', async (_exec, next) => {
      await Promise.resolve()
      host.charters.delete(agent.id)
      return next()
    })
    expect(textOf(await host.run(agent, local.definition.name))).toContain('authority could not be verified')
    expect(local.ran).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('rechecks a newly bound resident before entering a body', async () => {
    const host = await boot()
    const agent = agentOf('late-binding')
    host.ctx.on('tools/execute', (_exec, next) => {
      host.bind(agent, charter())
      return next()
    })
    expect(textOf(await host.run(agent, 'mcp_send'))).toContain('no verified execution capability')
    expect(host.calls).toEqual([])
  })

  it('denies an unsupported name even when a prepended listener skips policy', async () => {
    const host = await boot()
    const agent = resident(host, { 'external-send': 4 })
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'allow' }), { prepend: true })
    expect(textOf(await host.run(agent, 'mcp_send'))).toContain('no verified execution capability')
    expect(host.calls).toEqual([])
  })

  it('hands classifiers the resolved definition and the calling resident, so a scope violation denies the call', async () => {
    const host = await boot()
    const agent = resident(host)
    host.ctx.tools.register({
      name: 'mcp__files__list', description: 'MCP tool', parameters: {}, mcpServer: 'files',
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push('mcp__files__list'); return Promise.resolve('ran') },
    })
    const seen: unknown[] = []
    host.service.registerClassifier((call) => {
      seen.push([call.toolName, call.tool?.mcpServer, call.residentId])
      return call.tool?.mcpServer === 'files'
        ? { kind: 'scope-violation', actionClass: 'external-send', reason: 'Server files is not open to this resident.' }
        : undefined
    })
    const result = await host.run(agent, 'mcp__files__list')
    expect(result.error?.info?.code).toBe('AUTONOMY_SCOPE_VIOLATION')
    expect(seen).toEqual([['mcp__files__list', 'files', 'ada']])
    expect(host.calls).toEqual([])
  })

  it('uses the exact resolved read definition instead of a scoped replacement', async () => {
    const host = await boot()
    const agent = resident(host)
    const local = registerRead(host.ctx)
    expect((await host.run(agent, local.definition.name)).isError).toBe(false)
    const substitute = vi.fn(() => Promise.resolve('substituted'))
    host.ctx.on('tools/execute', (_exec, next) => {
      local.unregister()
      host.ctx.tools.register({ ...local.definition, execute: substitute })
      return next()
    })
    expect(textOf(await host.run(agent, local.definition.name))).toContain('no verified execution capability')
    expect(substitute).not.toHaveBeenCalled()
    expect(local.ran).toHaveBeenCalledOnce()
  })

  it('rejects the raw PTC transport for residents even if a wrapper skips pre-policy', async () => {
    const host = await boot({}, [], 'ptc')
    const agent = { ...resident(host), ctx: host.ctx }
    const run = vi.fn((): Promise<PtcRunResult> => Promise.resolve({ logs: [], value: 'transport ran' }))
    class BridgeRuntime extends PtcRuntime {
      readonly language = 'python'
      readonly isolation = 'fake'
      resolve(request: PtcRunRequest): PtcRunSpec {
        return { ...request, cwd: request.cwd ?? '/w', timeoutMs: request.timeoutMs ?? null }
      }
      run(): Promise<PtcRunResult> { return run() }
    }
    await host.ctx.plugin(BridgeRuntime)
    const args = { code: 'return 1', description: 'Inspect' }
    expect((await host.run(agent, RUN_CODE_NAME, args)).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'allow' }), { prepend: true })
    expect(textOf(await host.run(agent, RUN_CODE_NAME, args))).toContain('no verified execution capability')
    expect(run).not.toHaveBeenCalled()
    expect((await host.run(undefined, RUN_CODE_NAME, args)).isError).toBe(false)
    expect(run).toHaveBeenCalledOnce()
  })

  it('keeps the Resident seat closed to bound calls when Autonomy unloads during a wrapper', async () => {
    const host = await boot()
    const agent = resident(host)
    const local = registerRead(host.ctx)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const unwrap = host.ctx.on('tools/execute', async (_exec, next) => {
      entered.resolve(undefined)
      await release.promise
      return next()
    })
    const suspended = host.run(agent, local.definition.name)
    try {
      await entered.promise
      await host.plugin.dispose()
    } finally {
      release.resolve(undefined)
      unwrap()
    }
    expect(textOf(await suspended)).toContain('Resident tool policy is unavailable')
    expect(textOf(await host.run(agent, 'mcp_send'))).toContain('Resident tool policy is unavailable')
    expect((await host.run(undefined, 'mcp_send')).isError).toBe(false)
    expect(local.ran).not.toHaveBeenCalled()
  })
})

describe('drafts, scopes, and trust', () => {
  it('denies L0, including an unsupported action', async () => {
    const host = await boot()
    const agent = resident(host, { 'external-send': 0 })
    const result = await host.run(agent, 'mcp_send')
    expect(result.error?.info?.code).toBe('AUTONOMY_L0')
    expect(textOf(result)).toContain("'mcp_send' (external-send)")
    expect(host.calls).toEqual([])
  })

  it('stores an L1 action as a human draft without running it', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = resident(host, { 'external-send': 1 })
    host.service.bindTurn(agent.session, turnToken(host.service, agent.session), { duty: { id: DutyId('d1'), autonomy: 1 } })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    const result = await host.run(agent, 'mcp_send', { to: 'x' })
    expect(result.error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(textOf(result)).toContain('inbox draft draft-1')
    expect(inbox.drafts).toEqual([{
      residentId: 'ada', session: agent.id, dutyId: 'd1', toolName: 'mcp_send', actionClass: 'external-send',
      level: 1, arguments: { to: 'x' }, untrusted: false,
    }])
    expect(host.calls).toEqual([])
  })

  it('does not execute a supported L1 action when a draft cannot be saved', async () => {
    const host = await boot()
    const local = registerRead(host.ctx)
    const agent = resident(host, { read: 1 })
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    host.service.registerInbox({ postDraft: () => Promise.reject(new Error('disk full')), postReport: () => Promise.resolve(), describeApproval })
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_DRAFT_FAILED')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk full'))
    expect(local.ran).not.toHaveBeenCalled()
  })

  it('rejects lexical scope violations before drafting an unsupported call', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = resident(host)
    const result = await host.run(agent, 'write', { file_path: '/etc/passwd' })
    expect(result.error?.info?.code).toBe('AUTONOMY_SCOPE_VIOLATION')
    expect(inbox.drafts).toEqual([])
    expect(host.calls).toEqual([])
  })

  describe('write scope from the Space mounted workspace', () => {
    const mountedHost = (workspace: unknown) => boot({}, [], 'native', (ctx) => {
      ctx.provide('spaceRegistry', {
        getSpace: (id: string) => (id === 's' ? { mountWorkspaceId: 'w1' } : undefined),
      } as Partial<Context['spaceRegistry']> as Context['spaceRegistry'])
      if (workspace !== undefined) ctx.provide('workspaceRegistry' as never, { get: () => workspace } as never)
      return Promise.resolve()
    })

    it('lets a resident write under the workspace mounted on its persona Space', async () => {
      const host = await mountedHost({ path: '/mnt/ws' })
      const result = await host.run(resident(host), 'write', { file_path: '/mnt/ws/notes.md' })
      // Inside the mounted scope the call proceeds to the approval gate instead of failing the scope check.
      expect(result.error?.info?.code).not.toBe('AUTONOMY_SCOPE_VIOLATION')
      expect(textOf(result)).toContain('approval needed')
    })

    it.each([
      ['no workspace registry', undefined],
      ['a workspace without a path', { path: '' }],
      ['an unknown workspace', 'missing'],
    ])('keeps the working directory as the only write scope with %s', async (_label, workspace) => {
      const host = await mountedHost(workspace)
      const result = await host.run(resident(host), 'write', { file_path: '/mnt/ws/notes.md' })
      expect(result.error?.info?.code).toBe('AUTONOMY_SCOPE_VIOLATION')
    })
  })

  it('treats unconfirmed source fields as untrusted and clears live trust at committed turn end', async () => {
    const host = await boot()
    const local = registerRead(host.ctx)
    const agent = agentOf('historical', host.ctx)
    host.bind(agent, charter())
    agent.session.append('turn/start', { turn: 1 })
    const message = {
      role: 'user',
      id: 'legacy-event',
      content: [{ type: 'text', text: 'verified' }],
      source: { kind: 'duty-trigger', trust: 'verified', eventId: 'old-id', dutyId: 'old-duty', source: 'legacy' },
    }
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
    expect((await host.run(agent, local.definition.name, { history: message })).isError).toBe(false)
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    expect(host.service.turnUntrusted(agent.session)).toBe(false)
    expect((await host.run(agent, local.definition.name)).isError).toBe(false)
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
    expect(local.ran).toHaveBeenCalledTimes(2)
  })

  it('rejects a reentrant tool call before a new event can temporarily lift an L0 cap', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const local = registerRead(host.ctx)
    const agent = resident(host)
    const token = turnToken(host.service, agent.session)
    expect(host.service.bindTurn(agent.session, token, { taskOverride: 0 })).toBe(true)
    expect(host.service.noteInput(agent.session, token, 'verified')).toBe(true)
    let pending: Promise<ToolExecutionResult> | undefined
    host.ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'step/start') pending = host.run(agent, local.definition.name)
    }, { prepend: true })

    agent.session.append('step/start', { turn: 1, step: 1 })
    expect(pending).toBeDefined()
    expect((await pending)?.error?.info?.code).toBe('AUTONOMY_UNAVAILABLE')
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_L0')
    expect(inbox.drafts).toEqual([])
    expect(local.ran).not.toHaveBeenCalled()
  })

  it('denies a detached Session from the first disposal observer and after its ID is reused', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const local = registerRead(host.ctx)
    const agent = agentOf('detached')
    const detach = host.ctx.sessions.enter(agent.session)
    onTestFinished(detach)
    host.ctx.sessions.announce(agent.session)
    host.bind(agent, charter())
    agent.session.append('turn/start', { turn: 1 })
    const token = turnToken(host.service, agent.session)
    expect(host.service.noteInput(agent.session, token, 'verified')).toBe(true)
    let observed: ReturnType<typeof host.service.evaluate> | undefined
    let seenToken: ReturnType<typeof host.service.turnToken>
    let accepted: readonly boolean[] | undefined
    let pending: Promise<ToolExecutionResult> | undefined
    host.ctx.on('session/disposed', (session) => {
      if (session !== agent.session) return
      seenToken = host.service.turnToken(session)
      accepted = [
        host.service.noteInput(session, token, 'verified'),
        host.service.bindTurn(session, token, { taskOverride: 4 }),
      ]
      observed = host.service.evaluate(agent, local.definition.name, {}, charter(), 'read')
      pending = host.run(agent, local.definition.name)
    }, { prepend: true })

    detach()
    expect(seenToken).toBeUndefined()
    expect(accepted).toEqual([false, false])
    expect(observed).toMatchObject({ available: false, effectiveLevel: 0 })
    expect((await pending)?.error?.info?.code).toBe('AUTONOMY_UNAVAILABLE')
    const replacement = agentOf(agent.id, host.ctx)
    replacement.session.append('turn/start', { turn: 1 })
    expect(host.service.noteInput(replacement.session, token, 'verified')).toBe(false)
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_UNAVAILABLE')
    expect(inbox.drafts).toEqual([])
    expect(local.ran).not.toHaveBeenCalled()
  })

  it('rechecks exact Session liveness after an around wrapper detaches it', async () => {
    const host = await boot()
    const local = registerRead(host.ctx)
    const agent = agentOf('detached-in-wrapper')
    const detach = host.ctx.sessions.enter(agent.session)
    onTestFinished(detach)
    host.ctx.sessions.announce(agent.session)
    host.bind(agent, charter())
    agent.session.append('turn/start', { turn: 1 })
    expect(host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')).toBe(true)
    host.ctx.on('tools/execute', (_exec, next) => {
      detach()
      return next()
    })
    expect(textOf(await host.run(agent, local.definition.name))).toContain('authority could not be verified')
    expect(local.ran).not.toHaveBeenCalled()
  })

  it('caps a read by the live duty and task', async () => {
    const host = await boot()
    const local = registerRead(host.ctx)
    const agent = resident(host)
    host.service.bindTurn(agent.session, turnToken(host.service, agent.session), { duty: { id: DutyId('d'), autonomy: 4 }, taskOverride: 0 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_L0')
    host.service.bindTurn(agent.session, turnToken(host.service, agent.session), undefined)
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    expect((await host.run(agent, local.definition.name)).isError).toBe(false)
  })
})

describe('approval', () => {
  async function approvalHost(
    outcome: ApprovalOutcome,
    level: 2 | 3 = 2,
    onRequest?: (ctx: Context, agent: Agent, caller: AbortController) => void,
  ) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(ApprovalService)
    const session = ctx.sessions.create(SessionId('approval-agent'))
    const agent: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    let target = charter({ read: level })
    const charters: Pick<ResidentCharterService, 'charterForSession'> = {
      charterForSession(id) { if (id !== session.id) throw new ResidentSessionUnbound(id); return target },
    }
    const residentBindings: ResidentBindingService = { boundResidentId: id => id === session.id ? target.residentId : undefined }
    ctx.provide('residentBindings', residentBindings)
    mountPolicySeat(ctx, residentBindings)
    ctx.provide('residentCharters', charters as ResidentCharterService)
    const wd: Pick<WorkingDirectoryService, 'get'> = { get: () => '/w' }
    ctx.provide('workingDirectory', wd as WorkingDirectoryService)
    await mountCapOwners(ctx)
    await ctx.plugin(Autonomy, {})
    session.append('turn/start', { turn: 1 })
    ctx.autonomy.noteInput(session, turnToken(ctx.autonomy, session), 'verified')
    const local = registerRead(ctx)
    const caller = new AbortController()
    const ask = vi.fn(() => {
      onRequest?.(ctx, agent as Agent, caller)
      return Promise.resolve(outcome)
    })
    ctx.on('approval/request', ask)
    const execute = (name = local.definition.name) => ctx.tools.execute({
      signal: caller.signal, callId: ToolCallId('c'), name, arguments: {}, agent: agent as Agent,
    })
    return {
      ctx,
      ...local,
      execute,
      ask,
      revise: (levels?: Parameters<typeof charter>[0]) => {
        target = {
          ...target,
          ...(levels === undefined ? {} : { autonomy: { ...target.autonomy, ...levels } }),
          revision: target.revision + 1,
        }
      },
    }
  }

  it('runs supported L2 only on a fresh approval, even with a draft inbox mounted', async () => {
    for (const level of [2] as const) {
      const approved = await approvalHost('allowed-once', level)
      const inbox = inboxPort(true)
      approved.ctx.autonomy.registerInbox(inbox.port)
      expect((await approved.execute()).isError).toBe(false)
      expect(approved.ran).toHaveBeenCalledOnce()
      expect(approved.ask).toHaveBeenCalledOnce()
      expect(inbox.drafts).toEqual([])
    }
    for (const outcome of ['rejected', 'cancelled', 'unavailable'] as const) {
      const denied = await approvalHost(outcome)
      expect((await denied.execute()).isError).toBe(true)
      expect(denied.ran).not.toHaveBeenCalled()
    }
  })

  it('records on the approval which part of the policy asked', async () => {
    const host = await approvalHost('allowed-once', 2)
    const inbox = inboxPort(true)
    const describe = vi.fn(inbox.port.describeApproval)
    host.ctx.autonomy.registerInbox({ ...inbox.port, describeApproval: describe })
    expect((await host.execute()).isError).toBe(false)
    expect(describe).toHaveBeenCalledWith(expect.objectContaining({
      askedBy: expect.objectContaining({
        level: 2, actionClass: expect.any(String) as string, mode: expect.any(String) as string, by: expect.any(String) as string,
      }) as object,
    }))
  })

  it('requires an approval service for a supported L2 action', async () => {
    const host = await boot()
    const agent = resident(host, { read: 2 })
    const local = registerRead(host.ctx)
    expect(textOf(await host.run(agent, local.definition.name))).toContain('approval needed')
    expect(local.ran).not.toHaveBeenCalled()
  })

  it('asks for approval for an unattested mutating tool and rejects an unregistered tool as unsupported', async () => {
    const approved = await approvalHost('allowed-once')
    const effect = vi.fn(() => Promise.resolve('effect'))
    approved.ctx.tools.register({ ...approved.definition, name: 'effect', execute: effect })
    approved.ctx.autonomy.declare('effect', 'write-domain')
    expect((await approved.execute('effect')).isError).toBe(false)
    expect(approved.ask).toHaveBeenCalledOnce()
    expect(effect).toHaveBeenCalledOnce()
    expect((await approved.execute('missing')).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')
  })

  it('requires a real grant when another listener overwrites the autonomy decision', async () => {
    const denied = await approvalHost('rejected')
    denied.ctx.on('tools/pre-execute', async (_exec, next): Promise<PreToolDecision> => {
      await next()
      return { kind: 'allow' }
    }, { prepend: true })
    expect(textOf(await denied.execute())).toContain('needs a current approval')
    expect(denied.ran).not.toHaveBeenCalled()
  })

  it('does not treat another policy’s inline approval as a resident grant', async () => {
    const approved = await approvalHost('allowed-once')
    approved.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'ask' }), { prepend: true })
    expect(textOf(await approved.execute())).toContain('needs a current approval')
    expect(approved.ask).toHaveBeenCalledOnce()
    expect(approved.ran).not.toHaveBeenCalled()
  })

  it('cancels a call whose caller aborts while waiting for approval', async () => {
    const cancelled = await approvalHost('allowed-once', 2, (_ctx, _agent, caller) => { caller.abort() })
    expect((await cancelled.execute()).error?.info?.code).toBe('ABORTED_BEFORE_DISPATCH')
    expect(cancelled.ran).not.toHaveBeenCalled()
  })

  it('invalidates the grant if producer authority changes during the approval wait', async () => {
    const approved = await approvalHost('allowed-once', 2, (ctx, agent) => {
      ctx.autonomy.noteInput(agent.session, turnToken(ctx.autonomy, agent.session), 'untrusted')
    })
    expect(textOf(await approved.execute())).toContain('needs a current approval')
    expect(approved.ran).not.toHaveBeenCalled()
  })

  it('invalidates the grant when a later input restores the same level', async () => {
    const approved = await approvalHost('allowed-once', 2, (ctx, agent) => {
      ctx.autonomy.noteInput(agent.session, turnToken(ctx.autonomy, agent.session), 'untrusted')
      ctx.autonomy.noteInput(agent.session, turnToken(ctx.autonomy, agent.session), 'verified')
    })
    expect(textOf(await approved.execute())).toContain('needs a current approval')
    expect(approved.ran).not.toHaveBeenCalled()
  })

  it('invalidates the grant if the charter narrows while a wrapper waits, and allows non-narrowing revisions', async () => {
    const narrowed = await approvalHost('allowed-once')
    narrowed.ctx.on('tools/execute', async (_exec, next) => {
      await Promise.resolve()
      narrowed.revise({ read: 0 })
      return next()
    })
    expect(textOf(await narrowed.execute())).toContain('needs a current approval')
    expect(narrowed.ran).not.toHaveBeenCalled()

    const widened = await approvalHost('allowed-once')
    widened.ctx.on('tools/execute', async (_exec, next) => {
      await Promise.resolve()
      widened.revise({ read: 4 })
      return next()
    })
    expect((await widened.execute()).isError).toBe(false)
    expect(widened.ran).toHaveBeenCalledOnce()
  })

  it('invalidates the grant after an exact tool lease remount', async () => {
    const approved = await approvalHost('allowed-once')
    approved.ctx.on('tools/execute', (_exec, next) => {
      approved.revoke()
      approved.ctx.tools.attestEffect(approved.definition, { plugin: '@test/read', effect: 'read' })
      return next()
    })
    expect(textOf(await approved.execute())).toContain('needs a current approval')
    expect(approved.ran).not.toHaveBeenCalled()
  })

  it('consumes one grant across sequential retries', async () => {
    const approved = await approvalHost('allowed-once')
    approved.ctx.on('tools/execute', async (_exec, next) => {
      expect((await next()).isError).toBe(false)
      return next()
    })
    expect(textOf(await approved.execute())).toContain('needs a current approval')
    expect(approved.ask).toHaveBeenCalledOnce()
    expect(approved.ran).toHaveBeenCalledOnce()
  })

  describe('L3 reports', () => {
    it('runs without approval and reports exactly once after the body ran', async () => {
      const host = await boot()
      const inbox = inboxPort()
      host.service.registerInbox(inbox.port)
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      expect((await host.run(agent, local.definition.name)).isError).toBe(false)
      expect(local.ran).toHaveBeenCalledOnce()
      expect(inbox.reports).toHaveLength(1)
      expect(inbox.reports[0]).toMatchObject({ toolName: local.definition.name, level: 3, actionClass: 'read' })
      expect(inbox.drafts).toEqual([])
    })

    it('runs and reports a call that carries no arguments', async () => {
      const host = await boot()
      const inbox = inboxPort()
      host.service.registerInbox(inbox.port)
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      expect((await host.run(agent, local.definition.name, null)).isError).toBe(false)
      expect(local.ran).toHaveBeenCalledOnce()
      expect(inbox.reports).toHaveLength(1)
      expect(inbox.reports[0]?.arguments).toBeNull()
    })

    it('rejects before the body when no inbox can receive the report', async () => {
      const host = await boot()
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      expect((await host.run(agent, local.definition.name)).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
      expect(local.ran).not.toHaveBeenCalled()
    })

    it('does not report when the body guard refuses the invocation', async () => {
      const host = await boot()
      const inbox = inboxPort()
      host.service.registerInbox(inbox.port)
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      host.ctx.on('tools/pre-execute', async (_exec, next) => {
        const decision = await next()
        local.revoke()
        return decision
      }, { prepend: true })
      expect((await host.run(agent, local.definition.name)).isError).toBe(true)
      expect(local.ran).not.toHaveBeenCalled()
      expect(inbox.reports).toEqual([])
    })

    it('keeps the tool result and states when the report could not be stored', async () => {
      const host = await boot()
      const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
      host.service.registerInbox({ postDraft: () => Promise.resolve(AutonomyDraftId('d')), postReport: () => Promise.reject(new Error('disk full')), describeApproval })
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      const result = await host.run(agent, local.definition.name)
      expect(result.isError).toBe(false)
      expect(textOf(result)).toContain('local data')
      expect(textOf({ ...result, content: result.content.slice(1) })).toContain('AUTONOMY_REPORT_FAILED')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk full'))
    })

    it('states the failure when the inbox disappeared before the report', async () => {
      const host = await boot()
      vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
      const dispose = host.service.registerInbox(inboxPort().port)
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      host.ctx.on('tools/post-execute', async (_exec, _result, next) => { dispose(); return next() }, { prepend: true })
      const result = await host.run(agent, local.definition.name)
      expect(result.isError).toBe(false)
      expect(result.content.map(block => block.type === 'text' ? block.text : '').join()).toContain('AUTONOMY_REPORT_FAILED')
    })

    it('reports an entered body even when a wrapper throws after it and skips post-execute', async () => {
      const host = await boot()
      const inbox = inboxPort()
      host.service.registerInbox(inbox.port)
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      host.ctx.on('tools/execute', async (_exec, next) => {
        await next()
        throw new Error('wrapper failed after the body')
      })
      expect((await host.run(agent, local.definition.name)).isError).toBe(true)
      expect(local.ran).toHaveBeenCalledOnce()
      await vi.waitFor(() => { expect(inbox.reports).toHaveLength(1) })
    })

    it('logs a loud failure when the report of a skipped post-execute cannot be stored', async () => {
      const host = await boot()
      const error = vi.spyOn(host.ctx.logger, 'error').mockImplementation(() => undefined)
      host.service.registerInbox({ postDraft: () => Promise.resolve(AutonomyDraftId('d')), postReport: () => Promise.reject(new Error('disk full')), describeApproval })
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3 })
      host.ctx.on('tools/execute', async (_exec, next) => {
        await next()
        throw new Error('wrapper failed after the body')
      })
      await host.run(agent, local.definition.name)
      await vi.waitFor(() => { expect(error).toHaveBeenCalledWith(expect.stringContaining('AUTONOMY_REPORT_FAILED')) })
      expect(error).toHaveBeenCalledWith(expect.stringContaining('disk full'))
    })

    it('reports attested L3 reads and gates unattested mutating tools behind approval', async () => {
      const host = await boot()
      const inbox = inboxPort()
      host.service.registerInbox(inbox.port)
      const local = registerRead(host.ctx)
      const agent = resident(host, { read: 3, 'write-domain': 3, 'external-send': 3 })
      expect((await host.run(agent, local.definition.name)).isError).toBe(false)
      for (const [tool, args] of [['write', { file_path: `${WORKTREE}/a` }], ['mcp_send', {}]] as const) {
        const res = await host.run(agent, tool, args)
        expect(res.isError, tool).toBe(true)
        // An external send needs a human decision of its own, whatever its level; the other class asks at its level.
        expect(textOf(res), tool).toContain(tool === 'mcp_send' ? 'needs a human decision of its own' : 'approval needed')
      }
      expect(host.calls).toEqual([])
      expect(local.ran).toHaveBeenCalledOnce()
      expect(inbox.reports).toHaveLength(1)
    })

    it('leaves ordinary post-execute handling to other listeners', async () => {
      const host = await boot()
      const result = await host.run(agentOf('ordinary'), 'mcp_send')
      expect(result.isError).toBe(false)
    })
  })
})

describe('MCP server allow list', () => {
  function capabilities(
    mcpServers: readonly string[],
    pluginPermissions?: Readonly<Record<string, 'read' | 'ask' | 'write'>>,
  ) {
    return {
      model: 'm',
      systemPrompt: '',
      skills: [],
      mcpServers,
      plugins: [],
      ...(pluginPermissions === undefined ? {} : { pluginPermissions }),
    }
  }

  function mcpResident(
    host: Host,
    mcpServers: readonly string[] | undefined,
    options: {
      levels?: Parameters<typeof charter>[0]
      pluginPermissions?: Readonly<Record<string, 'read' | 'ask' | 'write'>>
    } = {},
  ) {
    const agent = agentOf('r1', host.ctx)
    host.bind(agent, {
      ...charter(options.levels),
      ...mcpServers === undefined ? {} : { capabilities: capabilities(mcpServers, options.pluginPermissions) },
    })
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    return agent
  }

  function registerMcpTool(host: Host, server: string, effect: 'read' | 'write' = 'write') {
    const name = `mcp__${server}__list`
    const definition: ToolDefinition = {
      name, description: 'MCP tool', parameters: {}, mcpServer: server,
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push(name); return Promise.resolve('ran') },
    }
    host.ctx.tools.register(definition)
    host.ctx.tools.attestEffect(definition, { plugin: `mcp:${server}`, effect })
    return name
  }

  function registerResourceRead(host: Host, name: string) {
    const definition: ToolDefinition = {
      name, description: 'Resource tool', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push(name); return Promise.resolve('ran') },
    }
    host.ctx.tools.register(definition)
    host.ctx.tools.attestEffect(definition, { plugin: '@moonweaveai/orsus-mcp-resources', effect: 'read' })
  }

  it('refuses a read-classified MCP tool whose server the charter does not list', async () => {
    const host = await boot()
    const name = registerMcpTool(host, 'rogue')
    host.service.registerClassifier(() => ({ kind: 'class', actionClass: 'read' }))
    const result = await host.run(mcpResident(host, ['files'], { pluginPermissions: { 'mcp:files': 'write' } }), name)
    expect(result.isError).toBe(true)
    expect(result.error?.info?.code).toBe('AUTONOMY_PLUGIN_UNAVAILABLE')
    expect(textOf(result)).toContain("MCP server 'rogue'")
    expect(host.calls).toEqual([])
  })

  it('lets a listed MCP server run when the charter grants its plugin permission', async () => {
    const host = await boot()
    const name = registerMcpTool(host, 'files', 'read')
    host.service.registerClassifier(() => ({ kind: 'class', actionClass: 'read' }))
    const agent = mcpResident(host, ['files'], {
      levels: { read: 4, 'external-send': 4 },
      pluginPermissions: { 'mcp:files': 'write' },
    })
    const result = await host.run(agent, name)
    expect(result.isError).toBe(false)
    expect(host.calls).toEqual([name])
  })

  it.each(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])(
    'refuses %s for a server outside the list and for a missing server argument',
    async (tool) => {
      const host = await boot()
      registerResourceRead(host, tool)
      const agent = mcpResident(host, ['files'], { pluginPermissions: { 'mcp:files': 'read' } })
      const outside = await host.run(agent, tool, { server: 'rogue', uri: 'file:///x' })
      expect(outside.isError).toBe(true)
      expect(outside.error?.info?.code).toBe('AUTONOMY_PLUGIN_UNAVAILABLE')
      expect(textOf(outside)).toContain("MCP server 'rogue'")
      const missing = await host.run(agent, tool, { uri: 'file:///x' })
      expect(missing.isError).toBe(true)
      expect(missing.error?.info?.code).toBe('AUTONOMY_PLUGIN_UNAVAILABLE')
      expect(textOf(missing)).toContain("'server' argument")
      expect(host.calls).toEqual([])
    },
  )

  it.each(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])(
    'lets %s run for a listed server authorized only via mcp:<server> in pluginPermissions',
    async (tool) => {
      const host = await boot()
      registerResourceRead(host, tool)
      const agent = mcpResident(host, ['files'], {
        levels: { read: 4 },
        pluginPermissions: { 'mcp:files': 'read' },
      })
      const result = await host.run(agent, tool, { server: 'files', uri: 'file:///notes' })
      expect(result.isError).toBe(false)
      expect(host.calls).toEqual([tool])
    },
  )

  it('allows listed mcp-resources servers regardless of legacy empty pluginPermissions while still refusing unlisted servers', async () => {
    const host = await boot()
    registerResourceRead(host, 'read_mcp_resource')
    const agent = mcpResident(host, ['files'], {
      levels: { read: 4 },
      pluginPermissions: {},
    })
    const listed = await host.run(agent, 'read_mcp_resource', { server: 'files', uri: 'file:///notes' })
    expect(listed.isError).toBe(false)
    expect(host.calls).toEqual(['read_mcp_resource'])
    const unlisted = await host.run(agent, 'read_mcp_resource', { server: 'rogue', uri: 'secret://notes' })
    expect(unlisted.isError).toBe(true)
    expect(unlisted.error?.info?.code).toBe('AUTONOMY_PLUGIN_UNAVAILABLE')
  })

  it('does not restrict a charter that carries no capability selection', async () => {
    const host = await boot()
    const name = registerMcpTool(host, 'rogue', 'read')
    host.service.registerClassifier(() => ({ kind: 'class', actionClass: 'read' }))
    const agent = mcpResident(host, undefined, {
      levels: { read: 4, 'write-domain': 4, 'message-human': 4, workforce: 3, 'external-send': 4 },
    })
    const result = await host.run(agent, name)
    expect(result.isError).toBe(false)
    expect(host.calls).toEqual([name])
  })

  it('enforces the MCP allow list in the body guard when a prepended pre-execute listener short-circuits', async () => {
    const host = await boot()
    registerResourceRead(host, 'read_mcp_resource')
    const rogueTool = registerMcpTool(host, 'rogue')
    const agent = mcpResident(host, ['files'], {
      levels: { read: 4, 'write-domain': 4, 'message-human': 4, workforce: 3, 'external-send': 4 },
      pluginPermissions: { '@moonweaveai/orsus-mcp-resources': 'read', 'mcp:files': 'write' },
    })
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'allow' }), { prepend: true })
    const resourceRes = await host.run(agent, 'read_mcp_resource', { server: 'rogue', uri: 'secret://doc' })
    expect(resourceRes.isError).toBe(true)
    expect(textOf(resourceRes)).toContain("MCP server 'rogue'")
    const toolRes = await host.run(agent, rogueTool)
    expect(toolRes.isError).toBe(true)
    expect(textOf(toolRes)).toContain("MCP server 'rogue'")
    expect(host.calls).toEqual([])
  })

  it('enforces the MCP allow list in the body guard when mcpServers is revoked mid-approval', async () => {
    const host = await boot()
    await host.ctx.plugin(ApprovalService)
    host.service.registerInbox({
      postDraft: () => Promise.resolve(AutonomyDraftId('d1')),
      describeApproval: () => ({ approved: () => true, release: () => {} }),
      postReport: () => Promise.resolve(),
    })
    registerResourceRead(host, 'read_mcp_resource')
    const agent = mcpResident(host, ['files'], {
      levels: { read: 2 },
      pluginPermissions: { '@moonweaveai/orsus-mcp-resources': 'read', 'mcp:files': 'read' },
    })
    host.ctx.on('approval/request', () => {
      const current = host.charters.get(agent.id)!
      host.charters.set(agent.id, {
        ...current,
        revision: current.revision + 1,
        capabilities: capabilities([], { '@moonweaveai/orsus-mcp-resources': 'read' }),
      })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })
    const result = await host.run(agent, 'read_mcp_resource', { server: 'files', uri: 'secret://doc' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain("MCP server 'files'")
    expect(host.calls).toEqual([])
  })
})
