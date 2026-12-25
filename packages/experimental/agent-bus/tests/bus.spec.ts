import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createUserMessage, createAssistantMessage, type TokenUsage } from '@moonweaveai/orsus-llm'
import { Session, SessionId, SessionSeq, type SessionEvent } from '@moonweaveai/orsus-session'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  apply, assertBusConfig, billableTokens, Config, frameEnvelope, memberKey, watchSessionEvent,
} from '../src/index.ts'
import { inboxWords } from '../src/frame.ts'
import { busEnvelopeSchema, busThreadSchema } from '../src/schema.ts'
import { CircleId, EnvelopeId, ThreadId, type AgentBusService, type BusEnvelope } from '../src/types.ts'
import { sessionOf, setup } from './harness.ts'

function turnStart(turn: number, seq: number): SessionEvent {
  return { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn } }
}

function busUser(envelope: BusEnvelope, seq: number): SessionEvent {
  return {
    type: 'user/message',
    seq: SessionSeq(seq),
    time: seq,
    surfaceOp: 'append',
    data: createUserMessage({
      content: [{ type: 'text', text: 'delivered' }],
      source: {
        kind: 'bus_envelope',
        envelopeId: envelope.id,
        threadId: envelope.threadId,
        act: envelope.act,
        sender: memberKey(envelope.from),
      },
    }),
  }
}

function assistant(turn: number, step: number, seq: number, usage?: TokenUsage): SessionEvent {
  return {
    type: 'assistant/message',
    seq: SessionSeq(seq),
    time: seq,
    surfaceOp: 'append',
    data: {
      turn,
      step,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'done' }],
        source: { provider: 'fixture', model: 'fixture' },
      }),
      stream: [],
      ...(usage === undefined ? {} : { usage }),
    },
  }
}

async function cause(bus: AgentBusService, session: ReturnType<typeof SessionId>, envelope: BusEnvelope, turn = 1): Promise<void> {
  await bus.observe({ id: session }, turnStart(turn, turn * 10))
  await bus.observe({ id: session }, busUser(envelope, turn * 10 + 1))
}

