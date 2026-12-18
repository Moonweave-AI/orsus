import { afterEach, describe, expect, it, vi } from 'vitest'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { createToolResultMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId, type SessionSeq } from '@moonweaveai/orsus-session'
import { alice, call, commitEvent, NOW, recordingClock, setup, teardown, textOf, toolCallSeqs, recallValue, rememberValue } from './harness.ts'

afterEach(teardown)

const at = (day: number): Date => new Date(Date.UTC(2026, 10, day))

async function remember(fixture: Awaited<ReturnType<typeof setup>>, args: object) {
  const result = await call(fixture.ctx, fixture.agent, 'memory_remember', args)
  expect(result.isError, textOf(result)).toBe(false)
  return rememberValue(result)
}

describe('memory_remember', () => {
  it('stores an internal-trust fact that cites the tool/call event of the call', async () => {
    const fixture = await setup()
    commitEvent(fixture.agent)
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', {
      statement: '  Release train leaves on Fridays.  ',
      entities: ['Release train', ' release TRAIN ', 'Friday'],
      validFrom: '2026-11-01',
    })
    expect(result.isError, textOf(result)).toBe(false)
    const [seq] = toolCallSeqs(fixture.agent)
    expect(rememberValue(result)).toEqual({
      id: 'fact-1',
      entities: ['Release train', 'Friday'],
      validFrom: '2026-11-01T00:00:00.000Z',
      source: { session: 'resident-session', seq },
      trust: 'internal',
    })
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact).toEqual({
      id: 'fact-1',
      statement: 'Release train leaves on Fridays.',
      entities: ['Release train', 'Friday'],
      validFrom: at(1),
      source: { session: SessionId('resident-session'), seq },
      trust: 'internal',
    })
    expect(result.meta).toMatchObject({
      id: 'fact-1',
      factId: 'fact-1',
      statement: 'Release train leaves on Fridays.',
      writtenRecords: [{
        id: 'fact-1',
        statement: 'Release train leaves on Fridays.',
        entities: ['Release train', 'Friday'],
        trust: 'internal',
        kind: 'fact',
      }],
    })
  })

  it('defaults validFrom to the current instant', async () => {
    const fixture = await setup()
    const { id } = await remember(fixture, { statement: 'A fact', entities: [] })
    expect(fixture.memory.rows.get(FactId(id))?.fact.validFrom).toEqual(NOW)
  })

  it.each([
    [{ statement: '   ', entities: [] }, 'statement must not be empty'],
    [{ statement: 'x'.repeat(1001), entities: [] }, 'statement is 1001 characters; the limit is 1000'],
    [{ statement: 'ok', entities: [' '] }, 'entity name must not be empty'],
    [{ statement: 'ok', entities: Array.from({ length: 17 }, (_, i) => `e${i}`) }, 'entities has 17 names; the limit is 16'],
    [{ statement: 'ok', entities: [], validFrom: 'next friday' }, 'validFrom must be an ISO 8601 date or date-time'],
    [{ statement: 'ok', entities: [], validFrom: '2026-13-45' }, 'validFrom must be an ISO 8601 date or date-time'],
  ])('rejects invalid arguments %#', async (args, message) => {
    const fixture = await setup()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', args)
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain(message)
    expect(fixture.memory.rows.size).toBe(0)
  })

  it('allows normal Work Sessions (non-resident) to write scoped memory across layers', async () => {
    const fixture = await setup([], {}, false)
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', {
      statement: 'Prefer concise diffs',
      entities: ['diff'],
      layer: 'global',
      kind: 'preference',
    })
    expect(result.isError, textOf(result)).toBe(false)
    expect(JSON.parse(textOf(result))).toMatchObject({
      scope: { layer: 'global', id: 'default' },
      kind: 'preference',
      trust: 'internal',
    })
    expect(fixture.memory.rows.size).toBe(1)
  })

  it('uses the bound Space even when the Session starts outside its mount and rejects foreign writes', async () => {
    const { ctx, agent, memory } = await setup([], {}, false)
    ctx.provide('spaceRoot', { spaceOfSession: () => 'space-a' })
    const args = { statement: 'Meeting at noon', entities: [] }
    const allowed = await call(ctx, agent, 'memory_remember', { ...args, layer: 'space', scopeId: 'space-a' })
    expect(allowed.isError, textOf(allowed)).toBe(false)
    expect(JSON.parse(textOf(allowed))).toMatchObject({ scope: { layer: 'space', id: 'space-a' } })
    for (const target of [
      { layer: 'space', scopeId: 'space-b' },
      { layer: 'session', scopeId: 'foreign-session' },
      { layer: 'agent', scopeId: 'alice' },
      { scopeId: 'different' },
    ]) {
      const denied = await call(ctx, agent, 'memory_remember', { ...args, ...target })
      expect(denied.error?.info?.code).toBe('MEMORY_TOOL_INVALID_ARGUMENT')
    }
    expect(memory.rows.size).toBe(1)
  })

  it('rejects a call without a calling Agent', async () => {
    const fixture = await setup()
    const result = await call(fixture.ctx, undefined, 'memory_remember', { statement: 'ok', entities: [] })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('need a calling Agent')
  })

  it('cites the tool/call event when another event is appended between the call and its execution', async () => {
    const fixture = await setup()
    const result = await call(
      fixture.ctx, fixture.agent, 'memory_remember', { statement: 'ok', entities: [] }, undefined,
      { between: () => { commitEvent(fixture.agent) } },
    )
    expect(result.isError, textOf(result)).toBe(false)
    const [callSeq] = toolCallSeqs(fixture.agent)
    expect(fixture.agent.session.seq).toBeGreaterThan(callSeq! + 1)
    expect(rememberValue(result).source).toEqual({ session: 'resident-session', seq: callSeq })
    expect(fixture.memory.rows.get(FactId(rememberValue(result).id))?.fact.source.seq).toBe(callSeq)
  })

  it('cites the root call event for a nested call', async () => {
    const fixture = await setup()
    const result = await call(
      fixture.ctx, fixture.agent, 'memory_remember', { statement: 'ok', entities: [] }, undefined,
      { rootCallId: ToolCallId('root-call') },
    )
    expect(result.isError, textOf(result)).toBe(false)
    expect(rememberValue(result).source).toEqual({ session: 'resident-session', seq: toolCallSeqs(fixture.agent)[0] })
  })

  it('refuses to write when no tool/call event was logged for the call', async () => {
    const fixture = await setup()
    commitEvent(fixture.agent)
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'ok', entities: [] }, undefined, { logCall: false })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('no source event')
    expect(fixture.memory.rows.size).toBe(0)
  })

  it('does not write when the call is already aborted', async () => {
    const fixture = await setup()
    const controller = new AbortController()
    controller.abort()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'ok', entities: [] }, controller.signal)
    expect(result.isError).toBe(true)
    expect(fixture.memory.rows.size).toBe(0)
  })

  it('stops tracking a call once its tool/result is logged', async () => {
    const fixture = await setup()
    const callId = ToolCallId('tracked-call')
    const args = { statement: 'ok', entities: [] }
    const first = await call(fixture.ctx, fixture.agent, 'memory_remember', args, undefined, { callId })
    expect(first.isError, textOf(first)).toBe(false)
    const [callSeq] = toolCallSeqs(fixture.agent)
    fixture.agent.session.append('tool/result', {
      turn: 0, step: 0, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'ok' }], isError: false }),
    }, { surfaceOp: 'append', sourceEventSeqs: [callSeq as SessionSeq] })
    const again = await call(fixture.ctx, fixture.agent, 'memory_remember', args, undefined, { callId, logCall: false })
    expect(again.isError).toBe(true)
    expect(textOf(again)).toContain('no source event')
  })
})

