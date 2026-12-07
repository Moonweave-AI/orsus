/** A task owner's admission passes plugin permissions in one Session and keeps every other restriction. */
import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { ToolDefinition, ToolExecutionToken } from '@moonweaveai/cantilune-tools'
import { ResidentToolPolicySeat, type ResidentToolAdmission } from '@moonweaveai/cantilune-experimental-resident'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import type { ActionClass, AutonomyLevel } from '@moonweaveai/cantilune-experimental-resident/types'
import { DutyId, ResidentId, agentOf, boot, charter, residentView, textOf, type Host } from './harness.ts'

function resident(host: Host, id: string, levels: Partial<Record<ActionClass, AutonomyLevel>> = {}): Agent {
  const agent = agentOf(id, host.ctx)
  const own = charter(levels)
  host.bind(agent, own)
  host.owners.residents.set('ada', { ...residentView('ada'), charter: own })
  agent.session.append('turn/start', { turn: 1 })
  return agent
}

function pageTool(name: string, ran: () => Promise<string>): ToolDefinition {
  return { name, description: 'Save a task page', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: ran }
}

function admission(agent: Agent, definition: ToolDefinition, effect: 'read' | 'write',
  open: () => boolean = () => true): ResidentToolAdmission {
  return { sessionId: agent.session.id, residentId: ResidentId('ada'), plugin: 'task-owner',
    tools: [{ definition, effect }], open }
}

/** Admit one write tool, whose body reports the commit-time check, and one read tool. */
async function admittedHost(levels: Partial<Record<ActionClass, AutonomyLevel>> = {},
  during?: (host: Host, agent: Agent) => Promise<unknown>) {
  const host = await boot()
  const agent = resident(host, 'run-session', levels)
  const commits: (string | undefined)[] = []
  const write: ToolDefinition = pageTool('space_write', async () => {
    await during?.(host, agent)
    commits.push(host.ctx.residentToolPolicy.recheck(agent, write))
    return 'saved'
  })
  const read = pageTool('space_read', () => Promise.resolve('page'))
  host.ctx.tools.register(write)
  host.ctx.tools.register(read)
  host.ctx.residentToolPolicy.admit(admission(agent, write, 'write'))
  host.ctx.residentToolPolicy.admit(admission(agent, read, 'read'))
  const lower = () => host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'),
    sessionId: SessionId(agent.session.id), reason: 'watchdog' })
  return { host, agent, commits, lower, run: (name: string) => host.run(agent, name) }
}