describe('agent bus', () => {
  it('rejects invalid config at load and checks each limit', () => {
    expect(Config({})).toMatchObject({ maxHop: 6, perThreadTokenBudget: 200_000, perPairMessagesPerHour: 30 })
    expect(Config({ maxHop: 2 }).perPairMessagesPerHour).toBe(30)
    expect(() => Config({ maxHop: 0 })).toThrow()
    expect(() => Config({ maxHop: 1.5 })).toThrow()
    expect(() => { assertBusConfig({ maxHop: 0, perThreadTokenBudget: 1, perPairMessagesPerHour: 1 }) }).toThrow(/maxHop/)
    expect(() => { assertBusConfig({ maxHop: 1.5, perThreadTokenBudget: 1, perPairMessagesPerHour: 1 }) }).toThrow(/maxHop/)
    expect(() => { assertBusConfig({ maxHop: 1, perThreadTokenBudget: 0, perPairMessagesPerHour: 1 }) }).toThrow(/perThreadTokenBudget/)
    expect(() => { assertBusConfig({ maxHop: 1, perThreadTokenBudget: 1, perPairMessagesPerHour: 0 }) }).toThrow(/perPairMessagesPerHour/)
    expect(() => { assertBusConfig({ maxHop: 1, perThreadTokenBudget: 1, perPairMessagesPerHour: 1 }) }).not.toThrow()
  })

  it('titles the Inbox item of a person with the first line and keeps the rest in the body', () => {
    expect(inboxWords({ content: ' hello\u202e ', refs: [] })).toEqual({ title: 'hello', body: '' })
    expect(inboxWords({ content: 'first\nsecond', refs: [] })).toEqual({ title: 'first', body: 'first\nsecond' })
    const long = 'x'.repeat(200)
    expect(inboxWords({ content: long, refs: [] })).toEqual({ title: `${'x'.repeat(119)}…`, body: long })
  })

  it('frames sender, act, thread, and references on one line each', () => {
    const text = frameEnvelope({
      from: { kind: 'human', principal: 'ada' },
      act: 'request',
      threadId: ThreadId('thread-1'),
      refs: [{ kind: 'task', id: 'task-9' }],
      deadline: undefined,
      priority: undefined,
      hop: 0,
      content: 'hello\nworld\u202e',
    })
    expect(text.startsWith('[BUS ENVELOPE]\n')).toBe(true)
    for (const label of ['sender_json:', 'act: request', 'thread: thread-1', 'references_json:', 'deadline_json:', 'priority_json:', 'hop: 0', 'content_json:']) {
      expect(text).toContain(label)
    }
    expect(text).toContain('"principal":"ada"')
    expect(text).not.toContain('\u202e')
    expect(text).toContain('\\n')
    expect(memberKey({ kind: 'agent', resident: ResidentId('resident-a') })).toBe('agent:resident-a')
  })

  it('counts provider totals and ignores non-positive usage', () => {
    expect(billableTokens({ inputTokens: 1, outputTokens: 2, totalTokens: 9 })).toBe(9)
    expect(billableTokens({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 })).toBe(10)
    expect(billableTokens({ inputTokens: 1, outputTokens: 2 })).toBe(3)
    expect(billableTokens({ inputTokens: 1, outputTokens: 2, totalTokens: 0 })).toBe(0)
    expect(billableTokens({ inputTokens: 1, outputTokens: 2, totalTokens: -3 })).toBe(0)
    expect(billableTokens({ inputTokens: 1, outputTokens: 2, totalTokens: Number.NaN })).toBe(0)
  })

  it('reports a rejected session observation and ignores a successful one', async () => {
    const reported: unknown[] = []
    const session = { id: SessionId('sess-1') }
    const event = turnStart(1, 1)
    watchSessionEvent(async () => { throw new Error('boom') }, session, event, (error) => { reported.push(error) })
    watchSessionEvent(async () => {}, session, event, () => { reported.push('nope') })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reported).toHaveLength(1)
    expect(reported[0]).toBeInstanceOf(Error)
  })

  it('opens a thread, delivers to an idle resident and a human, and rejects model controls', async () => {
    const harness = await setup()
    await expect(harness.bus.openThread(harness.agentA, { topic: '  ', participants: [], budgetRef: 'budget' })).rejects.toMatchObject({ code: 'topic-invalid' })
    await expect(harness.bus.openThread(harness.agentA, { topic: 'topic', participants: [], budgetRef: '  ' })).rejects.toMatchObject({ code: 'budget-invalid' })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'planning',
      participants: [harness.agentB, harness.human, harness.agentB],
      budgetRef: 'budget-1',
    })
    expect(thread.participants).toEqual([harness.agentB, harness.human, harness.agentA])
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: '   ', threadId: thread.id,
    })).rejects.toMatchObject({ code: 'content-invalid' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', threadId: thread.id, from: harness.agentB,
    })).rejects.toMatchObject({ code: 'sender-spoofed' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', threadId: thread.id, hop: 0,
    })).rejects.toMatchObject({ code: 'model-hop' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', threadId: thread.id, causedBy: EnvelopeId('env-x'),
    })).rejects.toMatchObject({ code: 'model-caused-by' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', refs: [{ kind: 'task', id: ' ' }], threadId: thread.id,
    })).rejects.toMatchObject({ code: 'refs-invalid' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', deadline: 'tomorrow', threadId: thread.id,
    })).rejects.toMatchObject({ code: 'deadline-invalid' })
    const receipt = await harness.bus.send(harness.agentA, {
      to: harness.human, act: 'request', content: 'please review', refs: [{ kind: 'page', id: 'page-1' }],
      deadline: '2026-11-13T00:00:00.000Z', priority: 'high', threadId: thread.id,
    })
    expect(receipt.disposition).toBe('delivered')
    expect(receipt.envelope.hop).toBe(0)
    expect(harness.inbox[0]).toMatchObject({ kind: 'mention', to: ['owner-ada'], title: 'please review', body: 'Due: 2026-11-13T00:00:00.000Z\n\nRefers to: page page-1' })
    expect(harness.followups).toHaveLength(0)
    const toAgent = await harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'take this', threadId: thread.id,
    })
    expect(harness.topics[0]?.topic).toBe(`bus:${thread.id}`)
    expect(harness.followups[0]?.source).toMatchObject({ kind: 'bus_envelope', act: 'request', threadId: thread.id })
    expect(harness.followups[0]?.content[0] && 'text' in harness.followups[0].content[0] ? harness.followups[0].content[0].text : '').toContain('sender_json:')
    expect(toAgent.envelope.delivery.receipts[0]).toMatchObject({ state: 'delivered', mode: 'followup' })
    harness.running.add(harness.agentB.resident)
    await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'meeting', content: 'now', threadId: thread.id })
    expect(harness.steered.at(-1)?.source).toMatchObject({ kind: 'bus_envelope', act: 'meeting' })
  })

  it('rejects a reply to inform or accept and a send with no thread', async () => {
    const harness = await setup()
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'notes', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const informed = await harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'inform', content: 'fyi', threadId: thread.id,
    })
    await cause(harness.bus, sessionOf(harness.agentB.resident), informed.envelope)
    await expect(harness.bus.send(harness.agentB, {
      to: harness.agentA, act: 'request', content: 'back',
    }, sessionOf(harness.agentB.resident))).rejects.toMatchObject({ code: 'reply-forbidden' })
    const accepted = await harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'accept', content: 'yes', threadId: thread.id,
    })
    await cause(harness.bus, sessionOf(harness.agentB.resident), accepted.envelope, 2)
    await expect(harness.bus.send(harness.agentB, {
      to: harness.agentA, act: 'request', content: 'again',
    }, sessionOf(harness.agentB.resident))).rejects.toMatchObject({ code: 'reply-forbidden' })
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'orphan' })).rejects.toMatchObject({ code: 'thread-required' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'blank thread', threadId: ThreadId(''),
    })).rejects.toMatchObject({ code: 'thread-required' })
  })

  it('freezes an injected ping-pong before the hop limit', async () => {
    const harness = await setup({ config: { maxHop: 6 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'loop', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const first = await harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'ping', threadId: thread.id,
    })
    await cause(harness.bus, sessionOf(harness.agentB.resident), first.envelope)
    const second = await harness.bus.send(harness.agentB, {
      to: harness.agentA, act: 'request', content: 'pong',
    }, sessionOf(harness.agentB.resident))
    expect(second.envelope.hop).toBe(1)
    await cause(harness.bus, sessionOf(harness.agentA.resident), second.envelope, 2)
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'ping again',
    }, sessionOf(harness.agentA.resident))).rejects.toMatchObject({ code: 'loop-frozen' })
    const frozen = harness.bus.thread(thread.id)
    expect(frozen?.state).toBe('frozen')
    expect(frozen?.frozenReason).toBe('loop')
    const stored = harness.bus.read(thread.id, harness.agentA).envelopes
    expect(stored.map(envelope => envelope.hop)).toEqual([0, 1])
    expect(Math.max(...stored.map(envelope => envelope.hop))).toBeLessThan(6)
  })

  it('extends the hop limit only for the threads a registered source answers for', async () => {
    const harness = await setup({ config: { maxHop: 1 }, directory: true })
    harness.coordinator = harness.human
    const chosen = await harness.bus.openThread(harness.agentA, {
      topic: 'chosen', participants: [harness.agentA, harness.agentB, harness.agentC], budgetRef: 'budget',
    })
    const dispose = harness.bus.registerHopLimit(thread => thread.id === chosen.id ? 2 : undefined)
    const first = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'handoff', content: 'one', threadId: chosen.id })
    await cause(harness.bus, sessionOf(harness.agentB.resident), first.envelope)
    const second = await harness.bus.send(harness.agentB, { to: harness.agentC, act: 'handoff', content: 'two' }, sessionOf(harness.agentB.resident))
    await cause(harness.bus, sessionOf(harness.agentC.resident), second.envelope, 2)
    const third = await harness.bus.send(harness.agentC, { to: harness.agentA, act: 'handoff', content: 'three' }, sessionOf(harness.agentC.resident))
    expect(third.disposition).toBe('delivered')
    dispose()
    expect(harness.bus.activity(new Set([chosen.id])).get(chosen.id)?.maxHop).toBe(1)
  })

  it('escalates a long chain to the coordinator, owner, or human starter', async () => {
    const harness = await setup({ config: { maxHop: 1 }, directory: true })
    harness.coordinator = harness.human
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'chain', participants: [harness.agentA, harness.agentB, harness.agentC], budgetRef: 'budget',
    })
    const first = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'handoff', content: 'one', threadId: thread.id })
    await cause(harness.bus, sessionOf(harness.agentB.resident), first.envelope)
    const second = await harness.bus.send(harness.agentB, { to: harness.agentC, act: 'handoff', content: 'two' }, sessionOf(harness.agentB.resident))
    expect(second.envelope.hop).toBe(1)
    await cause(harness.bus, sessionOf(harness.agentC.resident), second.envelope, 2)
    const escalated = await harness.bus.send(harness.agentC, { to: harness.agentA, act: 'handoff', content: 'three' }, sessionOf(harness.agentC.resident))
    expect(escalated.disposition).toBe('escalated')
    if (escalated.disposition !== 'escalated') return
    expect(escalated.target).toEqual(harness.human)
    expect(escalated.envelope.act).toBe('escalate')
    expect(escalated.envelope.hop).toBe(2)
    expect(harness.inbox.at(-1)).toMatchObject({
      kind: 'alert', title: 'Not delivered: the agents reached the limit of 1 handoffs in this conversation.', body: escalated.envelope.content,
    })
    expect(harness.bus.thread(thread.id)?.participants).toContainEqual(harness.human)
    await cause(harness.bus, sessionOf(harness.agentA.resident), escalated.envelope, 3)
    expect(harness.bus.triggering(sessionOf(harness.agentA.resident), harness.agentA)).toBeUndefined()

    harness.coordinator = undefined
    harness.owner = harness.human
    const owned = await harness.bus.openThread(harness.agentA, {
      topic: 'owner', participants: [harness.agentA, harness.agentB, harness.agentC], budgetRef: 'budget',
    })
    const ownedFirst = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'a', threadId: owned.id })
    await cause(harness.bus, sessionOf(harness.agentB.resident), ownedFirst.envelope, 4)
    const ownedSecond = await harness.bus.send(harness.agentB, { to: harness.agentC, act: 'request', content: 'b' }, sessionOf(harness.agentB.resident))
    await cause(harness.bus, sessionOf(harness.agentC.resident), ownedSecond.envelope, 5)
    const toOwner = await harness.bus.send(harness.agentC, { to: harness.agentA, act: 'request', content: 'c' }, sessionOf(harness.agentC.resident))
    expect(toOwner.disposition).toBe('escalated')
    if (toOwner.disposition === 'escalated') expect(toOwner.target).toEqual(harness.human)

    harness.owner = undefined
    const humanThread = await harness.bus.openThread(harness.human, {
      topic: 'human', participants: [harness.human, harness.agentA, harness.agentB, harness.agentC], budgetRef: 'budget',
    })
    harness.bus.registerDirectory({
      members: () => Promise.resolve([]),
      coordinatorOf: () => Promise.resolve(undefined),
      owner: () => Promise.resolve(undefined),
    })
    const humanFirst = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'h1', threadId: humanThread.id })
    await cause(harness.bus, sessionOf(harness.agentB.resident), humanFirst.envelope, 6)
    const humanSecond = await harness.bus.send(harness.agentB, { to: harness.agentC, act: 'request', content: 'h2' }, sessionOf(harness.agentB.resident))
    await cause(harness.bus, sessionOf(harness.agentC.resident), humanSecond.envelope, 7)
    const toStarter = await harness.bus.send(harness.agentC, { to: harness.agentA, act: 'request', content: 'h3' }, sessionOf(harness.agentC.resident))
    expect(toStarter.disposition).toBe('escalated')
    if (toStarter.disposition === 'escalated') expect(toStarter.target).toEqual(harness.human)
  })

  it('fails loud when hop escalation has nowhere to go', async () => {
    const harness = await setup({ config: { maxHop: 1 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'stuck', participants: [harness.agentA, harness.agentB, harness.agentC], budgetRef: 'budget',
    })
    const first = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'a', threadId: thread.id })
    await cause(harness.bus, sessionOf(harness.agentB.resident), first.envelope)
    const second = await harness.bus.send(harness.agentB, { to: harness.agentC, act: 'request', content: 'b' }, sessionOf(harness.agentB.resident))
    await cause(harness.bus, sessionOf(harness.agentC.resident), second.envelope, 2)
    await expect(harness.bus.send(harness.agentC, { to: harness.agentA, act: 'request', content: 'c' }, sessionOf(harness.agentC.resident))).rejects.toMatchObject({ code: 'escalation-unavailable' })
    expect(harness.bus.read(thread.id, harness.agentA).envelopes).toHaveLength(2)

    const directed = await setup({ config: { maxHop: 1 }, directory: true })
    directed.coordinator = directed.agentC
    const other = await directed.bus.openThread(directed.agentA, {
      topic: 'self', participants: [directed.agentA, directed.agentB, directed.agentC], budgetRef: 'budget',
    })
    const one = await directed.bus.send(directed.agentA, { to: directed.agentB, act: 'request', content: 'a', threadId: other.id })
    await cause(directed.bus, sessionOf(directed.agentB.resident), one.envelope)
    const two = await directed.bus.send(directed.agentB, { to: directed.agentC, act: 'request', content: 'b' }, sessionOf(directed.agentB.resident))
    await cause(directed.bus, sessionOf(directed.agentC.resident), two.envelope, 2)
    await expect(directed.bus.send(directed.agentC, { to: directed.agentA, act: 'request', content: 'c' }, sessionOf(directed.agentC.resident))).rejects.toMatchObject({ code: 'escalation-unavailable' })
  })

  it('expands circles and rejects a missing directory, an empty circle, or a self send', async () => {
    const harness = await setup({ directory: true })
    const circle = CircleId('circle-product')
    harness.circles.set(circle, [harness.agentB, harness.human, harness.agentB])
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'circle', participants: [{ kind: 'circle', id: circle }], budgetRef: 'budget',
    })
    expect(thread.participants).toEqual([harness.agentB, harness.human, harness.agentA])
    const sent = await harness.bus.send(harness.agentA, { to: { kind: 'circle', id: circle }, act: 'cfp', content: 'bid please', threadId: thread.id })
    expect(sent.envelope.delivery.receipts).toHaveLength(2)
    expect(harness.followups).toHaveLength(1)
    expect(harness.inbox).toHaveLength(1)
    harness.circles.set(CircleId('circle-empty'), [])
    await expect(harness.bus.send(harness.agentA, {
      to: { kind: 'circle', id: CircleId('circle-empty') }, act: 'cfp', content: 'nobody', threadId: thread.id,
    })).rejects.toMatchObject({ code: 'circle-empty' })
    await expect(harness.bus.send(harness.agentA, {
      to: { kind: 'circle', id: CircleId('circle-missing') }, act: 'cfp', content: 'missing', threadId: thread.id,
    })).rejects.toThrow(/unknown circle/)
    const bare = await setup()
    const alone = await bare.bus.openThread(bare.agentA, { topic: 'solo', participants: [], budgetRef: 'budget' })
    await expect(bare.bus.send(bare.agentA, {
      to: { kind: 'circle', id: circle }, act: 'cfp', content: 'no directory', threadId: alone.id,
    })).rejects.toMatchObject({ code: 'directory-required' })
    await expect(bare.bus.send(bare.agentA, { to: bare.agentA, act: 'request', content: 'me', threadId: alone.id })).rejects.toMatchObject({ code: 'recipient-empty' })
    await expect(bare.bus.openThread(bare.agentA, {
      topic: 'bad', participants: [{ kind: 'circle', id: CircleId('') }], budgetRef: 'budget',
    })).rejects.toMatchObject({ code: 'participants-invalid' })
  })

  it('enforces the pair rate, freeze, and participant checks', async () => {
    const harness = await setup({ config: { perPairMessagesPerHour: 1 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'rate', participants: [harness.agentA, harness.agentB, harness.human], budgetRef: 'budget',
    })
    const sameTime = await harness.bus.openThread(harness.agentA, {
      topic: 'same-time', participants: [harness.agentA], budgetRef: 'budget',
    })
    await harness.bus.send(harness.agentA, { to: harness.human, act: 'inform', content: 'note', threadId: thread.id })
    await harness.bus.send(harness.agentB, { to: harness.agentA, act: 'request', content: 'other-pair', threadId: thread.id })
    await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'first', threadId: thread.id })
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'second', threadId: thread.id })).rejects.toMatchObject({ code: 'pair-rate' })
    await harness.clock.advance(3_600_001)
    const laterThread = await harness.bus.openThread(harness.agentA, {
      topic: 'later', participants: [harness.agentA], budgetRef: 'budget',
    })
    await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'later', threadId: thread.id })
    expect(harness.bus.threads(harness.agentA).map(item => item.id)).toEqual([laterThread.id, thread.id, sameTime.id])
    await expect(harness.bus.send(harness.agentC, { to: harness.agentB, act: 'request', content: 'outsider' })).rejects.toMatchObject({ code: 'thread-required' })
    await expect(harness.bus.send(harness.agentC, { to: harness.agentB, act: 'request', content: 'outsider', threadId: thread.id })).rejects.toMatchObject({ code: 'not-participant' })
    await expect(harness.bus.freeze(thread.id, '   ', harness.human)).rejects.toMatchObject({ code: 'content-invalid' })
    await expect(harness.bus.freeze(thread.id, 'stop', harness.agentC)).rejects.toMatchObject({ code: 'freeze-forbidden' })
    const frozen = await harness.bus.freeze(thread.id, 'stop', harness.agentA)
    expect(frozen).toMatchObject({ state: 'frozen', frozenReason: 'stop', frozenBy: harness.agentA })
    await expect(harness.bus.freeze(thread.id, 'again', harness.human)).rejects.toMatchObject({ code: 'thread-frozen' })
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'nope', threadId: thread.id })).rejects.toMatchObject({ code: 'thread-frozen' })
    await expect(harness.bus.unfreeze(thread.id, harness.agentC)).rejects.toMatchObject({ code: 'freeze-forbidden' })
    const opened = await harness.bus.unfreeze(thread.id, harness.human)
    expect(opened.state).toBe('open')
    expect(opened.frozenReason).toBeUndefined()
    await expect(harness.bus.unfreeze(thread.id, harness.human)).rejects.toMatchObject({ code: 'not-frozen' })
    const listed = harness.bus.threads(harness.agentB)
    expect(listed.map(item => item.id)).toEqual([thread.id])
    expect(harness.bus.threads(harness.agentC)).toEqual([])
    expect(harness.bus.thread(ThreadId('missing'))).toBeUndefined()
    expect(() => harness.bus.read(ThreadId('missing'), harness.agentA)).toThrow(/No bus thread/)
    expect(() => harness.bus.read(thread.id, harness.agentC)).toThrow(/not a participant/)
    expect(harness.bus.read(thread.id, harness.agentA).envelopes.map(envelope => envelope.content)).toEqual(['note', 'other-pair', 'first', 'later'])
  })

  it('lets a coordinator freeze and restores the previous directory', async () => {
    const harness = await setup({ directory: true })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'coord', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    harness.coordinator = harness.agentC
    await expect(harness.bus.freeze(thread.id, 'by coordinator', harness.agentB)).rejects.toMatchObject({ code: 'freeze-forbidden' })
    await harness.bus.freeze(thread.id, 'by coordinator', harness.agentC)
    const overlay = harness.bus.registerDirectory({
      members: () => Promise.resolve([]),
      coordinatorOf: () => Promise.resolve(undefined),
      owner: () => Promise.resolve(undefined),
    })
    const replaced = harness.bus.registerDirectory({
      members: () => Promise.resolve([harness.human]),
      coordinatorOf: () => Promise.resolve(harness.human),
      owner: () => Promise.resolve(harness.human),
    })
    overlay()
    const restored = await harness.bus.openThread(harness.agentA, {
      topic: 'human-circle', participants: [{ kind: 'circle', id: CircleId('circle-z') }], budgetRef: 'budget',
    })
    expect(restored.participants).toContainEqual(harness.human)
    replaced()
    await expect(harness.bus.openThread(harness.agentA, {
      topic: 'empty-again', participants: [{ kind: 'circle', id: CircleId('circle-z') }], budgetRef: 'budget',
    })).rejects.toMatchObject({ code: 'circle-empty' })
  })

  it('records delivery failures and isolates listener failures', async () => {
    const harness = await setup()
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'fail', participants: [harness.agentA, harness.agentB, harness.human], budgetRef: 'budget',
    })
    const seen: string[] = []
    harness.bus.onEnvelope((envelope) => { seen.push(envelope.id); throw new Error('listener') })
    const stop = harness.bus.onEnvelope((envelope) => { seen.push(`ok:${envelope.id}`) })
    harness.failOpen.set(harness.agentB.resident, new Error('thread down'))
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'award', content: 'no', threadId: thread.id })).rejects.toMatchObject({ code: 'delivery-failed' })
    expect(seen).toHaveLength(2)
    stop()
    harness.failOpen.set(harness.agentB.resident, 'string failure')
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'award', content: 'still no', threadId: thread.id })).rejects.toMatchObject({ code: 'delivery-failed' })
    const failed = harness.bus.read(thread.id, harness.agentA).envelopes.at(-1)
    expect(harness.bus.read(thread.id, harness.agentA).envelopes[0]?.delivery.receipts[0]).toMatchObject({ state: 'failed', error: 'thread down' })
    expect(failed?.delivery.receipts[0]).toMatchObject({ state: 'failed', error: 'delivery failed' })
    expect(seen).toHaveLength(3)
  })

  it('charges turns caused by envelopes and freezes over budget', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 5 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'tokens', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const sent = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'work', threadId: thread.id })
    const session = sessionOf(harness.agentB.resident)
    await harness.bus.observe({ id: session }, busUser(sent.envelope, 1))
    await harness.bus.observe({ id: session }, turnStart(1, 2))
    await harness.bus.observe({ id: session }, assistant(1, 0, 3, { inputTokens: 1, outputTokens: 1, totalTokens: 3 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(3)
    expect(harness.bus.thread(thread.id)?.state).toBe('open')
    await harness.bus.observe({ id: session }, assistant(1, 0, 4, { inputTokens: 1, outputTokens: 1, totalTokens: 3 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(3)
    await harness.bus.observe({ id: session }, assistant(1, 1, 5, { inputTokens: 4, outputTokens: 0, totalTokens: 4 }))
    expect(harness.bus.thread(thread.id)).toMatchObject({ state: 'frozen', tokensUsed: 7, frozenReason: 'budget' })
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'more', threadId: thread.id })).rejects.toMatchObject({ code: 'budget-frozen' })
    await harness.bus.unfreeze(thread.id, harness.human)
    await expect(harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'still over', threadId: thread.id })).rejects.toMatchObject({ code: 'budget-frozen' })
    expect(harness.bus.thread(thread.id)?.state).toBe('frozen')
    await harness.bus.observe({ id: session }, { type: 'turn/end', seq: SessionSeq(90), time: 90, data: { turn: 1, reason: { kind: 'completed' } } })
    await harness.bus.observe({ id: session }, assistant(1, 2, 6))
    await harness.bus.observe({ id: session }, assistant(2, 0, 7, { inputTokens: 1, outputTokens: 1, totalTokens: 1 }))
    await harness.bus.observe({ id: SessionId('other') }, assistant(1, 0, 8, { inputTokens: 1, outputTokens: 1, totalTokens: 9 }))
    await harness.bus.observe({ id: session }, busUser({ ...sent.envelope, id: EnvelopeId('env-missing'), threadId: sent.envelope.threadId }, 80))
    await harness.bus.observe({ id: session }, assistant(1, 3, 81, { inputTokens: 1, outputTokens: 1, totalTokens: 1 }))
    await harness.bus.observe({ id: session }, {
      type: 'user/message', seq: SessionSeq(82), time: 82, surfaceOp: 'append',
      data: createUserMessage({
        content: [{ type: 'text', text: 'mismatch' }],
        source: {
          kind: 'bus_envelope', envelopeId: sent.envelope.id, threadId: 'not-the-thread', act: sent.envelope.act, sender: memberKey(sent.envelope.from),
        },
      }),
    })
    await harness.bus.observe({ id: session }, assistant(1, 4, 83, { inputTokens: 1, outputTokens: 1, totalTokens: 1 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(7)
    const other = await harness.bus.openThread(harness.agentA, { topic: 'fresh', participants: [harness.agentB], budgetRef: 'budget' })
    await harness.bus.freeze(other.id, 'manual', harness.human)
    const extra = await harness.bus.unfreeze(other.id, harness.human)
    expect(extra.state).toBe('open')
    const again = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'again', threadId: other.id })
    await harness.bus.freeze(other.id, 'hold', harness.human)
    await harness.bus.observe({ id: session }, {
      type: 'user/message', seq: SessionSeq(84), time: 84, surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: 'reset' }], source: { kind: 'user' } }),
    })
    await cause(harness.bus, session, again.envelope, 3)
    await harness.bus.observe({ id: session }, assistant(3, 0, 9, { inputTokens: 1, outputTokens: 1, totalTokens: 9 }))
    expect(harness.bus.thread(other.id)).toMatchObject({ state: 'frozen', frozenReason: 'hold', tokensUsed: 9 })
  })

  it('charges a later envelope on a reused bus session and can freeze the thread', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 5 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'reuse', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const first = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'one', threadId: thread.id })
    const session = sessionOf(harness.agentB.resident)
    await harness.bus.observe({ id: session }, busUser(first.envelope, 1))
    await harness.bus.observe({ id: session }, turnStart(1, 2))
    await harness.bus.observe({ id: session }, assistant(1, 0, 3, { inputTokens: 1, outputTokens: 1, totalTokens: 2 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(2)
    const second = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'two', threadId: thread.id })
    await harness.bus.observe({ id: session }, busUser(second.envelope, 4))
    await harness.bus.observe({ id: session }, assistant(1, 1, 5, { inputTokens: 9, outputTokens: 0, totalTokens: 9 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(11)
    await harness.bus.observe({ id: session }, turnStart(2, 6))
    await harness.bus.observe({ id: session }, assistant(2, 0, 7, { inputTokens: 2, outputTokens: 2, totalTokens: 4 }))
    expect(harness.bus.thread(thread.id)).toMatchObject({ state: 'frozen', tokensUsed: 15, frozenReason: 'budget' })
    const envelopes = harness.bus.read(thread.id, harness.agentA).envelopes
    expect(envelopes[0]?.delivery.charges).toEqual([
      { sessionId: session, turn: 1, step: 0, tokens: 2 },
      { sessionId: session, turn: 1, step: 1, tokens: 9 },
    ])
    expect(envelopes[1]?.delivery.charges).toEqual([{ sessionId: session, turn: 2, step: 0, tokens: 4 }])
  })

  it('does not carry a closed turn onto a third envelope that arrives before turn/start', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 1000 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'third', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const send = (content: string) => harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content, threadId: thread.id })
    const session = sessionOf(harness.agentB.resident)
    const first = await send('one')
    await harness.bus.observe({ id: session }, busUser(first.envelope, 1))
    await harness.bus.observe({ id: session }, turnStart(1, 2))
    await harness.bus.observe({ id: session }, { type: 'turn/end', seq: SessionSeq(3), time: 3, data: { turn: 1, reason: { kind: 'completed' } } })
    const second = await send('two')
    await harness.bus.observe({ id: session }, busUser(second.envelope, 4))
    const third = await send('three')
    await harness.bus.observe({ id: session }, busUser(third.envelope, 5))
    await harness.bus.observe({ id: session }, turnStart(2, 6))
    await harness.bus.observe({ id: session }, assistant(2, 0, 7, { inputTokens: 1, outputTokens: 1, totalTokens: 5 }))
    expect(harness.bus.read(thread.id, harness.agentA).envelopes.map(envelope => envelope.delivery.charges)).toEqual([
      [], [], [{ sessionId: session, turn: 2, step: 0, tokens: 5 }],
    ])
  })

  it('charges the first envelope after a turn that was not caused by the bus', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 1000 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'human first', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const session = sessionOf(harness.agentB.resident)
    await harness.bus.observe({ id: session }, turnStart(1, 1))
    await harness.bus.observe({ id: session }, {
      type: 'user/message', seq: SessionSeq(2), time: 2, surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }),
    })
    await harness.bus.observe({ id: session }, { type: 'turn/end', seq: SessionSeq(3), time: 3, data: { turn: 1, reason: { kind: 'completed' } } })
    const sent = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'work', threadId: thread.id })
    await harness.bus.observe({ id: session }, busUser(sent.envelope, 4))
    await harness.bus.observe({ id: session }, turnStart(2, 5))
    await harness.bus.observe({ id: session }, assistant(2, 0, 6, { inputTokens: 1, outputTokens: 1, totalTokens: 7 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(7)
  })

  it('charges the open turn in the runtime order and defers a mid-turn second envelope', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 1000 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'runtime order', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const send = (content: string) => harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content, threadId: thread.id })
    const session = sessionOf(harness.agentB.resident)
    const first = await send('one')
    await harness.bus.observe({ id: session }, turnStart(1, 1))
    await harness.bus.observe({ id: session }, busUser(first.envelope, 2))
    await harness.bus.observe({ id: session }, assistant(1, 0, 3, { inputTokens: 1, outputTokens: 1, totalTokens: 2 }))
    const second = await send('two')
    await harness.bus.observe({ id: session }, busUser(second.envelope, 4))
    await harness.bus.observe({ id: session }, assistant(1, 1, 5, { inputTokens: 1, outputTokens: 1, totalTokens: 3 }))
    expect(harness.bus.read(thread.id, harness.agentA).envelopes.map(envelope => envelope.delivery.charges)).toEqual([
      [{ sessionId: session, turn: 1, step: 0, tokens: 2 }, { sessionId: session, turn: 1, step: 1, tokens: 3 }], [],
    ])
    await harness.bus.observe({ id: session }, { type: 'turn/end', seq: SessionSeq(6), time: 6, data: { turn: 1, reason: { kind: 'completed' } } })
    await harness.bus.observe({ id: session }, turnStart(2, 7))
    await harness.bus.observe({ id: session }, assistant(2, 0, 8, { inputTokens: 1, outputTokens: 1, totalTokens: 4 }))
    expect(harness.bus.read(thread.id, harness.agentA).envelopes[1]?.delivery.charges)
      .toEqual([{ sessionId: session, turn: 2, step: 0, tokens: 4 }])
  })

  it('keeps the open turn charged to its first envelope across several mid-turn envelopes and later turns', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 1000 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'many', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const send = (content: string) => harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content, threadId: thread.id })
    const session = sessionOf(harness.agentB.resident)
    const end = (turn: number, seq: number): SessionEvent => ({
      type: 'turn/end', seq: SessionSeq(seq), time: seq, data: { turn, reason: { kind: 'completed' } },
    })
    const [one, two, three, four] = [await send('1'), await send('2'), await send('3'), await send('4')]
    await harness.bus.observe({ id: session }, turnStart(1, 1))
    await harness.bus.observe({ id: session }, busUser(one.envelope, 2))
    await harness.bus.observe({ id: session }, busUser(two.envelope, 3))
    await harness.bus.observe({ id: session }, busUser(three.envelope, 4))
    await harness.bus.observe({ id: session }, assistant(1, 0, 5, { inputTokens: 1, outputTokens: 1, totalTokens: 2 }))
    await harness.bus.observe({ id: session }, { type: 'step/end', seq: SessionSeq(6), time: 6, data: { turn: 1, step: 0 } })
    await harness.bus.observe({ id: session }, end(1, 7))
    await harness.bus.observe({ id: session }, turnStart(2, 8))
    await harness.bus.observe({ id: session }, assistant(2, 0, 9, { inputTokens: 1, outputTokens: 1, totalTokens: 3 }))
    await harness.bus.observe({ id: session }, end(2, 10))
    await harness.bus.observe({ id: session }, turnStart(3, 11))
    await harness.bus.observe({ id: session }, busUser(four.envelope, 12))
    await harness.bus.observe({ id: session }, assistant(3, 0, 13, { inputTokens: 1, outputTokens: 1, totalTokens: 4 }))
    expect(harness.bus.read(thread.id, harness.agentA).envelopes.map(envelope => envelope.delivery.charges)).toEqual([
      [{ sessionId: session, turn: 1, step: 0, tokens: 2 }],
      [],
      [{ sessionId: session, turn: 2, step: 0, tokens: 3 }],
      [{ sessionId: session, turn: 3, step: 0, tokens: 4 }],
    ])
  })

  it('drops a charge for an envelope that is no longer stored', async () => {
    const harness = await setup({ config: { perThreadTokenBudget: 1000 } })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'missing', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const sent = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'request', content: 'x', threadId: thread.id })
    const session = sessionOf(harness.agentB.resident)
    await harness.bus.observe({ id: session }, turnStart(1, 1))
    await harness.bus.observe({ id: session }, busUser({ ...sent.envelope, id: EnvelopeId('env-missing') }, 2))
    await harness.bus.observe({ id: session }, assistant(1, 0, 3, { inputTokens: 1, outputTokens: 1, totalTokens: 5 }))
    expect(harness.bus.thread(thread.id)?.tokensUsed).toBe(0)
  })

  it('ignores a cause that does not address the sender and rejects a mismatched thread', async () => {
    const harness = await setup({ bindings: true })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'bind', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const other = await harness.bus.openThread(harness.agentA, {
      topic: 'other', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const sent = await harness.bus.send(harness.agentA, { to: harness.agentB, act: 'bid', content: 'offer', threadId: thread.id })
    harness.sessions.set(sessionOf(harness.agentA.resident), harness.agentB.resident)
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'spoof', threadId: thread.id,
    }, sessionOf(harness.agentA.resident))).rejects.toMatchObject({ code: 'sender-spoofed' })
    harness.sessions.set(sessionOf(harness.agentA.resident), harness.agentA.resident)
    await cause(harness.bus, sessionOf(harness.agentA.resident), sent.envelope)
    expect(harness.bus.triggering(sessionOf(harness.agentA.resident), harness.agentA)).toBeUndefined()
    await cause(harness.bus, sessionOf(harness.agentB.resident), sent.envelope, 2)
    harness.sessions.set(sessionOf(harness.agentB.resident), harness.agentB.resident)
    await expect(harness.bus.send(harness.agentB, {
      to: harness.agentA, act: 'request', content: 'wrong thread', threadId: other.id,
    }, sessionOf(harness.agentB.resident))).rejects.toMatchObject({ code: 'cause-mismatch' })
    const reply = await harness.bus.send(harness.agentB, {
      to: harness.agentA, act: 'request', content: 'right thread', threadId: thread.id,
    }, sessionOf(harness.agentB.resident))
    expect(reply.envelope.causedBy).toBe(sent.envelope.id)
    await expect(harness.bus.send(harness.human, {
      to: harness.agentA, act: 'request', content: 'human session', threadId: thread.id,
    }, sessionOf(harness.agentA.resident))).rejects.toMatchObject({ code: 'sender-spoofed' })
    await harness.bus.observe({ id: sessionOf(harness.agentB.resident) }, {
      type: 'user/message', seq: SessionSeq(50), time: 50, surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: 'human' }], source: { kind: 'user' } }),
    })
    expect(harness.bus.triggering(sessionOf(harness.agentB.resident), harness.agentB)).toBeUndefined()
  })

  it('honors a stored closed thread and stops with the plugin', async () => {
    expect(() => busThreadSchema.parse({})).toThrow()
    expect(busThreadSchema.parse({
      id: 'thread-parsed', topic: 'parsed', participants: [{ kind: 'agent', resident: 'resident-a' }],
      starter: { kind: 'human', principal: 'ada' }, budgetRef: 'budget', state: 'open', tokensUsed: 0, createdAt: 1,
    }).id).toBe('thread-parsed')
    expect(busEnvelopeSchema.parse({
      id: 'env-parsed', threadId: 'thread-parsed', from: { kind: 'agent', resident: 'resident-a' },
      to: { kind: 'circle', id: 'circle-parsed' }, act: 'request', content: 'body', refs: [{ kind: 'signal', id: 'sig-1' }],
      deadline: '2026-11-13T00:00:00.000Z', priority: 'low', hop: 1, causedBy: 'env-cause', budgetRef: 'budget', createdAt: 2,
      delivery: { receipts: [{ recipient: { kind: 'human', principal: 'ada' }, state: 'delivered', mode: 'steer', sessionId: 'sess', inboxItemId: 'in', error: 'nope' }], charges: [{ sessionId: 'sess', turn: 1, step: 0, tokens: 1 }] },
    }).to).toEqual({ kind: 'circle', id: 'circle-parsed' })
    const ctx = new Context()
    const { createFakeClock, mountMemoryStorageDomain } = await import('@moonweaveai/orsus-agent-loop-testkit')
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const { busThreadDomainSpec } = await import('../src/schema.ts')
    const { createAgentBusPlugin } = await import('../src/index.ts')
    const closedId = ThreadId('thread-closed')
    const starter = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    const seeded = await ctx.storageDomain.open(busThreadDomainSpec)
    await seeded.table('thread').put(closedId, {
      id: closedId,
      topic: 'done',
      participants: [starter],
      starter,
      budgetRef: 'budget',
      state: 'closed',
      tokensUsed: 0,
      createdAt: 1,
    })
    await seeded.close()
    ctx.provide('residents', { get: () => undefined, openThread: () => Promise.reject(new Error('unused')) })
    ctx.provide('humanInbox', { post: () => Promise.reject(new Error('unused')) })
    await ctx.plugin(createAgentBusPlugin({ clock, createId: () => 'x' }), Config({}))
    await expect(ctx.agentBus.send(starter, {
      to: { kind: 'agent', resident: ResidentId('resident-b') }, act: 'request', content: 'late', threadId: closedId,
    })).rejects.toMatchObject({ code: 'thread-closed' })
    await expect(ctx.agentBus.freeze(closedId, 'no', { kind: 'human', principal: 'ada' })).rejects.toMatchObject({ code: 'thread-closed' })
    await expect(ctx.agentBus.unfreeze(closedId, { kind: 'human', principal: 'ada' })).rejects.toMatchObject({ code: 'thread-closed' })
    const bus = ctx.agentBus
    await ctx.fiber.dispose()
    await bus.observe({ id: SessionId('after') }, turnStart(1, 1))
    await expect(bus.send(starter, { to: starter, act: 'request', content: 'stopped' })).rejects.toMatchObject({ code: 'stopped' })
  })

  it('starts from the module plugin and mints random ids', async () => {
    const ctx = new Context()
    const { mountMemoryStorageDomain } = await import('@moonweaveai/orsus-agent-loop-testkit')
    await mountMemoryStorageDomain(ctx)
    ctx.provide('residents', { get: () => undefined, openThread: () => Promise.reject(new Error('unused')) })
    ctx.provide('humanInbox', { post: () => Promise.reject(new Error('unused')) })
    await apply(ctx, Config({}))
    const thread = await ctx.agentBus.openThread(
      { kind: 'agent', resident: ResidentId('resident-z') },
      { topic: 'random', participants: [], budgetRef: 'budget' },
    )
    expect(thread.id).toMatch(/^thread-[0-9a-f-]{36}$/)
    const session = Session.create(SessionId('sess-random'))
    Object.assign(ctx.agentBus, {
      observe: () => Promise.reject(new Error('observe failed')),
    })
    ctx.emit('session/event', session, turnStart(1, 1))
    await new Promise(resolve => setTimeout(resolve, 0))
    await ctx.fiber.dispose()
  })
})

it('refuses new keyed handoffs after the thread exhausts its token budget', async () => {
  const h = await setup({ config: { perThreadTokenBudget: 1 } })
  const thread = await h.bus.openThread(h.agentA, { topic: 'budget', participants: [h.agentB], budgetRef: 'budget' })
  const sent = await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'work', threadId: thread.id })
  const session = sessionOf(h.agentB.resident)
  await h.bus.observe({ id: session }, busUser(sent.envelope, 1))
  await h.bus.observe({ id: session }, turnStart(1, 2))
  await h.bus.observe({ id: session }, assistant(1, 0, 3, { inputTokens: 2, outputTokens: 0, totalTokens: 2 }))
  await h.bus.unfreeze(thread.id, h.human)
  await expect(h.bus.handoff('over-budget', h.agentA, { to: h.agentB, act: 'handoff', content: 'new work', threadId: thread.id }))
    .rejects.toMatchObject({ code: 'budget-frozen' })
  await h.ctx.fiber.dispose()
})
