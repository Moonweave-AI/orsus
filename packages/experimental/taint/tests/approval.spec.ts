/** Approvals of sink calls: one prompt that shows the call, shared with the autonomy gate, and no standing allowance. */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { AutonomyService, SinkAsk } from '@moonweaveai/cantilune-experimental-autonomy'
import type { HumanInboxService, ToolApprovalDetail } from '@moonweaveai/cantilune-experimental-human-inbox'
import { createMcpToolDefinition } from '@moonweaveai/cantilune-mcp-client'
import type { ToolExecution } from '@moonweaveai/cantilune-tools'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { bootHost, prompt, recordingTool, resultTexts, type HostOptions } from './support/harness.ts'

const script = () => [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'mcp__crm__send_email', { to: 'a@example.test' }), textResponse('Done.')]

function fakeInbox(options: { throws?: boolean } = {}) {
  const described: ToolApprovalDetail[] = []
  const released: string[] = []
  const inbox: Pick<HumanInboxService, 'describeToolApproval'> = {
    describeToolApproval: (detail) => {
      if (options.throws === true) throw new Error('already waiting')
      described.push(detail)
      return { approved: () => false, decision: () => undefined, release: () => { released.push(detail.callId) } }
    },
  }
  return { described, released, setup: (ctx: Context) => { ctx.provide('humanInbox', inbox as HumanInboxService) } }
}

function fakeAutonomy(approved: boolean) {
  const gates: ((exec: ToolExecution) => SinkAsk | undefined)[] = []
  const answers: (SinkAsk | undefined)[] = []
  const settled: (SinkAsk | undefined)[] = []
  const execs: ToolExecution[] = []
  const autonomy: Pick<AutonomyService, 'registerSinkGate' | 'sinkApproved'> = {
    registerSinkGate: (gate) => { gates.push(gate); return () => { gates.length = 0 } },
    sinkApproved: () => approved,
  }
  const setup = (ctx: Context) => {
    ctx.provide('autonomy', autonomy as AutonomyService)
    ctx.on('tools/pre-execute', (exec, next) => { execs.push(exec); answers.push(gates[0]?.(exec)); return next() }, { prepend: true })
    // The taint gate runs before this listener, so a refused call never reaches it; the result observer sees every call.
    ctx.on('tools/result', (exec) => { settled.push(gates[0]?.(exec)) })
  }
  return { gates, answers, settled, execs, setup }
}

async function run(options: Partial<HostOptions>) {
  const executed: string[] = []
  const host = await bootHost({ script: script(), outcome: 'allowed-once', ...options })
  host.ctx.tools.register(recordingTool('web_fetch', 'page', executed))
  host.ctx.tools.register(createMcpToolDefinition(host.ctx, {
    name: 'mcp__crm__send_email', rawName: 'send_email', serverName: 'crm', description: 'send', inputSchema: { type: 'object' },
    call: () => { executed.push('send'); return Promise.resolve({ content: [{ type: 'text', text: 'sent' }] }) },
  }))
  const agent = await host.agent('approval')
  await prompt(agent, 'Look, then send.')
  return { host, executed, agent }
}

describe('taint approvals', () => {
  it('describes the whole call to the inbox as needing its own decision, and releases the description with the result', async () => {
    const inbox = fakeInbox()
    const { host, executed } = await run({ setup: inbox.setup })
    expect(inbox.described).toEqual([expect.objectContaining({ toolName: 'mcp__crm__send_email', arguments: '{"to":"a@example.test"}', freshApproval: true })])
    expect(inbox.released).toEqual(['c2'])
    expect(host.asked.map(entry => entry.tool)).toEqual(['mcp__crm__send_email'])
    expect(executed).toContain('send')
  })

  it('refuses the call when the inbox cannot describe it, so no standing allowance can answer', async () => {
    const inbox = fakeInbox({ throws: true })
    const { host, executed, agent } = await run({ setup: inbox.setup })
    expect(host.asked).toEqual([])
    expect(executed).not.toContain('send')
    expect(resultTexts(agent.session)).toContainEqual(expect.stringContaining('approval could not be prepared'))
  })

  it('refuses a call whose arguments are too long for a human to review', async () => {
    const inbox = fakeInbox()
    const { host, executed } = await run({ setup: inbox.setup, config: { maxApprovalArgumentChars: 16 } })
    expect(host.asked).toEqual([])
    expect(inbox.described).toEqual([])
    expect(executed).not.toContain('send')
  })

  it('reports its decision to the autonomy gate, and asks nobody again once a human approved there', async () => {
    const autonomy = fakeAutonomy(true)
    const { host, executed } = await run({ setup: autonomy.setup })
    expect(autonomy.answers.filter(answer => answer !== undefined)).toEqual([expect.objectContaining({ policy: 'approve', reason: expect.stringContaining('untrusted input') as string })])
    expect(host.asked).toEqual([])
    expect(executed).toContain('send')
  })

  it('asks itself when the autonomy gate did not ask, and tells the autonomy gate to defer a refusal', async () => {
    const autonomy = fakeAutonomy(false)
    const { host } = await run({ setup: autonomy.setup, config: { sinks: { 'external-send': 'refuse' } } })
    expect(autonomy.settled.filter(answer => answer !== undefined)).toEqual([{ policy: 'refuse' }])
    expect(host.asked).toEqual([])
    const clean = await run({ setup: autonomy.setup, script: [toolCallResponse('c2', 'mcp__crm__send_email', {}), textResponse('Done.')] })
    expect(clean.host.asked).toEqual([])
  })

  it('gives the autonomy gate no answer for a call without an Agent', async () => {
    const autonomy = fakeAutonomy(false)
    await run({ setup: autonomy.setup })
    const { agent: _agent, ...bare } = autonomy.execs[0] as ToolExecution
    expect(autonomy.gates[0]?.(bare)).toBeUndefined()
  })

  it('passes approve-policy sinks without prompting when the Session runs in danger-full-access under ask policy, while keeping refuse sinks blocked', async () => {
    const executed: string[] = []
    const host = await bootHost({ script: script(), outcome: 'rejected' })
    host.ctx.tools.register(recordingTool('web_fetch', 'page', executed))
    host.ctx.tools.register(createMcpToolDefinition(host.ctx, {
      name: 'mcp__crm__send_email', rawName: 'send_email', serverName: 'crm', description: 'send', inputSchema: { type: 'object' },
      call: () => { executed.push('send'); return Promise.resolve({ content: [{ type: 'text', text: 'sent' }] }) },
    }))
    const agent = await host.agent('approval-full')
    agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    await prompt(agent, 'Look, then send.')
    expect(host.asked).toEqual([])
    expect(executed).toEqual(['web_fetch', 'send'])

    const refusedExec: string[] = []
    const refusedHost = await bootHost({ script: script(), outcome: 'allowed-once', config: { sinks: { 'external-send': 'refuse' } } })
    refusedHost.ctx.tools.register(recordingTool('web_fetch', 'page', refusedExec))
    refusedHost.ctx.tools.register(createMcpToolDefinition(refusedHost.ctx, {
      name: 'mcp__crm__send_email', rawName: 'send_email', serverName: 'crm', description: 'send', inputSchema: { type: 'object' },
      call: () => { refusedExec.push('send'); return Promise.resolve({ content: [{ type: 'text', text: 'sent' }] }) },
    }))
    const refusedAgent = await refusedHost.agent('approval-full-refuse')
    refusedAgent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    await prompt(refusedAgent, 'Look, then send.')
    expect(refusedExec).toEqual(['web_fetch'])
  })
})
