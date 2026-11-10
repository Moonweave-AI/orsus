import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime from '@moonweaveai/dsh-llm'
import SessionStore, { Session, SessionId } from '@moonweaveai/dsh-session'
import SessionProjectionRegistry from '@moonweaveai/dsh-session-projection'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@moonweaveai/dsh-ptc-runtime'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import AgentRegistry, { type Agent } from '@moonweaveai/dsh-agent'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/dsh-user-approval'
import ToolRuntime, { RUN_CODE_NAME, type PreToolDecision, type ToolDefinition, type ToolExecution, type ToolExecutionToken } from '@moonweaveai/dsh-tools'
import { ResidentSessionUnbound, type ResidentCharterService } from '@moonweaveai/dsh-experimental-resident'
import type WorkingDirectoryService from '@moonweaveai/dsh-working-directory'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import * as Autonomy from '../src/index.ts'
import { AutonomyDraftId, type AutonomyActionRecord, type AutonomyActionReport } from '../src/index.ts'
import { DutyId, agentOf, boot, charter, textOf, type Host } from './harness.ts'

function inboxPort() {
  const drafts: AutonomyActionRecord[] = []
  const reports: AutonomyActionReport[] = []
  return {
    drafts, reports,
    port: {
      postDraft: (record: AutonomyActionRecord) => { drafts.push(record); return Promise.resolve(AutonomyDraftId(`draft-${drafts.length}`)) },
      postReport: (report: AutonomyActionReport) => { reports.push(report); return Promise.resolve() },
    },
  }
}

async function resident(host: Host, levels: Parameters<typeof charter>[0] = {}, id = 'r1'): Promise<Agent> {
  const agent = agentOf(id)
  host.charters.set(agent.id, charter(levels))
  await Promise.resolve()
  return agent
}

