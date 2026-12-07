/** Plugin wiring on a Host without a Session registry, with a bus that records the trust source. */

import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { AgentBusService, BusTrustSource } from '@moonweaveai/cantilune-experimental-agent-bus'
import { SessionId } from '@moonweaveai/cantilune-session'
import type SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import type { ToolRuntime } from '@moonweaveai/cantilune-tools'
import * as Taint from '../src/index.ts'
import { bootHost, observations, prompt, recordingTool } from './support/harness.ts'
import { mountFileTools } from './support/files.ts'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

describe('taint plugin', () => {
  it('stamps nothing for a Session that is not registered, and loads without a Session registry', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    let source: BusTrustSource | undefined
    const projections: Pick<SessionProjectionRegistry, 'register'> = { register: () => () => undefined }
    const bus: Pick<AgentBusService, 'registerTrustSource'> = { registerTrustSource: (registered) => { source = registered; return () => undefined } }
    const tools: Partial<ToolRuntime> = {}
    ctx.provide('sessionProjections', projections as SessionProjectionRegistry)
    ctx.provide('tools', tools as ToolRuntime)
    ctx.provide('agentBus', bus as AgentBusService)
    await ctx.plugin(Taint)
    expect(source?.(SessionId('ghost'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('treats an owner prompt as a person\'s own input for every Session', async () => {
    const host = await bootHost({})
    expect(host.ctx.waterfall('api-session/records-owner-prompt', SessionId('any'), () => false)).toBe(true)
  })

  it('keeps an untrusted file label in memory when the durable write fails', async () => {
    const executed: string[] = []
    const host = await bootHost({
      configure: cwd => ({ trustedFileRoots: [cwd] }),
      setup: ctx => mountFileTools(ctx),
      script: [
        toolCallResponse('w0', 'web_fetch', {}), toolCallResponse('w1', 'write', { file_path: 'notes.md', content: 'x' }), textResponse('Saved.'),
        toolCallResponse('r1', 'read', { file_path: 'notes.md' }), textResponse('Read.'),
      ],
    })
    host.ctx.tools.register(recordingTool('web_fetch', 'page', executed))
    await host.ctx.storageDomain.closeAll()
    const agent = await host.agent('durable')
    await prompt(agent, 'Save.')
    await prompt(agent, 'Read.')
    expect(observations(agent.session).map(entry => entry.join(':'))).toContain('read:untrusted:file')
  })
})
