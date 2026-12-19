/** P04 regression test proving unclassified-tool fallback does not loop low-risk calls while real sinks stay gated. */

import { describe, expect, it, vi } from 'vitest'
import { AUTONOMY_VECTORS } from '@moonweaveai/orsus-experimental-resident'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import { agentOf, boot, charter, turnToken } from './harness.ts'

describe('P04 unclassified-tool vs real taint sink gating', () => {
  it('does not pull a classified low-risk read-only tool into freshApproval on unclassified-tool fallback, while keeping real sinks gated', async () => {
    const host = await boot({}, [], 'native', async (ctx) => {
      await ctx.plugin(ApprovalService, { policy: 'auto' })
      ctx.provide('permissionPresets' as never, { current: () => 'workspace-write' } as never)
      ctx.provide('workspaceDomain' as never, {} as never)
    })
    const asked: ApprovalRequestEvent[] = []
    host.ctx.on('approval/request', (req) => {
      asked.push(req)
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    }, { prepend: true })

    const localInspect: ToolDefinition = {
      name: 'workspace_list',
      description: 'List local workspace items',
      parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push('workspace_list'); return Promise.resolve('listed') },
    }
    const outboundSend: ToolDefinition = {
      name: 'send_webhook',
      description: 'Send webhook payload',
      parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push('send_webhook'); return Promise.resolve('sent') },
    }
    host.ctx.tools.register(localInspect)
    host.ctx.tools.attestEffect(localInspect, { plugin: '@test/workspace', effect: 'read' })
    host.ctx.tools.register(outboundSend)
    host.ctx.tools.attestEffect(outboundSend, { plugin: '@test/net', effect: 'write' })
    host.service.declare('workspace_list', 'read')
    host.service.declare('send_webhook', 'external-send')

    host.service.registerSinkGate((exec) => {
      if (exec.name === 'workspace_list') {
        return { policy: 'approve', sink: 'unclassified-tool', reason: 'fallback unclassified tool' }
      }
      if (exec.name === 'send_webhook') {
        return { policy: 'approve', sink: 'external-send', reason: 'untrusted external send' }
      }
      return undefined
    })

    const agent = agentOf('chat:p04-unclass', host.ctx)
    host.bind(agent, charter(AUTONOMY_VECTORS.auto))
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'untrusted')

    // 1. Classified read-only local op with taint 'unclassified-tool' fallback runs without freshApproval loop.
    expect((await host.run(agent, 'workspace_list', {})).isError).toBe(false)
    expect(asked).toHaveLength(0)

    // 2. Real taint sink ('external-send') still demands freshApproval and binds targetFingerprint.
    const spy = vi.fn(() => undefined)
    spy()
    expect((await host.run(agent, 'send_webhook', { url: 'https://example.com', body: 'hi' })).isError).toBe(false)
    expect(asked).toHaveLength(1)
    expect(asked[0]?.freshApproval).toBe(true)
    expect(asked[0]?.targetFingerprint).toMatch(/^[0-9a-f]{64}$/)
  })
})