describe('gate scope', () => {
  it('lets agent-less calls, non-resident Sessions, and the run_code transport through', async () => {
    const host = await boot()
    expect((await host.run(undefined, 'mcp_send')).isError).toBe(false)
    expect((await host.run(agentOf('plain'), 'mcp_send')).isError).toBe(false)
    const agent = await resident(host, { 'external-send': 0 })
    expect((await host.run(agent, 'mcp_send')).isError).toBe(true)
    expect(host.calls).toEqual(['mcp_send', 'mcp_send'])
    // The PTC transport is not a registrable tool, so drive the waterfall directly.
    const exec = (parent?: ToolExecutionToken) => ({
      callId: ToolCallId('p'), rootCallId: ToolCallId('p'), token: Symbol('t') as ToolExecutionToken, name: RUN_CODE_NAME,
      arguments: {}, agent, signal: new AbortController().signal, ...parent ? { parent } : {},
    })
    const decide = (e: ToolExecution) => host.ctx.waterfall('tools/pre-execute', e, () => Promise.resolve<PreToolDecision>({ kind: 'allow' }))
    expect(await decide(exec())).toEqual({ kind: 'allow' })
    expect(await decide(exec(Symbol('outer') as ToolExecutionToken))).toMatchObject({ kind: 'deny' })
  })

  it('enforces the level when a prepended listener skips the autonomy policy', async () => {
    const host = await boot()
    const agent = await resident(host, { 'external-send': 0 })
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'allow' }), { prepend: true })
    const result = await host.run(agent, 'mcp_send')
    expect(textOf(result)).toContain('at autonomy level 0')
    expect(host.calls).toEqual([])
  })

  it('lets the PTC transport run while rejecting a nested external send', async () => {
    const host = await boot({}, [], 'ptc')
    const agent = { ...agentOf('ptc-resident'), ctx: host.ctx }
    host.charters.set(agent.id, charter({ 'external-send': 0 }))
    agent.session.append('turn/start', { turn: 1 })
    class BridgeRuntime extends PtcRuntime {
      readonly language = 'typescript'
      readonly isolation = 'fake'
      resolve(request: PtcRunRequest): PtcRunSpec {
        return { ...request, cwd: request.cwd ?? '/w', timeoutMs: request.timeoutMs ?? null }
      }
      async run(request: PtcRunRequest): Promise<PtcRunResult> {
        const send = request.bindings[0]?.functions.mcp_send
        if (send === undefined) throw new Error('missing mcp_send binding')
        await expect(send({})).rejects.toThrow('at autonomy level 0')
        return { logs: [], value: 'transport ran' }
      }
    }
    await host.ctx.plugin(BridgeRuntime)
    const result = await host.run(agent, RUN_CODE_NAME, { code: 'return await tools.mcp_send({})', description: 'Attempt a send' })
    expect(result.isError, textOf(result)).toBe(false)
    expect(host.calls).toEqual([])
  })

  it('enforces a scope violation after an earlier listener allows the call', async () => {
    const host = await boot()
    const agent = await resident(host)
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'allow' }), { prepend: true })
    expect(textOf(await host.run(agent, 'write', { file_path: '/outside' }))).toContain('outside')
    expect(host.calls).toEqual([])
  })

  it('checks the current resident binding before dispatch', async () => {
    const host = await boot()
    const agent = await resident(host, { 'external-send': 4 })
    host.ctx.on('tools/pre-execute', (_exec, next) => {
      host.charters.delete(agent.id)
      return next()
    })
    expect(textOf(await host.run(agent, 'mcp_send'))).toContain('resident binding')
    expect(host.calls).toEqual([])
  })

  it('does not hide charter service failures other than an unbound Session', async () => {
    const host = await boot()
    const broken: Pick<ResidentCharterService, 'charterForSession'> = { charterForSession: () => { throw new Error('closed') } }
    const ctx = new Context()
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    ctx.provide('residentCharters', broken as ResidentCharterService)
    const wd: Pick<WorkingDirectoryService, 'get'> = { get: () => '/w' }
    ctx.provide('workingDirectory', wd as WorkingDirectoryService)
    await ctx.plugin(Autonomy, {})
    const ran = vi.fn(() => Promise.resolve('x'))
    const tool: ToolDefinition = { name: 't', description: 't', parameters: {}, output: { schema: { type: 'string' }, render: () => [] }, execute: ran }
    ctx.tools.register(tool)
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('c'), name: 't', arguments: {}, agent: agentOf('x') })
    expect(result.isError).toBe(true)
    expect(ran).not.toHaveBeenCalled()
    expect(host.service).toBeDefined()
  })

  it('disposes the listeners with the plugin', async () => {
    const host = await boot()
    const agent = await resident(host, { 'external-send': 0 })
    expect((await host.run(agent, 'mcp_send')).isError).toBe(true)
    await host.plugin.dispose()
    expect((await host.run(agent, 'mcp_send')).isError).toBe(false)
  })
})

