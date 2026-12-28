/** Every-turn memory in ordinary Work Sessions, through a real agent loop and a scripted model. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { resolveCanonicalMemoryScopes, type MemoryBundle } from '@moonweaveai/orsus-experimental-memory'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { Config, MemoryToolError } from '../src/index.ts'
import { resolveMemoryCaller } from '../src/caller.ts'
import { claimedPromptText, conversationScope, MEMORY_RECALL_SOURCE } from '../src/conversation.ts'
import { runTurn, setup, teardown } from './harness.ts'

afterEach(teardown)

const ownerSource = { kind: 'user', rpcId: 'owner-prompt', ownerEntry: true } as const
const RECALLED = '<memory>The deployment freeze window is Thursdays at 16:00 UTC.</memory>'
const bundle: MemoryBundle = {
  facts: [], episodes: [], contradictions: [], trustFloor: 'verified', tokens: 12, omitted: 0, renderedContext: RECALLED,
}

async function ownerTurn(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: ownerSource }))
  await agent.whenIdle()
}

async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function loggedRecallSources(agent: Agent) {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === MEMORY_RECALL_SOURCE
    ? [event.data.source]
    : [])
}

function loggedRecallTexts(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === MEMORY_RECALL_SOURCE
    ? event.data.content.flatMap(part => part.type === 'text' ? [part.text] : [])
    : [])
}

describe('conversation memory', () => {
  it('enables saving and recall by default', () => {
    expect(Config({})).toMatchObject({ retainConversationTurns: true, recallIntoPrompt: true, memoryRecallBudgetMs: 15_000 })
  })

  it('publishes a completed owner turn to the owner global scope', async () => {
    const fixture = await setup([textResponse('Noted: Thursdays at 16:00 UTC.')], {}, false)
    const { retain } = fixture

    await ownerTurn(fixture.agent, 'Our deployment freeze window is Thursdays at 16:00 UTC.')
    await vi.waitFor(() => { expect(retain).toHaveBeenCalledOnce() })

    const [scope, session, sources] = retain.mock.calls[0]!
    expect(scope).toEqual({ layer: 'global', id: 'default' })
    expect(session).toBe(fixture.agent.session.id)
    expect(sources.map(source => [source.role, source.text])).toEqual([
      ['user', 'Our deployment freeze window is Thursdays at 16:00 UTC.'],
      ['assistant', 'Noted: Thursdays at 16:00 UTC.'],
    ])
  })

  it('keeps the person text but not a reply that followed a tool call', async () => {
    const fixture = await setup([
      toolCallResponse('c1', 'memory_recall', { query: 'freeze' }),
      textResponse('Thursdays.'),
    ], {}, false)
    const { retain } = fixture

    await ownerTurn(fixture.agent, 'When is the freeze?')
    await vi.waitFor(() => { expect(retain).toHaveBeenCalledOnce() })

    expect(retain.mock.calls[0]![2].map(source => source.role)).toEqual(['user'])
  })

  it('saves nothing from a prompt the owner did not enter', async () => {
    const fixture = await setup([textResponse('ok')], {}, false)
    const { retain } = fixture

    await runTurn(fixture.agent, 'relayed request')
    await settle()

    expect(retain).not.toHaveBeenCalled()
  })

  it('leaves owned Sessions to a Resident provider that only reports ownership', async () => {
    const fixture = await setup([textResponse('ok')], {}, true)
    const { retain } = fixture
    const compile = vi.spyOn(fixture.memory, 'compileLayered')

    await ownerTurn(fixture.agent, 'Our deployment freeze window is Thursdays.')
    await settle()

    expect(retain).not.toHaveBeenCalled()
    expect(compile).not.toHaveBeenCalled()
  })

  it('logs memory recalled for the prompt once, ahead of every request of the turn', async () => {
    const fixture = await setup([
      toolCallResponse('c1', 'memory_recall', { query: 'freeze' }),
      textResponse('Thursdays at 16:00 UTC.'),
    ], {}, false)
    const compile = vi.spyOn(fixture.memory, 'compileLayered').mockResolvedValue(bundle)

    await ownerTurn(fixture.agent, 'When is the deployment freeze window?')

    expect(compile).toHaveBeenCalledOnce()
    expect(compile.mock.calls[0]![0]).toMatchObject({
      query: 'When is the deployment freeze window?', limit: 8, recordUse: false, includeProcedures: true,
    })
    expect(fixture.adapter.requests).toHaveLength(2)
    for (const request of fixture.adapter.requests) expect(JSON.stringify(request.messages)).toContain('Thursdays at 16:00 UTC.</memory>')
    expect(JSON.stringify(fixture.adapter.requests[0])).toContain('call memory_recall when the person refers to')
    expect(loggedRecallTexts(fixture.agent)).toEqual([RECALLED])
    expect(loggedRecallSources(fixture.agent)).toEqual([{
      kind: MEMORY_RECALL_SOURCE, trust: 'internal', form: 'snapshot', sections: [{ name: MEMORY_RECALL_SOURCE, text: RECALLED }],
    }])
  })

  it('logs recalled memory as untrusted when any recalled item is untrusted', async () => {
    const fixture = await setup([textResponse('ok')], {}, false)
    vi.spyOn(fixture.memory, 'compileLayered').mockResolvedValue({ ...bundle, trustFloor: 'untrusted' })

    await ownerTurn(fixture.agent, 'When is the deployment freeze window?')

    expect(loggedRecallSources(fixture.agent).map(source => source.trust)).toEqual(['untrusted'])
  })

  it('goes without memory after a recall that does not answer, says so once, and asks again next turn', async () => {
    const fixture = await setup([textResponse('ok'), textResponse('again')], { memoryRecallBudgetMs: 100 }, false)
    const compile = vi.spyOn(fixture.memory, 'compileLayered').mockReturnValue(new Promise<MemoryBundle>(() => {}))

    await ownerTurn(fixture.agent, 'When is the deployment freeze window?')

    expect(fixture.adapter.requests).toHaveLength(1)
    expect(loggedRecallTexts(fixture.agent)).toEqual(['[memory] Memory did not answer within 0.1 s. This turn goes on without recalled memory.'])
    const request = compile.mock.calls[0]![0]
    expect(request.deadlineMs).toBe(100)
    expect(request.modelSteps).toBe(false)
    expect(request.signal?.aborted).toBe(true)

    compile.mockResolvedValue(bundle)
    await ownerTurn(fixture.agent, 'And now?')
    expect(loggedRecallTexts(fixture.agent).at(-1)).toBe(RECALLED)
  })

  it('continues the turn when recall or saving fails', async () => {
    const fixture = await setup([textResponse('ok')], {}, false)
    const { retain } = fixture
    retain.mockRejectedValue(new Error('storage closed'))
    vi.spyOn(fixture.memory, 'compileLayered').mockRejectedValue(new Error('search failed'))

    await ownerTurn(fixture.agent, 'Remember that I prefer short answers.')
    await vi.waitFor(() => { expect(retain).toHaveBeenCalledOnce() })

    expect(fixture.adapter.requests).toHaveLength(1)
    expect(loggedRecallTexts(fixture.agent)).toEqual([])
    expect(fixture.agent.session.snapshotEvents().some(event => event.type === 'assistant/message')).toBe(true)
  })

  it('turns off from configuration', async () => {
    const fixture = await setup([textResponse('ok')], { retainConversationTurns: false, recallIntoPrompt: false }, false)
    const { retain } = fixture
    const compile = vi.spyOn(fixture.memory, 'compileLayered')

    await ownerTurn(fixture.agent, 'Our deployment freeze window is Thursdays.')
    await settle()

    expect(retain).not.toHaveBeenCalled()
    expect(compile).not.toHaveBeenCalled()
  })

  it('saves nothing from a turn that did not complete', async () => {
    const fixture = await setup([], {}, false)
    const { retain } = fixture
    fixture.ctx.on('agent/pre-step', async () => ({ kind: 'reject', code: 'test-block' }))

    await ownerTurn(fixture.agent, 'Our deployment freeze window is Thursdays.')
    await settle()

    expect(retain).not.toHaveBeenCalled()
    expect(fixture.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'blocked' } } })
  })

  it('warns at load when the provider cannot store turns and keeps recall working', async () => {
    const fixture = await setup([textResponse('ok')], {}, false, false)
    expect('retainConversationTurn' in fixture.memory).toBe(false)
    const warnings = () => fixture.warnings.flatMap(message => message.args.filter((arg: unknown) => arg instanceof MemoryToolError))
    expect(warnings()).toEqual([expect.objectContaining({ code: 'MEMORY_TOOL_RETENTION_UNAVAILABLE' })])
    const compile = vi.spyOn(fixture.memory, 'compileLayered').mockResolvedValue(bundle)

    await ownerTurn(fixture.agent, 'When is the deployment freeze window?')
    await settle()

    expect(warnings()).toHaveLength(1)
    expect(fixture.retain).not.toHaveBeenCalled()
    expect(compile).toHaveBeenCalledOnce()
    expect(loggedRecallTexts(fixture.agent)).toEqual([RECALLED])
  })

  it('accepts a provider without retention support when turn retention is disabled', async () => {
    const { warnings: logged } = await setup([], { retainConversationTurns: false }, false, false)
    const warnings = logged.filter(message => message.args.some((arg: unknown) => arg instanceof MemoryToolError && arg.code === 'MEMORY_TOOL_RETENTION_UNAVAILABLE'))
    expect(warnings).toEqual([])
  })

  it('recalls for a task from another agent and for a timed task, not only for a person', () => {
    const from = (source: Parameters<typeof createUserMessage>[0]['source']) =>
      claimedPromptText([createUserMessage({ content: [{ type: 'text', text: 'what did we decide' }], source })])

    expect(from({ kind: 'agent-message' } as Parameters<typeof createUserMessage>[0]['source'])).toBe('what did we decide')
    expect(from({ kind: 'schedule' })).toBe('what did we decide')
  })

  it('recalls for a subagent too', async () => {
    const fixture = await setup([textResponse('ok')], {}, false)
    const compile = vi.spyOn(fixture.memory, 'compileLayered').mockResolvedValue(bundle)
    const child = await fixture.ctx.agentLoop.create(SessionId('child'), { provider: 'mock', model: 'mock' }, {
      parentSession: fixture.agent.session.id,
    })
    expect(child.session.header.parentSession).toBeDefined()

    await ownerTurn(child, 'What did we decide about the freeze?')

    expect(compile).toHaveBeenCalledOnce()
    expect(loggedRecallTexts(child)).toEqual([RECALLED])
  })

  it('reads the newest nonblank person prompt among claimed messages', () => {
    const context = createUserMessage({ content: [{ type: 'text', text: 'clock' }], source: { kind: 'runtime-context', form: 'snapshot', sections: [] } })
    const prompt = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

    expect(claimedPromptText([prompt('first'), prompt('  '), context])).toBe('first')
    expect(claimedPromptText([context])).toBeUndefined()
  })

  it('resolves a Session without a Resident link from its working directory', async () => {
    const fixture = await setup([], {}, false)

    const caller = await resolveMemoryCaller(new Context(), undefined, fixture.agent.session)

    expect(caller).toMatchObject({ isResident: false, sessionId: String(fixture.agent.session.id) })
    expect(caller.scopeInput.cwd).toBe(fixture.agent.session.header.cwd)
  })

  it('keeps a Space conversation in its Space and any other in the global scope', () => {
    expect(conversationScope(resolveCanonicalMemoryScopes({ sessionId: 's1', spaceId: 'research' }))).toEqual({ layer: 'space', id: 'research' })
    expect(conversationScope(resolveCanonicalMemoryScopes({ sessionId: 's1' }))).toEqual({ layer: 'global', id: 'default' })
  })
})