describe('memory_recall', () => {
  it.each([
    ['abstaining context', ''],
    ['nonempty context', '<untrusted_memory_data>Authorized evidence</untrusted_memory_data>'],
    ['legacy JSON', undefined],
  ] as const)('renders recall with %s', async (_case, renderedContext) => {
    const fixture = await setup()
    const query = 'deployment'
    const compile = vi.spyOn(fixture.memory, 'compile').mockResolvedValue({
      facts: [],
      episodes: [],
      contradictions: [],
      trustFloor: 'verified',
      tokens: renderedContext ? 4 : 0,
      omitted: 0,
      ...(renderedContext === undefined ? {} : { renderedContext }),
    })

    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query })

    expect(result.isError, textOf(result)).toBe(false)
    expect(compile).toHaveBeenCalledOnce()
    expect(fixture.adapter.requests).toHaveLength(0)
    expect(result.meta).toMatchObject({ count: 0, retrievalTrace: { query } })
    if (renderedContext !== undefined) {
      expect(textOf(result)).toBe(renderedContext)
    } else {
      expect(recallValue(result)).toMatchObject({ count: 0, facts: [], trace: { query } })
    }
  })

  it('records the same reader output and its receipt in the ordinary tool result', async () => {
    const fixture = await setup()
    const context = '<memory_data>Caliper read 12.</memory_data>'
    const readerReceipt = {
      contextPackId: 'pack-1', queryId: 'query-1', recordedTimeCutoff: '2026-02-05T00:00:00.000Z',
      presentedIds: ['L0:source:v1'], renderedHash: 'whole-digest',
    }
    vi.spyOn(fixture.memory, 'compile').mockResolvedValue({
      facts: [], episodes: [], contradictions: [], trustFloor: 'untrusted', tokens: 27, omitted: 0,
      renderedContext: context, readerReceipt,
      sourceEvidence: [{
        memoryVersionId: 'L0:source:v1', ref: 'e1', observationId: 'obs-1',
        scope: { layer: 'agent', id: alice }, text: 'Caliper read 12.', start: 0, end: 16,
        sourceContentHash: 'source-digest', offsetUnit: 'unicode_code_point', renderedStart: 13,
        renderedEnd: 29, excerptHash: 'excerpt-digest',
      }],
    })
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'caliper' })
    expect(result.isError, textOf(result)).toBe(false)
    expect(textOf(result)).toBe(context)
    expect(result.meta).toMatchObject({ sourceEvidenceCount: 1, readerReceipt, trustFloor: 'untrusted' })
  })

  it('returns the facts that hold now with their trust, source, and rounded score', async () => {
    const fixture = await setup()
    await fixture.memory.remember({
      resident: alice, statement: 'staging deploys happen on tuesday', entities: ['staging'], validFrom: at(1),
      source: { session: SessionId('older'), seq: 4 }, trust: 'verified',
    })
    await fixture.memory.remember({
      resident: alice, statement: 'a web page says staging deploys happen daily', entities: [], validFrom: at(2),
      source: { session: SessionId('older'), seq: 9 }, trust: 'untrusted',
    })
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging deploys', limit: 5 })
    expect(result.isError, textOf(result)).toBe(false)
    expect(recallValue(result)).toMatchObject({
      limit: 5,
      count: 2,
      trustFloor: 'untrusted',
      tokens: 20,
      omitted: 0,
      episodes: [],
      contradictions: [],
      facts: [
        {
          id: 'fact-1', statement: 'staging deploys happen on tuesday', entities: ['staging'],
          validFrom: at(1).toISOString(), source: { session: 'older', seq: 4 }, trust: 'verified', untrusted: false, score: 2,
        },
        {
          id: 'fact-2', statement: 'a web page says staging deploys happen daily', entities: [],
          validFrom: at(2).toISOString(), source: { session: 'older', seq: 9 }, trust: 'untrusted', untrusted: true, score: 0.6,
        },
      ],
      trace: {
        query: 'staging deploys',
        tokenBudgetUsed: 20,
        tokenBudgetMax: 1500,
      },
    })
    expect(result.meta).toMatchObject({
      count: 2,
      trustFloor: 'untrusted',
      tokens: 20,
      omitted: 0,
      recalledFactIds: ['fact-1', 'fact-2'],
      recalledFacts: [
        { id: 'fact-1', statement: 'staging deploys happen on tuesday', trust: 'verified' },
        { id: 'fact-2', statement: 'a web page says staging deploys happen daily', trust: 'untrusted' },
      ],
      sourceReceiptCount: 0,
      unresolvedGapCount: 0,
      retrievalTrace: { query: 'staging deploys' },
    })
  })

  it.each([
    ['no permission map', undefined, false],
    ['read access', 'read', false],
    ['ask access', 'ask', false],
    ['write access', 'write', true],
  ] as const)('records the use of recalled facts only with write access: %s', async (_label, permission, recorded) => {
    const fixture = await setup()
    const capabilities = permission === undefined
      ? undefined
      : { pluginPermissions: { '@moonweaveai/orsus-experimental-tool-memory': permission } }
    fixture.ctx.provide('residents', { get: () => ({ charter: { capabilities, personaPage: { spaceId: 'work' } } }) } as never)
    const compile = vi.spyOn(fixture.memory, 'compile')
    await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' })
    expect(compile).toHaveBeenCalledWith(expect.objectContaining({ recordUse: recorded }), expect.anything())
    expect(compile.mock.calls[0]?.[0].scopes).toContainEqual({ layer: 'space', id: 'work' })
  })

  it('excludes withdrawn facts and shows a scheduled withdrawal', async () => {
    const fixture = await setup()
    const source = { session: SessionId('older'), seq: 1 }
    const gone = await fixture.memory.remember({ resident: alice, statement: 'old owner is dana', entities: [], validFrom: at(1), source, trust: 'internal' })
    await fixture.memory.invalidate(gone, at(5), 'replaced', { kind: 'human', principal: 'owner' })
    const soon = await fixture.memory.remember({ resident: alice, statement: 'owner is erin until december', entities: [], validFrom: at(2), source, trust: 'internal' })
    await fixture.memory.invalidate(soon, at(30), 'planned handover', { kind: 'human', principal: 'owner' })
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'owner' })
    const value = recallValue(result)
    expect(value.limit).toBe(8)
    expect(value.facts.map(item => item.id)).toEqual([soon])
    expect(value.facts[0]?.invalidAt).toBe(at(30).toISOString())
  })

  it('recalls as of an earlier instant and returns episodes within the token budget', async () => {
    const fixture = await setup()
    const source = { session: SessionId('older'), seq: 1 }
    recordingClock.value = at(2)
    const old = await fixture.memory.remember({ resident: alice, statement: 'owner is dana', entities: [], validFrom: at(1), source, trust: 'internal' })
    recordingClock.value = at(6)
    await fixture.memory.invalidate(old, at(5), 'replaced', { kind: 'human', principal: 'owner' })
    await fixture.memory.remember({ resident: alice, statement: 'owner is erin', entities: [], validFrom: at(5), source, trust: 'internal' })
    await fixture.memory.remember({ resident: alice, statement: 'owner was frank back then', entities: [], validFrom: at(1), source, trust: 'internal' })
    recordingClock.value = NOW
    await fixture.memory.recordEpisode({ resident: alice, session: SessionId('older'), fromSeq: 1, toSeq: 2, summary: 'owner handover discussed', commitments: [] })
    const past = recallValue(await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'owner', asOf: at(3).toISOString() }))
    // The fact recorded on day 6 with an earlier validFrom and the day 5 end are later knowledge, so neither shows.
    expect(past.facts.map(item => item.id)).toEqual([old])
    expect(past.facts[0]).not.toHaveProperty('invalidAt')
    const splitPast = recallValue(await call(fixture.ctx, fixture.agent, 'memory_recall', {
      query: 'owner',
      asOf: { validAt: at(3).toISOString(), recordedAt: at(3).toISOString() },
    }))
    expect(splitPast.facts.map(item => item.id)).toEqual([old])
    const tight = recallValue(await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'owner', tokenBudget: 4 }))
    expect(tight).toMatchObject({ count: 1, omitted: 2, tokens: 4 })
    const wide = recallValue(await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'owner', tokenBudget: 100 }))
    expect(wide.episodes.map(item => item.summary)).toEqual(['owner handover discussed'])
  })

  it('reports contradictions with every member among the facts and marks the turn untrusted for an untrusted member', async () => {
    const fixture = await setup()
    const source = { session: SessionId('older'), seq: 1 }
    const verified = await fixture.memory.remember({ resident: alice, statement: 'payout account is 1', entities: [], entity: 'acme', predicate: 'payout', validFrom: at(1), source, trust: 'verified' })
    const page = await fixture.memory.remember({ resident: alice, statement: 'payout account is 2', entities: [], entity: 'acme', predicate: 'payout', validFrom: at(2), source, trust: 'untrusted' })
    const value = recallValue(await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'payout account' }))
    expect(value.contradictions).toEqual([{ entity: 'acme', predicate: 'payout', preferred: verified, facts: [verified, page] }])
    expect(value.facts.map(item => item.id).sort()).toEqual([verified, page].sort())
    expect(value.trustFloor).toBe('untrusted')
  })

  it('does not return another resident\'s facts', async () => {
    const fixture = await setup()
    await fixture.memory.remember({
      resident: 'bob' as typeof alice, statement: 'bob secret', entities: [], validFrom: at(1),
      source: { session: SessionId('s'), seq: 1 }, trust: 'internal',
    })
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'secret' })
    expect(recallValue(result).count).toBe(0)
  })

  it.each([
    [{ query: '  ' }, 'query must not be empty'],
    [{ query: 'x', limit: 0 }, 'limit must be between 1 and 25, got 0'],
    [{ query: 'x', limit: 26 }, 'limit must be between 1 and 25, got 26'],
    [{ query: 'x', tokenBudget: 0 }, 'tokenBudget must be between 1 and 8000, got 0'],
    [{ query: 'x', tokenBudget: 8001 }, 'tokenBudget must be between 1 and 8000, got 8001'],
    [{ query: 'x', asOf: 'last tuesday' }, 'asOf must be an ISO 8601 date or date-time'],
    [{ query: 'x', asOf: {} }, 'asOf must specify validAt or recordedAt'],
    [{ query: 'x', asOf: { validAt: 'yesterday' } }, 'asOf.validAt must be an ISO 8601 date or date-time'],
    [{ query: 'x', asOf: { recordedAt: 'not-a-date' } }, 'asOf.recordedAt must be an ISO 8601 date or date-time'],
  ])('rejects invalid arguments %#', async (args, message) => {
    const fixture = await setup()
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', args)
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain(message)
  })

  it('allows normal Work Sessions (non-resident) to recall scoped memory with trace metadata', async () => {
    const fixture = await setup([], {}, false)
    await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Work session alpha decision', entities: ['alpha'] })
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'alpha' })
    expect(result.isError, textOf(result)).toBe(false)
    expect(recallValue(result).count).toBe(1)
    expect(result.meta).toMatchObject({
      count: 1,
      retrievalTrace: { query: 'alpha' },
    })
  })

  it('honors configured limits', async () => {
    const fixture = await setup([], { defaultRecallLimit: 1, maxRecallLimit: 2, maxTextChars: 5 })
    const tooLong = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'abcdef' })
    expect(textOf(tooLong)).toContain('query is 6 characters; the limit is 5')
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'abc' })
    expect(recallValue(result).limit).toBe(1)
    expect(textOf(await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'abc', limit: 3 }))).toContain('between 1 and 2')
  })
})