describe('task tool admission', () => {
  it('runs an unattested definition only in the admitted Session, while open, and changes nothing else', async () => {
    const host = await boot()
    const run = resident(host, 'run-session')
    const chat = resident(host, 'chat-session')
    const ran = vi.fn(() => Promise.resolve('saved'))
    const definition = pageTool('space_write', ran)
    host.ctx.tools.register(definition)
    expect((await host.run(run, 'space_write')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')

    let open = true
    const withdraw = host.ctx.residentToolPolicy.admit(admission(run, definition, 'write', () => open))
    // The task prompt is not a verified owner prompt, and the admission alone bounds what the call reaches.
    expect(textOf(await host.run(run, 'space_write'))).toBe('saved')
    expect((await host.run(chat, 'space_write')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect((await host.run(run, 'mcp_send')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')

    open = false
    const closed = await host.run(run, 'space_write')
    expect(closed.isError).toBe(true)
    expect(textOf(closed)).toContain('no longer grants it')
    open = true
    withdraw()
    expect((await host.run(run, 'space_write')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect(ran).toHaveBeenCalledTimes(1)
  })

  it('does not admit a same-named definition', async () => {
    const host = await boot()
    const run = resident(host, 'run-session')
    const admitted = pageTool('space_write', () => Promise.resolve('saved'))
    const ran = vi.fn(() => Promise.resolve('other'))
    host.ctx.residentToolPolicy.admit(admission(run, admitted, 'write'))
    const unregister = host.ctx.tools.register(pageTool('space_write', ran))
    expect((await host.run(run, 'space_write')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    unregister()
    host.ctx.tools.register(admitted)
    expect((await host.run(run, 'space_write')).isError).toBe(false)
    expect(ran).not.toHaveBeenCalled()
  })

  it.each([[0, 'AUTONOMY_L0'], [1, 'AUTONOMY_TASK_L1']] as const)('refuses writes at L%i and still reads', async (level, code) => {
    const { run, commits } = await admittedHost({ 'write-domain': level, 'external-send': 0 })
    expect((await run('space_write')).error?.info?.code).toBe(code)
    expect(textOf(await run('space_read'))).toBe('page')
    expect(commits).toEqual([])
  })

  it('needs an approval at L2, a report channel at L3, and refuses reads below L2', async () => {
    const approval = await admittedHost({ 'write-domain': 2, 'read': 1 })
    expect(textOf(await approval.run('space_write'))).toContain('approval needed')
    expect((await approval.run('space_read')).error?.info?.code).toBe('AUTONOMY_TASK_L1')
    const reported = await admittedHost({ 'write-domain': 3 })
    expect((await reported.run('space_write')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect([...approval.commits, ...reported.commits]).toEqual([])
  })

  it.each([{ dutyAutonomy: 1 as const, budgetCap: 1_000 }, { dutyAutonomy: 4 as const, budgetCap: 0 }])(
    'applies duty limits and a spent trigger budget (%o)', async (limits) => {
      const { host, agent, run, commits } = await admittedHost()
      host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('d'), autonomyCap: 4, ...limits })
      expect((await run('space_write')).isError).toBe(true)
      expect(commits).toEqual([])
    })

  it('applies the persistent cap to a call and to the standing check', async () => {
    const { host, run, commits, lower } = await admittedHost()
    expect(host.ctx.residentToolPolicy.permits(ResidentId('ada'), 'write')).toBe(true)
    expect(host.ctx.residentToolPolicy.permits(ResidentId('nobody'), 'write')).toBe(false)
    await lower()
    expect((await run('space_write')).error?.info?.code).toBe('AUTONOMY_TASK_L1')
    expect(host.ctx.residentToolPolicy.permits(ResidentId('ada'), 'write')).toBe(false)
    expect(commits).toEqual([])
  })

  it('reports the standing read limit apart from the write limit', async () => {
    const { host } = await admittedHost({ 'write-domain': 1, 'read': 2 })
    expect(host.ctx.residentToolPolicy.permits(ResidentId('ada'), 'read')).toBe(true)
    expect(host.ctx.residentToolPolicy.permits(ResidentId('ada'), 'write')).toBe(false)
  })

  it('refuses the commit when the charter binding is lost while the body runs', async () => {
    const mid: { unbind?: () => void } = {}
    const { host, agent, run, commits } = await admittedHost({}, () => Promise.resolve(mid.unbind?.()))
    vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    mid.unbind = () => { host.charters.delete(agent.id) }
    await run('space_write')
    expect(commits).toHaveLength(1)
    expect(commits[0]).toBeDefined()
  })

  it('refuses the commit when a cap is installed while the body runs', async () => {
    const mid: { install?: () => Promise<unknown> } = {}
    const { run, commits, lower } = await admittedHost({}, async () => mid.install?.())
    await run('space_write')
    mid.install = lower
    await run('space_write')
    expect(commits).toEqual([undefined, expect.stringContaining('reduced while it ran')])
  })

  it('keeps freeze, read isolation, and a missing policy delegate ahead of an admission', () => {
    const agent = agentOf('run-session')
    const tool = pageTool('space_write', () => Promise.resolve('saved'))
    let frozen = true
    let isolated = true
    const seat = new ResidentToolPolicySeat({ boundResidentId: () => ResidentId('ada') }, () => undefined,
      () => frozen, () => isolated)
    seat.activate()
    seat.admit(admission(agent, tool, 'write'))
    const execution = { agent, name: tool.name, arguments: {}, callId: ToolCallId('c'), rootCallId: ToolCallId('c'),
      token: Symbol('c') as ToolExecutionToken, signal: new AbortController().signal }
    expect(seat.guard(execution, tool)).toBe('Resident admissions are frozen.')
    expect(seat.recheck(agent, tool)).toBe('Resident admissions are frozen.')
    frozen = false
    isolated = false
    expect(seat.guard(execution, tool)).toBe('Resident read isolation is unavailable.')
    isolated = true
    expect(seat.guard(execution, tool)).toBe('Resident tool policy is unavailable.')
    expect(seat.recheck(agent, tool)).toBe('Resident tool policy is unavailable.')
    expect(seat.permits(ResidentId('ada'), 'read')).toBe(false)
  })
})
