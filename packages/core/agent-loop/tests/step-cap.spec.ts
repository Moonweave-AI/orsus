/** The per-turn step cap, blocked-turn codes, and the tool effect kind on `tool/result`. */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime, { createUserMessage } from '@moonweaveai/cantilune-llm'
import SessionStore, { SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { defineContentToolFixture, type ToolEffectAttestation } from '@moonweaveai/cantilune-tools'
import AgentRegistry, { type PreStepDecision } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

async function harness(adapter: MockAdapter, maxStepsPerTurn?: number) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [], ...maxStepsPerTurn === undefined ? {} : { maxStepsPerTurn } })
  ctx.llm.registerAdapter(['mock'], adapter)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

const prompt = createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } })

/** An attestation that names its plugin and effect, as opposed to the intrinsic marker. */
type PlainAttestation = Extract<ToolEffectAttestation, { readonly intrinsic?: undefined }>

function toolWithAttestation(ctx: Context, name: string, attestation?: PlainAttestation): void {
  const definition = defineContentToolFixture({
    name, description: name, parameters: {},
    async execute() { return [{ type: 'text', text: 'ok' }] },
  })
  ctx.tools.register(definition)
  if (attestation !== undefined) ctx.tools.attestEffect(definition, attestation)
}

describe('per-turn step cap', () => {
  it('ends a turn that would take another step with a step-cap reason and leaves later turns usable', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('c1', 't', {}),
      toolCallResponse('c2', 't', {}),
      textResponse('never reached'),
    ])
    const ctx = await harness(adapter, 2)
    toolWithAttestation(ctx, 't')
    const agent = await ctx.agentLoop.create(SessionId('cap'), { provider: 'mock', model: 'mock' })
    agent.followup(prompt)
    await agent.whenIdle()
    const ends = agent.session.snapshotEvents().filter(event => event.type === 'turn/end')
    expect(ends.map(event => event.data.reason)).toEqual([{ kind: 'step-cap', limit: 2 }])
    expect(adapter.requests).toHaveLength(2)
  })

  it('does not stop a turn that finishes within the cap', async () => {
    const adapter = new MockAdapter([toolCallResponse('c1', 't', {}), textResponse('done')])
    const ctx = await harness(adapter, 2)
    toolWithAttestation(ctx, 't')
    const agent = await ctx.agentLoop.create(SessionId('within'), { provider: 'mock', model: 'mock' })
    agent.followup(prompt)
    await agent.whenIdle()
    const ends = agent.session.snapshotEvents().filter(event => event.type === 'turn/end')
    expect(ends.map(event => event.data.reason)).toEqual([{ kind: 'completed' }])
  })

  it('is unbounded when the cap is omitted', async () => {
    const adapter = new MockAdapter([toolCallResponse('c1', 't', {}), toolCallResponse('c2', 't', {}), toolCallResponse('c3', 't', {}), textResponse('done')])
    const ctx = await harness(adapter)
    expect(ctx.agentLoop.config.maxStepsPerTurn.get()).toBeUndefined()
    toolWithAttestation(ctx, 't')
    const agent = await ctx.agentLoop.create(SessionId('open'), { provider: 'mock', model: 'mock' })
    agent.followup(prompt)
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(4)
  })
})

describe('blocked turn code', () => {
  it('records the rejecting listener code and omits it otherwise', async () => {
    const adapter = new MockAdapter([textResponse('unused')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(SessionId('blocked'), { provider: 'mock', model: 'mock' })
    let code: string | undefined = 'POLICY'
    ctx.on('agent/pre-step', (): Promise<PreStepDecision> => Promise.resolve(code === undefined ? { kind: 'reject' } : { kind: 'reject', code }))
    const reasons: unknown[] = []
    ctx.on('session/event', (_session, event: SessionEvent) => { if (event.type === 'turn/end') reasons.push(event.data.reason) })
    agent.followup(prompt)
    await agent.whenIdle()
    code = undefined
    agent.followup(prompt)
    await agent.whenIdle()
    expect(reasons).toEqual([{ kind: 'blocked', code: 'POLICY' }, { kind: 'blocked' }])
  })
})

describe('tool effect kind on tool/result', () => {
  async function resultKinds(attestation?: PlainAttestation): Promise<unknown[]> {
    const adapter = new MockAdapter([toolCallResponse('c1', 't', {}), textResponse('done')])
    const ctx = await harness(adapter)
    toolWithAttestation(ctx, 't', attestation)
    const agent = await ctx.agentLoop.create(SessionId('kind'), { provider: 'mock', model: 'mock' })
    agent.followup(prompt)
    await agent.whenIdle()
    return agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.effectKind] : [])
  }

  it('uses the attested kind, else the effect, else nothing', async () => {
    expect(await resultKinds({ plugin: 'p', effect: 'write', kind: 'run' })).toEqual(['run'])
    expect(await resultKinds({ plugin: 'p', effect: 'read' })).toEqual(['read'])
    expect(await resultKinds({ plugin: 'p', effect: () => 'write' })).toEqual(['write'])
    expect(await resultKinds()).toEqual([undefined])
  })

  it('records nothing for arguments the effect function cannot classify', async () => {
    expect(await resultKinds({ plugin: 'p', effect: () => { throw new Error('unclassifiable') } })).toEqual([undefined])
  })
})
