/** A task owner's admission of exact definitions passes the resident policy in one Session only. */
import { describe, expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import { ResidentToolPolicySeat } from '@moonweaveai/dsh-experimental-resident'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import type { ToolExecutionToken } from '@moonweaveai/dsh-tools'
import { ResidentId, agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'
import type { Agent } from '@moonweaveai/dsh-agent'

function resident(host: Host, id: string): Agent {
  const agent = agentOf(id, host.ctx)
  host.bind(agent, charter())
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

function pageTool(name: string, ran: () => Promise<string>): ToolDefinition {
  return { name, description: 'Save a task page', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: ran }
}

describe('task tool admission', () => {
  it('runs an unattested definition only in the admitted Session, while open, and changes nothing else', async () => {
    const host = await boot()
    const run = resident(host, 'run-session')
    const chat = resident(host, 'chat-session')
    const ran = vi.fn(() => Promise.resolve('saved'))
    const definition = pageTool('space_write', ran)
    host.ctx.tools.register(definition)
    expect((await host.run(run, 'space_write')).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')

    let open = true
    const withdraw = host.ctx.residentToolPolicy.admit({ sessionId: run.session.id, residentId: ResidentId('ada'),
      tools: [definition], open: () => open })
    expect(textOf(await host.run(run, 'space_write'))).toBe('saved')
    expect((await host.run(chat, 'space_write')).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')
    expect((await host.run(run, 'mcp_send')).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')

    open = false
    const closed = await host.run(run, 'space_write')
    expect(closed.isError).toBe(true)
    expect(textOf(closed)).toContain('no longer grants it')
    open = true
    withdraw()
    expect((await host.run(run, 'space_write')).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')
    expect(ran).toHaveBeenCalledTimes(1)
  })

  it('does not admit a same-named definition or another resident', async () => {
    const host = await boot()
    const run = resident(host, 'run-session')
    const admitted = pageTool('space_write', () => Promise.resolve('saved'))
    const ran = vi.fn(() => Promise.resolve('other'))
    host.ctx.residentToolPolicy.admit({ sessionId: run.session.id, residentId: ResidentId('ada'), tools: [admitted], open: () => true })
    const unregister = host.ctx.tools.register(pageTool('space_write', ran))
    expect((await host.run(run, 'space_write')).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')
    unregister()
    host.ctx.tools.register(admitted)
    host.ctx.residentToolPolicy.admit({ sessionId: run.session.id, residentId: ResidentId('other'), tools: [], open: () => true })
    expect((await host.run(run, 'space_write')).isError).toBe(false)
    expect(ran).not.toHaveBeenCalled()
  })

  it('keeps freeze and read isolation ahead of an admission', () => {
    const agent = agentOf('run-session')
    const tool = pageTool('space_write', () => Promise.resolve('saved'))
    let frozen = true
    let isolated = true
    const seat = new ResidentToolPolicySeat({ boundResidentId: () => ResidentId('ada') }, () => undefined,
      () => frozen, () => isolated)
    seat.activate()
    seat.admit({ sessionId: agent.session.id, residentId: ResidentId('ada'), tools: [tool], open: () => true })
    const execution = { agent, name: tool.name, arguments: {}, callId: ToolCallId('c'), rootCallId: ToolCallId('c'),
      token: Symbol('c') as ToolExecutionToken, signal: new AbortController().signal }
    expect(seat.guard(execution, tool)).toBe('Resident admissions are frozen.')
    frozen = false
    isolated = false
    expect(seat.guard(execution, tool)).toBe('Resident read isolation is unavailable.')
    isolated = true
    expect(seat.guard(execution, tool)).toBeUndefined()
  })
})