describe('levels', () => {
  it('L0 rejects with a tool error and runs nothing', async () => {
    const host = await boot()
    const agent = await resident(host, { 'external-send': 0 })
    const result = await host.run(agent, 'mcp_send')
    expect(result).toMatchObject({ isError: true, error: { info: { name: 'AutonomyDenied', code: 'AUTONOMY_L0' } } })
    expect(textOf(result)).toContain("'mcp_send' (external-send) at autonomy level 0")
    expect(host.calls).toEqual([])
  })

  it('L1 stores an inbox draft, states its id, and runs nothing', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'external-send': 1 })
    host.service.bindTurn(agent.id, { duty: { id: DutyId('d1'), autonomy: 4 } })
    const result = await host.run(agent, 'mcp_send', { to: 'x' })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'AUTONOMY_DRAFTED' } } })
    expect(textOf(result)).toContain('inbox draft draft-1')
    expect(inbox.drafts).toEqual([{
      residentId: 'ada', session: agent.id, dutyId: 'd1', toolName: 'mcp_send', actionClass: 'external-send',
      level: 1, arguments: { to: 'x' }, untrusted: false,
    }])
    expect(host.calls).toEqual([])
  })

  it('L1 without an inbox, or when the draft cannot be stored, runs nothing', async () => {
    const host = await boot()
    const agent = await resident(host, { 'external-send': 1 })
    const none = await host.run(agent, 'mcp_send')
    expect(none).toMatchObject({ isError: true, error: { info: { code: 'AUTONOMY_NO_INBOX' } } })
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    host.service.registerInbox({ postDraft: () => Promise.reject(new Error('disk full')), postReport: () => Promise.resolve() })
    const failed = await host.run(agent, 'mcp_send')
    expect(failed).toMatchObject({ isError: true, error: { info: { code: 'AUTONOMY_DRAFT_FAILED' } } })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk full'))
    expect(host.calls).toEqual([])
  })

  it('L2 asks for approval and, without an approval channel, runs nothing', async () => {
    const host = await boot()
    const agent = await resident(host, { 'merge-deploy': 2 })
    const result = await host.run(agent, 'bash', { command: 'git push' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain("Autonomy requires approval for 'bash' (merge-deploy) at autonomy level 2")
    expect(host.calls).toEqual([])
  })

  it('L3 runs and then posts a report with the outcome', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'write-domain': 3 })
    const result = await host.run(agent, 'write', { file_path: 'a.txt' })
    expect(result.isError).toBe(false)
    await vi.waitFor(() => expect(inbox.reports).toHaveLength(1))
    expect(inbox.reports[0]).toMatchObject({ toolName: 'write', actionClass: 'write-domain', level: 3, isError: false })
  })

  it('L3 leaves no report when a later policy denies the call', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'write-domain': 3 })
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'deny', reason: 'another policy denied the call' }))
    expect((await host.run(agent, 'write', { file_path: 'a.txt' })).isError).toBe(true)
    expect(host.calls).toEqual([])
    expect(inbox.reports).toEqual([])
  })

  it('L3 leaves no report when a later executor guard denies dispatch', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'write-domain': 3 })
    host.ctx.tools.guard(() => 'another executor guard denied the call')
    expect((await host.run(agent, 'write', { file_path: 'a.txt' })).isError).toBe(true)
    expect(host.calls).toEqual([])
    expect(inbox.reports).toEqual([])
  })

  it('L3 reports a failed call as an error and survives a report failure', async () => {
    const host = await boot()
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    host.service.registerInbox({ postDraft: () => Promise.reject(new Error('n/a')), postReport: () => Promise.reject(new Error('inbox down')) })
    const agent = await resident(host, { 'write-domain': 3 })
    host.ctx.tools.register({
      name: 'boom', description: 'boom', parameters: {}, output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.reject(new Error('tool failed')),
    })
    host.service.declare('boom', 'write-domain')
    const result = await host.run(agent, 'boom')
    expect(result.isError).toBe(true)
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('inbox down')))
  })

  it('L3 without an inbox waits for approval instead of acting unreported', async () => {
    const host = await boot()
    const agent = await resident(host, { 'write-domain': 3 })
    const result = await host.run(agent, 'write', { file_path: 'a.txt' })
    expect(result.isError).toBe(true)
    expect(host.calls).toEqual([])
  })

  it('reports only calls the gate marked, and drops a report whose inbox went away mid-call', async () => {
    const host = await boot()
    const inbox = inboxPort()
    const dispose = host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'write-domain': 3, 'read': 3 })
    host.ctx.tools.register({
      name: 'self_destruct', description: 's', parameters: {}, output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { dispose(); return Promise.resolve('x') },
    })
    host.service.declare('self_destruct', 'write-domain')
    expect((await host.run(agent, 'self_destruct')).isError).toBe(false)
    expect(inbox.reports).toEqual([])
  })

  it('L4 runs without a report', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'write-domain': 4 })
    expect((await host.run(agent, 'write', { file_path: 'a.txt' })).isError).toBe(false)
    expect(inbox.reports).toEqual([])
    expect(host.calls).toEqual(['write'])
  })

  it('applies the duty and task limits as the minimum', async () => {
    const host = await boot()
    const agent = await resident(host, { 'write-domain': 4 })
    host.service.bindTurn(agent.id, { duty: { id: DutyId('d'), autonomy: 4 }, taskOverride: 0 })
    expect((await host.run(agent, 'write', { file_path: 'a' })).isError).toBe(true)
    host.service.bindTurn(agent.id, undefined)
    expect((await host.run(agent, 'write', { file_path: 'a' })).isError).toBe(false)
  })

  it('rejects a scope violation at every level', async () => {
    const host = await boot()
    const agent = await resident(host, { 'write-domain': 4 })
    const result = await host.run(agent, 'write', { file_path: '/etc/passwd' })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'AUTONOMY_SCOPE_VIOLATION' } } })
    expect(textOf(result)).toContain('/etc/passwd')
    expect(host.calls).toEqual([])
  })
})

