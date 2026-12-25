import { expect, it, vi } from 'vitest'
import { FactId, type MemoryService } from '@moonweaveai/orsus-experimental-memory'
import { TopicKey } from '@moonweaveai/orsus-experimental-resident'
import { SessionId } from '@moonweaveai/orsus-session'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, prompt, threadsOf } from '../../resident/tests/threads-fixtures.ts'
import { MEMORY_RECALL_SOURCE } from '../src/conversation.ts'
import * as ToolMemory from '../src/index.ts'
import { call, textOf, toolCallSeqs } from './harness.ts'

it('records withdrawal requests for the resident’s current facts and returns one error for other facts', async () => {
  const disk = await makeDisk()
  const { ctx, clock } = await bootHost(disk)
  const owner = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
  const other = (await ctx.residents.provision(provisionRequest('Bob'), approval)).id
  const { id: session } = await ctx.residents.openThread(owner, TopicKey('main'))
  const agent = ctx.agents.get(session)
  if (agent === undefined) throw new Error('the resident thread has no live Agent')
  const memory = new InMemoryMemory(ctx, () => clock.now())
  await ctx.plugin(ToolMemory)

  const remember = (resident: typeof owner, validFrom = clock.now()) => memory.remember({
    resident, statement: 'A fact', entities: [], validFrom, source: { session, seq: 1 }, trust: 'internal',
  })
  const current = await remember(owner)
  const foreign = await remember(other)
  const future = await remember(owner, new Date(clock.now().getTime() + 1))
  const invalid = await remember(owner)
  await memory.invalidate(invalid, clock.now(), 'withdrawn', { kind: 'human', principal: approval.principal })

  const request = (factId: FactId) => call(ctx, agent, 'memory_request_forget', { factId, reason: 'Withdraw this.' })
  const first = await request(current)
  expect(first.isError, textOf(first)).toBe(false)
  const [seq] = toolCallSeqs(agent)
  expect(JSON.parse(textOf(first))).toMatchObject({ factId: current, status: 'pending' })
  const duplicate = await request(current)
  expect(JSON.parse(textOf(duplicate))).toMatchObject({ factId: current, status: 'already-pending' })
  const saved = Object.values(disk.media.records('resident', 'pending_forget_requests'))
  expect(saved).toEqual([expect.objectContaining({ fact: current, resident: owner, source: { session, seq } })])
  await expect(memory.hasCurrentFact(owner, current)).resolves.toBe(true)

  for (const factId of [FactId('missing'), foreign, future, invalid]) {
    const result = await request(factId)
    expect(result.isError).toBe(true)
    expect(textOf(result)).toBe('Error: No current fact matches this request.')
  }
  expect(Object.values(disk.media.records('resident', 'pending_forget_requests'))).toEqual(saved)
})