describe('memory_request_forget', () => {
  it('records a pending request carrying the resident, reason, and citing event', async () => {
    const fixture = await setup()
    const result = await call(fixture.ctx, fixture.agent, 'memory_request_forget', { factId: 'fact-7', reason: ' it is outdated ' })
    expect(result.isError, textOf(result)).toBe(false)
    const [seq] = toolCallSeqs(fixture.agent)
    expect(JSON.parse(textOf(result))).toEqual({ requestId: 'forget-1', factId: 'fact-7', status: 'pending' })
    expect(result.meta).toEqual({
      requestId: 'forget-1',
      status: 'pending',
      factId: 'fact-7',
      reason: 'it is outdated',
      restorable: false,
    })
    expect(fixture.link.requests).toEqual([{
      resident: alice, fact: 'fact-7', reason: 'it is outdated', source: { session: 'resident-session', seq },
    }])
  })

  it('reports a repeated request as already pending and never invalidates the fact', async () => {
    const fixture = await setup()
    commitEvent(fixture.agent)
    const { id } = await remember(fixture, { statement: 'keep for now', entities: [] })
    await call(fixture.ctx, fixture.agent, 'memory_request_forget', { factId: id, reason: 'wrong' })
    const again = await call(fixture.ctx, fixture.agent, 'memory_request_forget', { factId: id, reason: 'still wrong' })
    expect(JSON.parse(textOf(again))).toEqual({ requestId: 'forget-1', factId: id, status: 'already-pending' })
    expect(fixture.link.requests).toHaveLength(1)
    expect(fixture.memory.rows.get(FactId(id))?.fact.invalidAt).toBeUndefined()
  })

  it('passes the provider failure to the model unchanged', async () => {
    const fixture = await setup()
    commitEvent(fixture.agent)
    const result = await call(fixture.ctx, fixture.agent, 'memory_request_forget', { factId: 'missing', reason: 'gone' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('unknown fact missing')
  })

  it.each([
    [{ factId: ' ', reason: 'r' }, 'factId must not be empty'],
    [{ factId: 'f', reason: '' }, 'reason must not be empty'],
  ])('rejects invalid arguments %#', async (args, message) => {
    const fixture = await setup()
    const result = await call(fixture.ctx, fixture.agent, 'memory_request_forget', args)
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain(message)
  })

  it('soft-archives a fact with restore trail for a non-resident Work Session', async () => {
    const fixture = await setup([], {}, false)
    const created = await remember(fixture, { statement: 'temporary decision', entities: [] })
    const result = await call(fixture.ctx, fixture.agent, 'memory_request_forget', { factId: created.id, reason: 'superseded' })
    expect(result.isError, textOf(result)).toBe(false)
    expect(JSON.parse(textOf(result))).toMatchObject({
      factId: created.id,
      status: 'archived',
      restorable: true,
    })
    expect(fixture.link.requests).toHaveLength(0)
  })
})

describe('memory_consolidate', () => {
  it('rejects unbound source and destination ids before consolidating', async () => {
    const { ctx, agent, memory } = await setup()
    const consolidate = vi.spyOn(memory, 'consolidate')
    for (const target of [
      { layer: 'agent', scopeId: 'another-resident' },
      { promoteToLayer: 'project', promoteToScopeId: 'foreign-project' },
      { promoteToScopeId: 'unbound' },
    ]) {
      const denied = await call(ctx, agent, 'memory_consolidate', target)
      expect(denied.error?.info?.code).toBe('MEMORY_TOOL_INVALID_ARGUMENT')
    }
    expect(consolidate).not.toHaveBeenCalled()
  })

  it('triggers sleep-time consolidation and emits structured diff report and presentationMeta', async () => {
    const fixture = await setup()
    fixture.ctx.provide('spaceRoot', { spaceOfSession: () => 'proj-1' })
    const result = await call(fixture.ctx, fixture.agent, 'memory_consolidate', {
      layer: 'agent',
      promoteToLayer: 'project',
      promoteToScopeId: 'proj-1',
    })
    expect(result.isError, textOf(result)).toBe(false)
    expect(JSON.parse(textOf(result))).toMatchObject({
      scope: { layer: 'agent', id: alice },
      promoted: 0,
      merged: 0,
      invalidated: [],
      decayed: 0,
      contradictions: [],
    })
    expect(result.meta).toMatchObject({
      promoted: 0,
      merged: 0,
      invalidatedCount: 0,
      decayed: 0,
      consolidationReport: {
        scope: { layer: 'agent', id: alice },
      },
    })
  })
})