describe('untrusted input', () => {
  it('caps an L4 action at L1 until a verified input arrives', async () => {
    const host = await boot()
    const inbox = inboxPort()
    host.service.registerInbox(inbox.port)
    const agent = await resident(host, { 'write-domain': 4 })
    host.service.noteInput(agent.id, 'untrusted')
    const capped = await host.run(agent, 'write', { file_path: 'a.txt' })
    expect(capped).toMatchObject({ isError: true, error: { info: { code: 'AUTONOMY_DRAFTED' } } })
    expect(inbox.drafts[0]).toMatchObject({ level: 1, untrusted: true })
    host.service.noteInput(agent.id, 'verified')
    expect((await host.run(agent, 'write', { file_path: 'a.txt' })).isError).toBe(false)
  })
})

describe('autonomy approvals', () => {
  async function approvalHost(outcome: ApprovalOutcome, onRequest?: (ctx: Context, agent: Agent, caller: AbortController) => void) {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(ApprovalService)
    const session = Session.create(SessionId('approval-agent'))
    session.append('turn/start', { turn: 1 })
    const agent: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    const target = charter({ 'merge-deploy': 2 })
    const charters: Pick<ResidentCharterService, 'charterForSession'> = {
      charterForSession(id) { if (id !== session.id) throw new ResidentSessionUnbound(id); return target },
    }
    ctx.provide('residentCharters', charters as ResidentCharterService)
    const wd: Pick<WorkingDirectoryService, 'get'> = { get: () => '/w' }
    ctx.provide('workingDirectory', wd as WorkingDirectoryService)
    await ctx.plugin(Autonomy, {})
    const ran = vi.fn(() => Promise.resolve('x'))
    ctx.tools.register({ name: 'bash', description: 'b', parameters: {}, output: { schema: { type: 'string' }, render: () => [] }, execute: ran })
    const caller = new AbortController()
    ctx.on('approval/request', () => {
      onRequest?.(ctx, agent as Agent, caller)
      return Promise.resolve(outcome)
    })
    const execute = () => ctx.tools.execute({
      signal: caller.signal, callId: ToolCallId('c'), name: 'bash', arguments: { command: 'git push' }, agent: agent as Agent,
    })
    return { ctx, ran, execute }
  }

  it('runs the call only when a human approves', async () => {
    const approved = await approvalHost('allowed-once')
    expect((await approved.execute()).isError).toBe(false)
    expect(approved.ran).toHaveBeenCalledTimes(1)
    for (const outcome of ['rejected', 'cancelled', 'unavailable'] as const) {
      const denied = await approvalHost(outcome)
      expect((await denied.execute()).isError).toBe(true)
      expect(denied.ran).not.toHaveBeenCalled()
    }
  })

  it('requires a real grant when another listener overwrites the autonomy decision', async () => {
    const denied = await approvalHost('rejected')
    denied.ctx.on('tools/pre-execute', async (_exec, next): Promise<PreToolDecision> => {
      await next()
      return { kind: 'allow' }
    }, { prepend: true })
    expect(textOf(await denied.execute())).toContain('Autonomy requires approval')
    expect(denied.ran).not.toHaveBeenCalled()
  })

  it('cancels a call whose caller aborts while waiting for approval', async () => {
    const cancelled = await approvalHost('allowed-once', (_ctx, _agent, caller) => caller.abort())
    expect((await cancelled.execute()).error?.info?.code).toBe('ABORTED_BEFORE_DISPATCH')
    expect(cancelled.ran).not.toHaveBeenCalled()
  })

  it('blocks dispatch if input becomes untrusted during approval', async () => {
    const approved = await approvalHost('allowed-once', (ctx, agent) => ctx.autonomy.noteInput(agent.id, 'untrusted'))
    expect(textOf(await approved.execute())).toContain('at autonomy level 1')
    expect(approved.ran).not.toHaveBeenCalled()
  })

})