it('retains and recalls each externally bound Work Session turn while adopting resident work threads once', async () => {
  const retain = vi.fn<NonNullable<MemoryService['retainConversationTurn']>>().mockResolvedValue(undefined)
  const adopt = vi.fn<NonNullable<MemoryService['adoptWorkSessionSources']>>().mockResolvedValue(undefined)
  const recalledText = '<memory>Deployment freezes on Thursdays.</memory>'
  const host = await bootHost(await makeDisk(), {
    script: [textResponse('Noted.'), textResponse('Thursdays.'), textResponse('Done.')],
    setup: (ctx) => {
      const memory = new InMemoryMemory(ctx, () => new Date('2026-11-08T09:00:00.000Z'))
      memory.retainConversationTurn = retain
      memory.adoptWorkSessionSources = adopt
      memory.registerWorkSourceProjection = () => () => Promise.resolve()
      return Promise.resolve()
    },
  })
  const { ctx, adapter } = host
  const compile = vi.spyOn(ctx.memory, 'compileLayered').mockResolvedValue({
    facts: [], episodes: [], contradictions: [], trustFloor: 'internal', tokens: 12, omitted: 0, renderedContext: recalledText,
  })
  await ctx.plugin(ToolMemory)
  const { id: resident } = await ctx.residents.provision(provisionRequest('Ada'), approval)
  const session = SessionId('org-work-session')
  const external = await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' })
  ctx.effect(() => ctx.residentBindings.registerSessionBinding!(session, resident))
  expect(threadsOf(host, resident)).toEqual([])

  const prompts = ['Our deployment freeze is on Thursdays.', 'When does deployment freeze?']
  for (const query of prompts) await prompt(ctx, session, query)

  expect(compile.mock.calls.map(([request]) => request)).toEqual(prompts.map((query): unknown => expect.objectContaining({
    residentId: resident, spaceId: 'space-1', sessionId: session, query, recordUse: false,
  })))
  expect(adapter.requests).toHaveLength(2)
  for (const request of adapter.requests) expect(JSON.stringify(request.messages)).toContain(recalledText)
  expect(external.session.snapshotEvents().filter(event => event.type === 'user/message'
    && event.data.source.kind === MEMORY_RECALL_SOURCE)).toHaveLength(2)
  await vi.waitFor(() => { expect(retain).toHaveBeenCalledTimes(2) })
  const scope = { layer: 'agent', id: resident }
  expect(retain.mock.calls).toEqual(prompts.map(text => [scope, session, [expect.objectContaining({ role: 'user', text })]]))
  expect(adopt).not.toHaveBeenCalled()

  const thread = await ctx.residents.openThread(resident, TopicKey('work/deployment'))
  const threadPrompt = 'The deployment checklist is complete.'
  await prompt(ctx, thread.id, threadPrompt)
  await vi.waitFor(() => {
    expect(adopt).toHaveBeenCalledExactlyOnceWith(resident, thread.id, expect.arrayContaining([
      expect.objectContaining({ role: 'user', text: threadPrompt }),
    ]), true)
  })
  expect(retain).toHaveBeenCalledTimes(2)
  expect(thread.session.snapshotEvents().some(event => event.type === 'user/message'
    && event.data.source.kind === MEMORY_RECALL_SOURCE)).toBe(false)
})

it('follows binding changes: another agent’s scope, the unbound scope after revocation, and nothing while the agent is frozen', async () => {
  const retain = vi.fn<NonNullable<MemoryService['retainConversationTurn']>>().mockResolvedValue(undefined)
  const host = await bootHost(await makeDisk(), {
    script: [textResponse('One.'), textResponse('Two.'), textResponse('Three.'), textResponse('Four.')],
    setup: (ctx) => {
      const memory = new InMemoryMemory(ctx, () => new Date('2026-11-08T09:00:00.000Z'))
      memory.retainConversationTurn = retain
      memory.adoptWorkSessionSources = () => Promise.resolve()
      memory.registerWorkSourceProjection = () => () => Promise.resolve()
      return Promise.resolve()
    },
  })
  const { ctx } = host
  const compile = vi.spyOn(ctx.memory, 'compileLayered').mockResolvedValue({
    facts: [], episodes: [], contradictions: [], trustFloor: 'internal', tokens: 0, omitted: 0, renderedContext: '',
  })
  await ctx.plugin(ToolMemory)
  const { id: ada } = await ctx.residents.provision(provisionRequest('Ada'), approval)
  const { id: grace } = await ctx.residents.provision(provisionRequest('Grace'), approval)
  const session = SessionId('org-work-rebound')
  await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' })
  const turn = async (text: string, retained: number): Promise<void> => {
    await prompt(ctx, session, text)
    await vi.waitFor(() => { expect(retain).toHaveBeenCalledTimes(retained) })
  }

  const unbindAda = ctx.residentBindings.registerSessionBinding!(session, ada)
  await turn('Ada keeps the release notes.', 1)
  unbindAda()
  const unbindGrace = ctx.residentBindings.registerSessionBinding!(session, grace)
  await turn('Grace owns the rollout.', 2)
  unbindGrace()
  await turn('The team meets on Mondays.', 3)
  ctx.effect(() => ctx.residentBindings.registerSessionBinding!(session, grace))
  await ctx.residentControls.freezeResident(grace, 'audit')
  await turn('Frozen agents keep nothing.', 3)

  expect(retain.mock.calls.map(([scope, , sources]) => [scope, sources.map(source => source.text)])).toEqual([
    [{ layer: 'agent', id: ada }, ['Ada keeps the release notes.', 'One.']],
    [{ layer: 'agent', id: grace }, ['Grace owns the rollout.', 'Two.']],
    [{ layer: 'global', id: 'default' }, ['The team meets on Mondays.', 'Three.']],
  ])
  expect(compile.mock.calls.map(([request]) => request.residentId)).toEqual([ada, grace, undefined])
})
