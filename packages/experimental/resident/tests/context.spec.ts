/** Required identity is logged by the AgentLoop and scoped to the bound thread. */

import { expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/dsh-session'
import { CompactionId, compactCheckpointSource } from '@moonweaveai/dsh-compaction'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { DutyId, TopicKey } from '../src/index.ts'
import { registerResidentIdentity } from '../src/context.ts'
import { approval, charterDraft, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, storedEvents } from './threads-fixtures.ts'

it('records current literal identity, restores it after a checkpoint, and clears it for ordinary forks', async () => {
  const host = await bootHost(await makeDisk(), {
    script: Array.from({ length: 4 }, () => textResponse('done')),
    humanDisplayName: (page, principal) => page.spaceId === 'space-1' && principal === 'principal-owner'
      ? 'Space owner'
      : undefined,
  })
  const { ctx, adapter } = host
  ctx.systemPrompt.suppressRuntimeContext()
  const reviewer = await ctx.residents.provision(provisionRequest('Reviewer'), approval)
  const charter = charterDraft()
  const { id } = await ctx.residents.provision(provisionRequest('Ada', { charter: {
    ...charter,
    purpose: 'Check {{model}} literally.',
    duties: [
      { ...charter.duties[0]!, procedure: 'Review evidence.\nDo not include this line.' },
      { ...charter.duties[0]!, id: DutyId('duty-skill'), procedure: { skill: 'review' } },
    ],
    escalation: [
      { kind: 'human', principal: 'principal-owner' },
      { kind: 'human', principal: 'unresolved-human' },
      { kind: 'agent', resident: reviewer.id },
    ],
  } }), approval)
  const agent = await ctx.residents.openThread(id, TopicKey('main'))
  const messages = () => agent.session.snapshotEvents().flatMap(event =>
    event.type === 'user/message' && event.data.source.kind === 'runtime-context' ? [event] : [])
  await prompt(ctx, agent.id, 'Start.')
  const [first] = messages()
  expect(first?.data.source).toMatchObject({ sections: [{ name: 'resident:identity' }] })
  expect(first?.data.content).toEqual([{ type: 'text', text: expect.stringContaining('Escalation: ["Space owner","unresolved-human","Reviewer"]') }])
  expect(first?.data.content).toEqual([{ type: 'text', text: expect.stringContaining('Purpose: "Check {{model}} literally."') }])
  expect(first?.data.content).toEqual([{ type: 'text', text: expect.stringContaining('Duties: [{"kind":"routine","summary":"Review evidence."},{"kind":"routine","summary":"review"}]') }])
  await ctx.sessionPersistence.flush()
  expect((await storedEvents(ctx, agent.id)).some(event => event.seq === first?.seq
    && event.type === 'user/message')).toBe(true)

  expect(first).toBeDefined()
  if (first === undefined) throw new Error('resident identity snapshot missing')
  const compactionId = CompactionId('resident-identity-checkpoint')
  const summary = [{ type: 'text' as const, text: 'Earlier context checkpoint.' }]
  agent.session.append('compaction/start', { compactionId, turn: null })
  agent.session.append('compaction/summary', {
    compactionId,
    summary,
    shadowedRange: { start: first.seq, end: first.seq },
    shadowedSeqs: [first.seq],
    shadowedTokenCount: 1,
    provider: 'mock',
    model: 'mock',
  })
  agent.session.append('user/message', createUserMessage({
    content: summary,
    source: compactCheckpointSource(compactionId),
  }), {
    surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: first.seq },
    sourceEventSeqs: [first.seq],
  })
  agent.session.append('compaction/end', { compactionId, turn: null })
  await prompt(ctx, agent.id, 'Resume after compaction.')
  expect(messages()).toHaveLength(2)
  expect(messages()[1]?.data.content).toEqual(first.data.content)

  await ctx.residents.amendCharter(id, { purpose: 'New purpose.' }, 1)
  await prompt(ctx, agent.id, 'Read the current charter.')
  expect(messages().at(-1)?.data.content).toEqual([{ type: 'text', text: expect.stringContaining('Purpose: "New purpose."') }])

  const forkId = SessionId('ordinary-resident-fork')
  const child = ctx.sessions.fork(agent.session, undefined, SessionId('resident-fork-seed'))
  const { agent: fork } = await ctx.agents.create({
    sessionId: forkId, seed: child.snapshotEvents(), inheritedEventCount: child.inheritedEventCount,
    meta: { isSeeded: true }, agentOptions: { provider: 'mock', model: 'mock' },
  })
  await prompt(ctx, fork.id, 'Continue as a normal Agent.')
  expect(await ctx.residentMemory.residentOf(fork.id)).toBeUndefined()
  const current = adapter.requests.at(-1)?.messages.findLast(message =>
    message.role === 'user' && message.source?.kind === 'runtime-context')
  expect(current?.content).toEqual([{ type: 'text', text: 'Current runtime context: none. Earlier runtime-context snapshots no longer apply.' }])
})

it('uses the charter identifier when a resident escalation name is unavailable', async () => {
  const { ctx, adapter } = await bootHost(await makeDisk(), { script: [textResponse('done')] })
  const peer = await ctx.residents.provision(provisionRequest('Peer'), approval)
  const current = await ctx.residents.provision(provisionRequest('Ada', {
    charter: charterDraft({ escalation: [{ kind: 'agent', resident: peer.id }] }),
  }), approval)
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('resident-unresolved-name'),
    agentOptions: { provider: 'mock', model: 'mock' },
    setup: (agentCtx) => { registerResidentIdentity(agentCtx, () => current, () => undefined, undefined) },
  })
  await prompt(ctx, agent.id, 'Start.')
  const context = adapter.requests[0]?.messages.find(message =>
    message.role === 'user' && message.source?.kind === 'runtime-context')
  expect(context?.content).toEqual([{ type: 'text', text: expect.stringContaining(`Escalation: ["${peer.id}"]`) }])
})
