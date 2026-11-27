import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import LlmRuntime, { createUserMessage, LlmAdapter, ToolCallId, type StreamChunk } from '@moonweaveai/dsh-llm'
import { SessionId } from '@moonweaveai/dsh-session'
import SessionProjectionRegistry from '@moonweaveai/dsh-session-projection'
import AgentRegistry, { type Agent } from '@moonweaveai/dsh-agent'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import type { AutonomyTurnToken } from '../src/index.ts'
import { boot, charter, turnToken } from './harness.ts'

async function loopHost(emitRead = false) {
  const host = await boot()
  const { ctx } = host
  const read = vi.fn(() => Promise.resolve('local data'))
  const tool: ToolDefinition = {
    name: 'inspect_local', description: 'Inspect local state', parameters: {},
    output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'local data' }] },
    execute: read,
  }
  ctx.tools.register(tool)
  host.ctx.tools.attestEffect(tool, { plugin: '@test/read', effect: 'read' })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })

  class LocalAdapter extends LlmAdapter {
    requests = 0
    async *stream(): AsyncGenerator<StreamChunk> {
      this.requests += 1
      if (emitRead && this.requests === 2) {
        const id = ToolCallId('lifetime-read')
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name: tool.name, argumentsDelta: '{}' }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: tool.name, arguments: '{}' } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'done' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  const adapter = new LocalAdapter()
  ctx.llm.registerAdapter(['local-test'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('lifetime'), { provider: 'local-test', model: 'fixture' })
  host.bind(agent, charter())
  return { ...host, agent, adapter, read, tool }
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function message(text: string) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

describe('committed turn lifetime', () => {
  it.each(['aborted', 'error'] as const)('invalidates the producer token at the actual %s turn commit', async (kind) => {
    // oxlint-disable-next-line typescript/unbound-method -- The harness members are closures that use no receiver.
    const { ctx, service, agent, adapter, read, tool, run } = await loopHost()
    let token: AutonomyTurnToken | undefined
    let verifiedBeforeEnd: boolean | undefined
    let outcome: string | undefined
    let visibleTokenAtEnd: AutonomyTurnToken | undefined
    let lateTrustAccepted: boolean | undefined
    ctx.on('agent/pre-step', ({ agent: subject }) => {
      expect(subject).toBe(agent)
      token = turnToken(service, agent.session)
      verifiedBeforeEnd = service.noteInput(agent.session, token, 'verified')
      if (kind === 'aborted') agent.cancel({ kind: 'user' })
      throw new Error('stop in pre-step')
    })
    ctx.on('session/event', (session, event) => {
      if (session !== agent.session || event.type !== 'turn/end' || token === undefined) return
      outcome = event.data.reason.kind
      visibleTokenAtEnd = service.turnToken(session)
      lateTrustAccepted = service.noteInput(session, token, 'verified')
    }, { prepend: true })

    const idle = waitForIdle(ctx, agent)
    agent.followup(message('first'))
    await idle
    expect(verifiedBeforeEnd).toBe(true)
    expect(outcome).toBe(kind)
    expect(visibleTokenAtEnd).toBeUndefined()
    expect(lateTrustAccepted).toBe(false)
    expect(adapter.requests).toBe(0)
    expect(service.turnToken(agent.session)).toBeUndefined()
    expect(service.bindTurn(agent.session, token!, { taskOverride: 4 })).toBe(false)
    expect((await run(agent, tool.name)).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps authority for a real next step steered by a turn-stopping listener', async () => {
    const { ctx, service, agent, adapter, read } = await loopHost(true)
    let initial: AutonomyTurnToken | undefined
    let observed: AutonomyTurnToken | undefined
    let steered = false
    ctx.on('agent/inbox/claimed', ({ agent: subject }) => {
      if (subject !== agent || initial !== undefined) return
      initial = turnToken(service, agent.session)
      service.noteInput(agent.session, initial, 'verified')
    })
    ctx.on('agent/turn-stopping', ({ agent: subject }) => {
      if (subject !== agent || steered) return
      observed = service.turnToken(agent.session)
      steered = true
      agent.steer(message('one more step'))
    })

    const idle = waitForIdle(ctx, agent)
    agent.followup(message('first'))
    await idle
    expect(steered).toBe(true)
    expect(initial).toBeDefined()
    expect(observed).toBe(initial)
    expect(adapter.requests).toBe(3)
    expect(read).toHaveBeenCalledOnce()
    expect(service.turnToken(agent.session)).toBeUndefined()
  })

  it('rejects a prior turn token after the next turn opens on the same Session', async () => {
    const host = await boot()
    const session = host.ctx.sessions.create(SessionId('new-generation'))
    session.append('turn/start', { turn: 1 })
    const prior = turnToken(host.service, session)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    const current = turnToken(host.service, session)
    expect(current).not.toBe(prior)
    expect(host.service.noteInput(session, prior, 'verified')).toBe(false)
    expect(host.service.bindTurn(session, prior, { taskOverride: 0 })).toBe(false)
    expect(host.service.noteInput(session, current, 'verified')).toBe(true)
  })
})
