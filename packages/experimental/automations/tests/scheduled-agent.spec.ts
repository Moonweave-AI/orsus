/** Scheduled delivery through the real Host, resident threads, and Agent loop with a scripted model. */
import { expect, it, vi } from 'vitest'
import { AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS } from '@moonweaveai/orsus-experimental-autonomy'
import { createDutyPlugin } from '@moonweaveai/orsus-experimental-duty'
import { TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { createAutomationsPlugin } from '../src/index.ts'
import { FakeInbox, MINUTE, START } from './harness.ts'

it('waits for member activation before running twice on a dedicated resident thread', async () => {
  const { ctx, clock, adapter } = await bootHost(await makeDisk(), {
    start: START, script: [toolCallResponse('list', 'automation_list', {}), textResponse('First digest.'), textResponse('Second digest.')],
  })
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Research')
  const owner = await ctx.spaceRegistry.provisionLocalOwner(space.id, 'Ada')
  const resident = await ctx.residents.provision(provisionRequest('Analyst', {
    charter: charterDraft({ quietHours: [], personaPage: { spaceId: space.id, pageId: 'persona' } }),
  }), approval)
  ctx.provide('humanInbox', new FakeInbox().service)
  ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
  ctx.loader.builtins['scheduled-duty'] = createDutyPlugin({ clock })
  ctx.loader.builtins['scheduled-automations'] = createAutomationsPlugin({ clock })
  await ctx.plugin(ctx.loader.builtins.include, { path: new URL('./fixtures/scheduled-agent.cordis.yml', import.meta.url).href })
  await vi.waitFor(() => { expect(ctx.get('automations')).toBeDefined() })
  const draft = await ctx.agents.create({
    sessionId: SessionId('draft'), meta: { agentPreset: 'automation-rule' }, agentOptions: { provider: 'mock', model: 'mock' },
  })
  const author = await ctx.residents.openThread(resident.id, TopicKey('main'))
  const create = (agent: typeof author) => ctx.tools.execute({
    agent, name: 'automation_create', callId: ToolCallId('make'), signal: new AbortController().signal,
    arguments: { name: 'Digest', trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [
      { kind: 'ask-resident', resident: resident.id, instruction: 'Prepare five headlines.', autonomyCap: 2, budgetCap: 65_536 },
    ] },
  })
  expect(ctx.tools.get('automation_create', draft.agent)).toBeUndefined()
  expect(ctx.tools.get('automation_create', author)).toBeDefined()
  expect((await create(draft.agent)).isError).toBe(true)
  expect(ctx.automations.list()).toHaveLength(0)
  const result = await create(author)
  expect(result.error).toBeUndefined()
  const [rule] = ctx.automations.list()
  expect(rule).toMatchObject({ authorizer: owner?.principalId, enabled: false, scopePage: space.id })
  await clock.advance(MINUTE)
  expect(ctx.automations.runs()).toHaveLength(0)
  expect(adapter.requests).toHaveLength(0)
  await ctx.automations.update(rule!.id, { enabled: true }, { principal: owner!.principalId }, rule!.revision)
  for (const count of [1, 2]) {
    await clock.advance(MINUTE)
    await vi.waitFor(() => {
      expect(ctx.automations.runs()).toHaveLength(count)
      expect(ctx.automations.runs()[0]).toMatchObject({ outcome: 'succeeded', receipts: [{ status: 'done' }] })
      expect(adapter.requests).toHaveLength(count + 1)
    })
  }
  const thread = await ctx.residents.openThread(resident.id, TopicKey(`automation:${rule!.id}`))
  expect(thread.id).not.toBe(author.id)
  expect(ctx.automations.runs().map(run => run.receipts[0]?.sessionId)).toEqual([thread.id, thread.id])
  await vi.waitFor(() => { expect(JSON.stringify(thread.session.deriveMessages())).toContain('Second digest.') })
  expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('runsLast30Days')
  expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Prepare five headlines.')
})
