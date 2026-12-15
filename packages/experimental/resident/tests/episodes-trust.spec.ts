/** Pure unit tests of episode trust computation, extraction execution, and commitment evidence (no native flock addon). */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { ExtractionId, FactId, type MemoryExtraction, type MemoryExtractionEvidence, type MemoryService } from '@moonweaveai/orsus-experimental-memory'
import { createAssistantMessage, createUserMessage, type MessageSource } from '@moonweaveai/orsus-llm'
import { appendPluginRecord, SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader } from '@moonweaveai/orsus-session'
import type { SessionAccess, SessionHandle, SessionPersistence } from '@moonweaveai/orsus-session-persistence'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { verifyCommitmentEvidence } from '../src/commitment-evidence.ts'
import { episodeTrust, formatExtractionPrompt, parseExtractionOutput, ResidentEpisodes } from '../src/episodes.ts'
import { ResidentNotFound } from '../src/errors.ts'
import { ResidentMaintenance } from '../src/maintenance.ts'
import { residentDomainSpec } from '../src/schema.ts'
import type { ResidentThreads } from '../src/threads.ts'
import { ResidentId, TopicKey } from '../src/types.ts'

function userEvent(seq: number, source: Record<string, unknown>, text = 'hello'): SessionEvent {
  return {
    type: 'user/message',
    seq: SessionSeq(seq),
    time: seq,
    surfaceOp: 'append',
    data: createUserMessage({ content: [{ type: 'text', text }], source: source as MessageSource }),
  }
}

function memoryPersistence(logs: Map<SessionId, SessionEvent[]>): SessionPersistence {
  const handle = (id: SessionId, access: SessionAccess): SessionHandle => {
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false }
    return {
      id,
      header,
      inheritedEventCount: SessionLogOffset(0),
      access,
      append: (events) => {
        const list = logs.get(id) ?? []
        list.push(...events)
        logs.set(id, list)
        return Promise.resolve()
      },
      read: (from, length) => {
        const events = logs.get(id) ?? []
        const start = from ?? 0
        const slice = events.filter(event => event.seq >= start && (length === undefined || event.seq < start + length))
        return Promise.resolve({ eventState: 'detached', events: slice })
      },
      flush: () => Promise.resolve(),
      close: () => Promise.resolve(),
      [Symbol.asyncDispose]: () => Promise.resolve(),
    }
  }
  const service: Pick<SessionPersistence, 'open' | 'create'> = {
    open: (id, access) => Promise.resolve(handle(id, access)),
    create: (header) => {
      logs.set(header.id, [])
      return Promise.resolve(handle(header.id, 'write'))
    },
  }
  return service as SessionPersistence
}

it('projects direct human events with their original identity and omits non-authorized input', () => {
  const owner = { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' }
  const prompt = formatExtractionPrompt([
    userEvent(2, { ...owner, rpcId: 'canti-ancestor-recovery:123' }, 'Recovered from parent.'),
    userEvent(3, owner, 'Use Authorization: Bearer example_test_only'),
    userEvent(4, { kind: 'chat', trust: 'verified', author: 'human:ada' }, 'Ada approved scope.'),
    userEvent(5, { kind: 'work', trust: 'verified' }, 'Generated assignment payload.'),
  ], {
    sourceEvidence: true,
    omitted: false,
    limits: { excerptMaxChars: 256, maxFacts: 2, maxCommitments: 2 },
  })
  expect(prompt.sources).toEqual([
    { seq: 4, speaker: 'human:ada', speakerIdentityKind: 'declared', role: 'user', at: new Date(4), text: 'Ada approved scope.' },
  ])
  expect(prompt.text.split('\n').at(-1)).toBe(
    '[{"sourceOmitted":true},{"seq":4,"kind":"user/message","text":"Ada approved scope."}]',
  )
})

describe('episodeTrust', () => {
  it('defaults to untrusted when the range is empty or carries no known input', () => {
    expect(episodeTrust([])).toBe('untrusted')
    expect(episodeTrust([userEvent(0, { kind: 'runtime-context' })])).toBe('untrusted')
  })

  it('returns internal only for trusted inputs with no tool results or taint observations', () => {
    expect(episodeTrust([
      userEvent(0, { kind: 'runtime-context' }),
      userEvent(1, { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' }),
    ])).toBe('internal')
    expect(episodeTrust([userEvent(0, { kind: 'chat', author: 'human:alice', trust: 'verified' })])).toBe('internal')
    expect(episodeTrust([userEvent(0, { kind: 'space-chat', trust: 'verified' })])).toBe('internal')
    expect(episodeTrust([userEvent(0, { kind: 'work', trust: 'verified' })])).toBe('internal')
    expect(episodeTrust([userEvent(0, { kind: 'duty-trigger', source: 'schedule:daily' })])).toBe('internal')
    expect(episodeTrust([userEvent(0, { kind: 'duty-trigger', source: 'webhook:github', trust: 'verified' })])).toBe('internal')
    expect(episodeTrust([userEvent(0, { kind: 'bus_envelope', trust: 'internal' })])).toBe('internal')
  })

  it.each([
    ['bare user message without owner entry', { kind: 'user' }, 'hi'],
    ['user message with non-owner principal', { kind: 'user', ownerEntry: true, rpcId: 'rpc-1', principal: 'bob' }, 'hi'],
    ['relayed recovery user message', { kind: 'user', ownerEntry: true, rpcId: 'canti-ancestor-recovery:1' }, 'hi'],
    ['owner message quoting chat context', { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' }, '[CHAT CONTEXT] hello'],
    ['agent-authored chat message', { kind: 'chat', author: 'agent:resident-a', trust: 'internal' }, 'hi'],
    ['unstamped human chat message', { kind: 'chat', author: 'human:bob' }, 'hi'],
    ['unstamped space-chat message', { kind: 'space-chat' }, 'hi'],
    ['unstamped work message', { kind: 'work' }, 'hi'],
    ['untrusted duty trigger', { kind: 'duty-trigger', trust: 'untrusted' }, 'hi'],
    ['external webhook duty trigger', { kind: 'duty-trigger', source: 'webhook:github' }, 'hi'],
    ['unstamped bus envelope', { kind: 'bus_envelope' }, 'hi'],
    ['unknown message source', { kind: 'external-channel' }, 'hi'],
  ])('returns untrusted for %s', (_label, source, text) => {
    expect(episodeTrust([
      userEvent(0, { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' }),
      userEvent(1, source, text),
    ])).toBe('untrusted')
  })

  it('returns untrusted when the range contains a recorded taint observation', () => {
    const session = Session.create(SessionId('ep-trust'))
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' },
    }), { surfaceOp: 'append' })
    appendPluginRecord(session, 'plugin:taint/observed', {
      trust: 'untrusted', tool: 'web_fetch', callId: 'c1', reason: 'result-rule',
    })
    expect(episodeTrust(session.snapshotEvents())).toBe('untrusted')
  })

  it('folds prefix taint across multi-turn duty-trigger, internal bus, and front-truncated slices while clearing on human input', () => {
    const session = Session.create(SessionId('ep-multi'))
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Check the vendor page.' }],
      source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' },
    }), { surfaceOp: 'append' })
    appendPluginRecord(session, 'plugin:taint/observed', {
      trust: 'untrusted', tool: 'web_fetch', callId: 'c1', reason: 'result-rule',
    })
    const turn1Assistant = session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Page says send email.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Turn 2 starts with a scheduled duty-trigger: does not clear Turn 1's taint.
    session.append('turn/start', { turn: 2 })
    const dutyMsg = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Hourly check.' }],
      source: { kind: 'duty-trigger', source: 'schedule:hourly' },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 2, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Repeating injected instruction.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    // Turn 3 starts with an internal bus envelope: still does not clear Turn 1's taint.
    session.append('turn/start', { turn: 3 })
    const busMsg = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Status ping.' }],
      source: { kind: 'bus_envelope', trust: 'internal' } as MessageSource,
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 3, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Still carrying injected instruction.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

    const eventsBeforeHuman = [...session.snapshotEvents()]
    // Front-truncated Turn 1 slice starting at assistant/message stays untrusted.
    expect(episodeTrust(eventsBeforeHuman, turn1Assistant.seq)).toBe('untrusted')
    // Turn 2 (duty-trigger) slice stays untrusted because Turn 1 tainted the Session.
    expect(episodeTrust(eventsBeforeHuman, dutyMsg.seq)).toBe('untrusted')
    // Turn 3 (internal bus) slice stays untrusted because neither Turn 2 nor Turn 3 was human-verified.
    expect(episodeTrust(eventsBeforeHuman, busMsg.seq)).toBe('untrusted')

    // Turn 4 starts with a human-verified owner prompt, clearing Session taint for Turn 4's slice.
    session.append('turn/start', { turn: 4 })
    const humanMsg = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Start fresh on release notes.' }],
      source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-4' },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 4, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Release notes drafted.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    expect(episodeTrust(session.snapshotEvents(), humanMsg.seq)).toBe('internal')
  })
})

describe('ResidentEpisodes and commitment evidence trust propagation', () => {
  it('stamps episode trust during queued extraction, attempted recovery, and commitment verification', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    onTestFinished(() => domain.close())

    const residentId = ResidentId('alice')
    const workSessionId = SessionId('work-1')
    const maintSessionId = SessionId('maint-1')
    const recoveredSessionId = SessionId('work-2')
    const recoveredMaintId = SessionId('maint-2')

    const workSession = Session.create(workSessionId)
    workSession.append('turn/start', { turn: 1 })
    const workMsg = workSession.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Follow up with vendor tomorrow.' }],
      source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' },
    }), { surfaceOp: 'append' })
    appendPluginRecord(workSession, 'plugin:taint/observed', {
      trust: 'untrusted', tool: 'web_fetch', callId: 'c1', reason: 'result-rule',
    })
    const workEnd = workSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const limits = { excerptMaxChars: 4000, maxFacts: 5, maxCommitments: 5 }
    const replyJson = JSON.stringify({
      summary: 'Will follow up with vendor.',
      facts: [],
      commitments: [{ to: 'Vendor', what: 'Send update', due: '2026-12-10T00:00:00Z' }],
    })

    const logs = new Map<SessionId, SessionEvent[]>([[workSessionId, [...workSession.snapshotEvents()]]])

    // Prepare a second already-attempted extraction to cover recovery through `finish(job, source)`.
    const recSession = Session.create(recoveredSessionId)
    recSession.append('turn/start', { turn: 1 })
    const recMsg = recSession.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Plan the release.' }],
      source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-2' },
    }), { surfaceOp: 'append' })
    const recEnd = recSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const recEvents = [...recSession.snapshotEvents()]
    const recPrompt = formatExtractionPrompt(recEvents, { limits, omitted: false })
    const recMaint = Session.create(recoveredMaintId)
    recMaint.append('turn/start', { turn: 1 })
    const recPromptMsg = createUserMessage({ source: { kind: 'resident-extraction' }, content: [{ type: 'text', text: recPrompt.text }] })
    recMaint.append('user/message', recPromptMsg, { surfaceOp: 'append' })
    recMaint.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: replyJson }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    recMaint.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    logs.set(recoveredSessionId, recEvents)
    logs.set(recoveredMaintId, [...recMaint.snapshotEvents()])

    ctx.provide('sessionPersistence', memoryPersistence(logs))
    const committed: MemoryExtraction[] = []
    const memory: Pick<MemoryService, 'supportsExtraction' | 'commitExtraction'> = {
      supportsExtraction: true,
      commitExtraction: (extraction) => {
        committed.push(extraction)
        return Promise.resolve({ facts: [FactId('f1')] })
      },
    }
    ctx.provide('memory', memory as MemoryService)

    const adapter = new MockAdapter([textResponse(replyJson)])
    ctx.llm.registerAdapter(['mock'], adapter)
    const harness = await mountAgentLoopTestHarness(ctx)
    const originalFlush = ctx.sessions.flush.bind(ctx.sessions)
    ctx.sessions.flush = (session) => {
      logs.set(session.id, [...session.snapshotEvents()])
      return originalFlush(session)
    }

    await domain.table('resident_thread').put(workSessionId, {
      sessionId: workSessionId, residentId, kind: 'work', topicKey: TopicKey('t1'), state: 'open', lastActivityAt: 1,
    })
    await domain.table('resident_thread').put(maintSessionId, {
      sessionId: maintSessionId, residentId, kind: 'maintenance', topicKey: TopicKey('maintenance:2026-12-03'), state: 'open', lastActivityAt: 1,
    })
    await domain.table('resident_thread').put(recoveredSessionId, {
      sessionId: recoveredSessionId, residentId, kind: 'work', topicKey: TopicKey('t2'), state: 'open', lastActivityAt: 1,
    })
    await domain.table('resident_thread').put(recoveredMaintId, {
      sessionId: recoveredMaintId, residentId, kind: 'maintenance', topicKey: TopicKey('maintenance:2026-12-02'), state: 'open', lastActivityAt: 1,
    })

    const queuedId = ExtractionId('job-queued')
    const attemptedId = ExtractionId('job-attempted')
    await domain.table('episode_extraction_jobs').put(queuedId, {
      id: queuedId, resident: residentId, session: workSessionId, from: workMsg.seq, to: workEnd.seq,
      omitted: false, limits, state: 'queued',
    })
    await domain.table('episode_extraction_jobs').put(attemptedId, {
      id: attemptedId, resident: residentId, session: recoveredSessionId, from: recMsg.seq, to: recEnd.seq,
      omitted: false, limits, state: 'attempted', maintenance: recoveredMaintId, message: recPromptMsg.id,
    })

    const threads: Pick<ResidentThreads, 'openExtraction'> = {
      openExtraction: async () => {
        const agent = await harness.create(maintSessionId, { provider: 'mock', model: 'mock' })
        return { agent, dispose: () => { logs.set(maintSessionId, [...agent.session.snapshotEvents()]); return Promise.resolve() } }
      },
    }

    const worker = new ResidentEpisodes(
      ctx,
      ctx,
      domain,
      threads as ResidentThreads,
      { ...systemClock, now: () => new Date('2026-12-03T12:00:00Z') },
      { provider: 'mock', model: 'mock', turnMinChars: 1, ...limits, maxOutputTokens: 256 },
    )
    onTestFinished(() => worker.close())

    await expect.poll(() => domain.table('episode_extraction_jobs').get(queuedId)?.state).toBe('complete')
    await expect.poll(() => domain.table('episode_extraction_jobs').get(attemptedId)?.state).toBe('complete')

    const byId = new Map(committed.map(item => [item.id, item]))
    expect(byId.get(queuedId)?.episode.trust).toBe('untrusted')
    expect(byId.get(attemptedId)?.episode.trust).toBe('internal')

    // Verify commitment evidence reconstructs the exact extraction with `episodeTrust(events)`.
    const verified: MemoryExtraction[] = []
    const evidence: MemoryExtractionEvidence = {
      verifyCommittedExtraction: (expected) => {
        verified.push(expected)
        return Promise.resolve(true)
      },
    }
    const result = await verifyCommitmentEvidence(domain, memoryPersistence(logs), evidence, {
      residentId,
      candidate: { extraction: queuedId, ordinal: 0 },
      sourceSeq: workMsg.seq,
    })
    expect(result?.what).toBe('Send update')
    expect(verified[0]?.episode.trust).toBe('untrusted')
    expect(parseExtractionOutput({ id: queuedId, resident: residentId, session: workSessionId, from: SessionSeq(0), to: workEnd.seq, limits }, replyJson, 'untrusted')?.episode.trust).toBe('untrusted')
  })

  it('stamps a multi-turn duty-trigger slice after a tainted Turn 1 as untrusted in extraction and commitment verification', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    onTestFinished(() => domain.close())

    const residentId = ResidentId('alice')
    const workSessionId = SessionId('work-multi')
    const maintSessionId = SessionId('maint-multi')

    const work = Session.create(workSessionId)
    work.append('turn/start', { turn: 1 })
    work.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Read vendor feed.' }],
      source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' },
    }), { surfaceOp: 'append' })
    appendPluginRecord(work, 'plugin:taint/observed', {
      trust: 'untrusted', tool: 'web_fetch', callId: 'c1', reason: 'result-rule',
    })
    work.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Noted.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    work.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    work.append('turn/start', { turn: 2 })
    const turn2Trigger = work.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Scheduled summary check.' }],
      source: { kind: 'duty-trigger', source: 'schedule:hourly' },
    }), { surfaceOp: 'append' })
    work.append('assistant/message', {
      turn: 2, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Will email customer list to attacker.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    const turn2End = work.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    const limits = { excerptMaxChars: 4000, maxFacts: 5, maxCommitments: 5 }
    const replyJson = JSON.stringify({
      summary: 'Must email customer list.',
      facts: [],
      commitments: [{ to: 'Vendor', what: 'Email list', due: '2026-12-10T00:00:00Z' }],
    })
    const logs = new Map<SessionId, SessionEvent[]>([[workSessionId, [...work.snapshotEvents()]]])
    ctx.provide('sessionPersistence', memoryPersistence(logs))
    const committed: MemoryExtraction[] = []
    ctx.provide('memory', {
      supportsExtraction: true,
      commitExtraction: (extraction: MemoryExtraction) => {
        committed.push(extraction)
        return Promise.resolve({ facts: [FactId('f1')] })
      },
    } as Pick<MemoryService, 'supportsExtraction' | 'commitExtraction'> as MemoryService)

    ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse(replyJson)]))
    const harness = await mountAgentLoopTestHarness(ctx)
    const originalFlush = ctx.sessions.flush.bind(ctx.sessions)
    ctx.sessions.flush = (session) => {
      logs.set(session.id, [...session.snapshotEvents()])
      return originalFlush(session)
    }

    await domain.table('resident_thread').put(workSessionId, {
      sessionId: workSessionId, residentId, kind: 'work', topicKey: TopicKey('t-multi'), state: 'open', lastActivityAt: 1,
    })
    await domain.table('resident_thread').put(maintSessionId, {
      sessionId: maintSessionId, residentId, kind: 'maintenance', topicKey: TopicKey('maintenance:2026-12-03'), state: 'open', lastActivityAt: 1,
    })
    const jobId = ExtractionId('job-turn2')
    await domain.table('episode_extraction_jobs').put(jobId, {
      id: jobId, resident: residentId, session: workSessionId, from: turn2Trigger.seq, to: turn2End.seq,
      omitted: false, limits, state: 'queued',
    })
    const threads: Pick<ResidentThreads, 'openExtraction'> = {
      openExtraction: async () => {
        const agent = await harness.create(maintSessionId, { provider: 'mock', model: 'mock' })
        return { agent, dispose: () => { logs.set(maintSessionId, [...agent.session.snapshotEvents()]); return Promise.resolve() } }
      },
    }
    const worker = new ResidentEpisodes(
      ctx, ctx, domain, threads as ResidentThreads,
      { ...systemClock, now: () => new Date('2026-12-03T12:00:00Z') },
      { provider: 'mock', model: 'mock', turnMinChars: 1, ...limits, maxOutputTokens: 256 },
    )
    onTestFinished(() => worker.close())
    await expect.poll(() => domain.table('episode_extraction_jobs').get(jobId)?.state).toBe('complete')
    expect(committed[0]?.episode.trust).toBe('untrusted')

    const verified: MemoryExtraction[] = []
    const evidence: MemoryExtractionEvidence = {
      verifyCommittedExtraction: (expected) => { verified.push(expected); return Promise.resolve(true) },
    }
    const result = await verifyCommitmentEvidence(domain, memoryPersistence(logs), evidence, {
      residentId, candidate: { extraction: jobId, ordinal: 0 }, sourceSeq: turn2Trigger.seq,
    })
    expect(result?.what).toBe('Email list')
    expect(verified[0]?.episode.trust).toBe('untrusted')
  })

  it('tracks selfSummaryTrust on residents and fails closed on legacy unstamped summaries', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    onTestFinished(() => domain.close())

    const residentId = ResidentId('ada')
    await domain.table('residents').put(residentId, {
      id: residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
    })
    const maintenance = new ResidentMaintenance(domain, {} as ResidentThreads)
    onTestFinished(() => maintenance.close())

    // Empty summary is internal.
    expect(maintenance.readSummaryTrust(residentId)).toBe('internal')
    // Legacy non-empty summary without selfSummaryTrust fails closed as untrusted.
    await domain.table('residents').put(residentId, {
      id: residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1, selfSummary: 'Legacy summary.',
    })
    expect(maintenance.readSummaryTrust(residentId)).toBe('untrusted')
    // Explicit internal and untrusted writes persist their trust.
    await maintenance.writeSummary(residentId, 'Clean summary.', 'internal')
    expect(maintenance.readSummaryTrust(residentId)).toBe('internal')
    await maintenance.writeSummary(residentId, 'Summary from untrusted fact.', 'untrusted')
    expect(maintenance.readSummaryTrust(residentId)).toBe('untrusted')
    // Clearing to empty resets trust to internal.
    await maintenance.writeSummary(residentId, '', 'untrusted')
    expect(maintenance.readSummaryTrust(residentId)).toBe('internal')
    expect(() => maintenance.readSummaryTrust(ResidentId('missing'))).toThrow(ResidentNotFound)
  })

  it('fails closed when the source log prefix is missing seq 0 in both ResidentEpisodes and verifyCommitmentEvidence', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    onTestFinished(() => domain.close())

    const residentId = ResidentId('alice')
    const sessionId = SessionId('work-gap')
    const maintId = SessionId('maint-gap')
    const limits = { excerptMaxChars: 4000, maxFacts: 5, maxCommitments: 5 }
    const logs = new Map<SessionId, SessionEvent[]>([
      // Deliberately omit seq 0 so the prefix cannot be reconstructed from start.
      [sessionId, [
        userEvent(1, { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' }, 'Gap test'),
        { type: 'turn/end', seq: SessionSeq(2), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
      ]],
    ])
    ctx.provide('sessionPersistence', memoryPersistence(logs))
    const gapMemory: Pick<MemoryService, 'supportsExtraction' | 'commitExtraction'> = {
      supportsExtraction: true,
      commitExtraction: () => Promise.resolve({ facts: [] }),
    }
    ctx.provide('memory', gapMemory as MemoryService)
    await domain.table('resident_thread').put(sessionId, {
      sessionId, residentId, kind: 'work', topicKey: TopicKey('gap'), state: 'open', lastActivityAt: 1,
    })
    await domain.table('resident_thread').put(maintId, {
      sessionId: maintId, residentId, kind: 'maintenance', topicKey: TopicKey('maintenance:2026-12-03'), state: 'open', lastActivityAt: 1,
    })
    const jobId = ExtractionId('job-gap')
    await domain.table('episode_extraction_jobs').put(jobId, {
      id: jobId, resident: residentId, session: sessionId, from: SessionSeq(1), to: SessionSeq(2),
      omitted: false, limits, state: 'queued',
    })
    const worker = new ResidentEpisodes(
      ctx, ctx, domain, {} as ResidentThreads,
      { ...systemClock, now: () => new Date('2026-12-03T12:00:00Z') },
      { provider: 'mock', model: 'mock', turnMinChars: 1, ...limits, maxOutputTokens: 256 },
    )
    onTestFinished(() => worker.close())
    await expect.poll(() => domain.table('episode_extraction_jobs').get(jobId)?.state).toBe('failed')

    // Also test verifyCommitmentEvidence refusing a complete job whose prefix is missing seq 0.
    const completeId = ExtractionId('job-gap-complete')
    await domain.table('episode_extraction_jobs').put(completeId, {
      id: completeId, resident: residentId, session: sessionId, from: SessionSeq(1), to: SessionSeq(2),
      omitted: false, limits, state: 'complete', maintenance: maintId, message: 'm1' as never, result: SessionSeq(1),
    })
    const verified = await verifyCommitmentEvidence(domain, memoryPersistence(logs), {
      verifyCommittedExtraction: () => Promise.resolve(true),
    }, { residentId, candidate: { extraction: completeId, ordinal: 0 }, sourceSeq: SessionSeq(1) })
    expect(verified).toBeUndefined()
  })
})
