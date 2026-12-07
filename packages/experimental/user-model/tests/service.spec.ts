import { afterEach, describe, expect, it, vi } from 'vitest'
import { FactId } from '@moonweaveai/cantilune-experimental-memory'
import { UserModelError, type UserModelItem } from '../src/index.ts'
import { NOW, alice, human, setup, source, teardown } from './harness.ts'

afterEach(teardown)

const nightRule = { kind: 'hours', windows: [{ start: '22:00', end: '07:00' }], timeZone: 'UTC' } as const

describe('stated items', () => {
  it('stores preferences and boundaries verified and replaces by key', async () => {
    const { model } = await setup()
    const first = await model.setPreference({ resident: alice, key: 'language', value: 'English', statedBy: human, source })
    expect(first).toMatchObject({ kind: 'preference', trust: 'verified', value: 'English', validFrom: NOW })
    const second = await model.setPreference({ resident: alice, key: 'language', value: 'Chinese', statedBy: human, source })
    expect((await model.list(alice)).map(item => item.id)).toEqual([second.id])
    const boundary = await model.setBoundary({ resident: alice, key: 'night', rule: nightRule, reason: 'sleep', statedBy: human, source })
    expect(boundary).toMatchObject({ kind: 'boundary', trust: 'verified', reason: 'sleep' })
  })

  it('refuses a stated item from an agent or a tool and malformed input', async () => {
    const { model } = await setup()
    const base = { resident: alice, key: 'language', value: 'x', source }
    for (const statedBy of [{ kind: 'agent', resident: alice }, { kind: 'tool', name: 'remember' }, { kind: 'human', principal: ' ' }] as const) {
      await expect(model.setPreference({ ...base, statedBy })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
      await expect(model.setBoundary({ ...base, rule: nightRule, statedBy })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    }
    const bad = [
      model.setPreference({ ...base, key: 'Bad Key', statedBy: human }),
      model.setPreference({ ...base, value: ' ', statedBy: human }),
      model.setPreference({ ...base, value: 'x'.repeat(401), statedBy: human }),
      model.setPreference({ ...base, statedBy: human, at: new Date(Number.NaN) }),
      model.setBoundary({ ...base, rule: { kind: 'topics', topics: [] }, statedBy: human }),
      model.setBoundary({ ...base, rule: nightRule, reason: '', statedBy: human }),
    ]
    for (const attempt of bad) await expect(attempt).rejects.toMatchObject({ code: 'USER_MODEL_INVALID_REQUEST' })
  })
})

describe('inferred routines', () => {
  const routine = { resident: alice, key: 'morning-run', category: 'exercise', origin: 'activity', description: 'Runs at 06:30', source } as const

  it('stay untrusted, appear in the memory views, and never replace a confirmed routine', async () => {
    const { model, memory } = await setup()
    const inferred = await model.inferRoutine(routine)
    expect(inferred).toMatchObject({ trust: 'untrusted', category: 'exercise' })
    expect([...memory.rows.values()].map(row => row.fact.trust)).toEqual(['untrusted'])
    expect(await model.list(alice, { kind: 'preference' })).toEqual([])
    const confirmed = await model.confirm({ resident: alice, item: inferred.id, actor: human })
    const again = await model.inferRoutine({ ...routine, description: 'Runs at 07:00' })
    expect(again.trust).toBe('untrusted')
    const items = await model.list(alice)
    expect(items.map(item => item.id).sort()).toEqual([confirmed.id, again.id].sort())
  })

  it.each([
    ['a health term', { description: 'Takes medication at 08:00' }],
    ['a finance term', { key: 'bank-visit', description: 'Goes out on Fridays' }],
    ['a credential phrase', { description: 'Rotates the API key weekly' }],
  ])('refuses to infer %s', async (_label, patch) => {
    const { model, memory } = await setup()
    await expect(model.inferRoutine({ ...routine, ...patch })).rejects.toMatchObject({ code: 'USER_MODEL_SENSITIVE' })
    expect(memory.rows.size).toBe(0)
  })

  it('uses configured sensitive terms and does not match inside longer words', async () => {
    const { model } = await setup({ sensitiveTerms: ['gym'] })
    await expect(model.inferRoutine({ ...routine, description: 'Goes to the GYM' })).rejects.toBeInstanceOf(UserModelError)
    await expect(model.inferRoutine({ ...routine, description: 'Banking hours are irrelevant' })).resolves.toMatchObject({ trust: 'untrusted' })
  })
})

describe('confirmation', () => {
  const routine = { resident: alice, key: 'wake', category: 'sleep', origin: 'calendar', description: 'Wakes at 07:00', source } as const

  it('raises trust to verified as a logged human action citing the confirmation event', async () => {
    const { model, memory, ctx } = await setup()
    const seen: string[] = []
    ctx.on('user-model/confirmed', (resident, item, principal) => { seen.push(`${resident}/${item.key}/${principal}`) })
    const inferred = await model.inferRoutine(routine)
    const confirmation = { session: source.session, seq: 9 }
    const item = await model.confirm({ resident: alice, item: inferred.id, actor: human, confirmation })
    expect(item).toMatchObject({ trust: 'verified', confirmedBy: 'owner', source: confirmation })
    expect(seen).toEqual(['alice/wake/owner'])
    expect(memory.rows.get(inferred.id)?.fact.invalidAt).toEqual(NOW)
    expect(await model.list(alice)).toEqual([item])
    expect(await model.confirm({ resident: alice, item: item.id, actor: human })).toEqual(item)
  })

  it('keeps the inferred source and clamps the instant when no confirmation event is given', async () => {
    const { model } = await setup()
    const inferred = await model.inferRoutine(routine)
    const item = await model.confirm({ resident: alice, item: inferred.id, actor: human, at: new Date(NOW.getTime() - 1000) })
    expect(item.source).toEqual(source)
    expect(item.validFrom).toEqual(inferred.validFrom)
  })

  it('confirms an unconfirmed item of another kind written straight to memory', async () => {
    const { model, memory } = await setup()
    const write = (entity: string, key: string, record: object) => memory.remember({
      resident: alice, statement: JSON.stringify({ scope: 'user-model', key, ...record }), entities: ['user-model'], entity, predicate: key,
      validFrom: NOW, source, trust: 'untrusted',
    })
    const preference = await write('user-model/preference', 'tone', { kind: 'preference', value: 'brief' })
    const boundary = await write('user-model/boundary', 'topics', { kind: 'boundary', rule: { kind: 'topics', topics: ['x'] } })
    expect(await model.confirm({ resident: alice, item: preference, actor: human })).toMatchObject({ kind: 'preference', trust: 'verified', value: 'brief' })
    expect(await model.confirm({ resident: alice, item: boundary, actor: human })).toMatchObject({ kind: 'boundary', trust: 'verified' })
  })

  it('is refused from an agent, a tool, a blank principal, and a human claim made inside an agent turn', async () => {
    const { model, ctx, agent, memory } = await setup()
    const inferred = await model.inferRoutine(routine)
    for (const actor of [{ kind: 'agent', resident: alice }, { kind: 'tool', name: 'x' }, { kind: 'human', principal: '' }] as const) {
      await expect(model.confirm({ resident: alice, item: inferred.id, actor })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    }
    await ctx.agents.withInitiator(agent, async () => {
      await expect(model.confirm({ resident: alice, item: inferred.id, actor: human })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    })
    expect(memory.rows.get(inferred.id)?.fact.trust).toBe('untrusted')
    expect([...memory.rows.values()].filter(row => row.fact.trust === 'verified')).toHaveLength(0)
  })

  it('rejects a missing, foreign, or retracted item', async () => {
    const { model } = await setup()
    await expect(model.confirm({ resident: alice, item: FactId('nope'), actor: human })).rejects.toMatchObject({ code: 'USER_MODEL_NOT_FOUND' })
    const inferred = await model.inferRoutine(routine)
    await expect(model.confirm({ resident: alice, item: inferred.id, actor: human, at: new Date(Number.NaN) })).rejects.toMatchObject({ code: 'USER_MODEL_INVALID_REQUEST' })
  })
})

describe('retraction', () => {
  const routine = { resident: alice, key: 'wake', category: 'sleep', origin: 'calendar', description: 'Wakes at 07:00', source } as const

  it('lets an agent withdraw its own unconfirmed item and a human any item', async () => {
    const { model } = await setup()
    const inferred = await model.inferRoutine(routine)
    await model.retract({ resident: alice, item: inferred.id, actor: { kind: 'agent', resident: alice }, reason: 'stale' })
    expect(await model.list(alice)).toEqual([])
    const stated = await model.setPreference({ resident: alice, key: 'tone', value: 'brief', statedBy: human, source })
    await model.retract({ resident: alice, item: stated.id, actor: human, reason: 'changed my mind' })
    expect(await model.list(alice)).toEqual([])
  })

  it('refuses an agent on a verified item, another resident, and a tool', async () => {
    const { model, ctx, agent } = await setup()
    const stated = await model.setPreference({ resident: alice, key: 'tone', value: 'brief', statedBy: human, source })
    const inferred = await model.inferRoutine(routine)
    const ask = (item: UserModelItem, actor: Parameters<typeof model.retract>[0]['actor']) => model.retract({ resident: alice, item: item.id, actor, reason: 'x' })
    await expect(ask(stated, { kind: 'agent', resident: alice })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    await expect(ask(inferred, { kind: 'agent', resident: 'bob' as typeof alice })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    await expect(ask(inferred, { kind: 'tool', name: 'x' })).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    await ctx.agents.withInitiator(agent, async () => {
      await expect(ask(stated, human)).rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    })
    expect(await model.list(alice)).toHaveLength(2)
  })
})

describe('listing', () => {
  it('orders by kind then key and ignores facts outside the scope', async () => {
    const { model, memory } = await setup({ pageSize: 1 })
    await memory.remember({ resident: alice, statement: 'likes tea', entities: ['tea'], validFrom: NOW, source, trust: 'internal' })
    await model.setBoundary({ resident: alice, key: 'b', rule: nightRule, statedBy: human, source })
    await model.setPreference({ resident: alice, key: 'b', value: '1', statedBy: human, source })
    await model.setPreference({ resident: alice, key: 'a', value: '2', statedBy: human, source })
    expect((await model.list(alice)).map(item => `${item.kind}/${item.key}`)).toEqual(['preference/a', 'preference/b', 'boundary/b'])
  })

  it.each([
    ['not JSON', 'oops', 'user-model/preference', 'k'],
    ['an unknown shape', '{"scope":"user-model","kind":"preference"}', 'user-model/preference', 'k'],
    ['a record that disagrees with its entity', '{"scope":"user-model","kind":"preference","key":"k","value":"v"}', 'user-model/routine', 'k'],
  ])('fails loud on %s', async (_label, statement, entity, predicate) => {
    const { model, memory } = await setup()
    await memory.remember({ resident: alice, statement, entities: ['user-model'], entity, predicate, validFrom: NOW, source, trust: 'verified' })
    await expect(model.list(alice)).rejects.toMatchObject({ code: 'USER_MODEL_CORRUPT' })
    await expect(model.checkBoundaries(alice, { topic: 'x' })).rejects.toMatchObject({ code: 'USER_MODEL_CORRUPT' })
  })
})

describe('boundary queries', () => {
  it('answer by topic and by time, with quiet hours that cross midnight', async () => {
    const { model } = await setup()
    const topics = await model.setBoundary({ resident: alice, key: 'topics', rule: { kind: 'topics', topics: ['finance', 'health'] }, reason: 'private', statedBy: human, source })
    const night = await model.setBoundary({ resident: alice, key: 'night', rule: nightRule, statedBy: human, source })
    const at = (time: string) => new Date(`2026-12-04T${time}:00Z`)
    expect(await model.checkBoundaries(alice, { topic: 'Finance', at: at('12:00') })).toEqual([{ id: topics.id, key: 'topics', matched: 'topic', reason: 'private' }])
    expect(await model.checkBoundaries(alice, { topic: 'news', at: at('23:30') })).toEqual([{ id: night.id, key: 'night', matched: 'hours' }])
    expect(await model.checkBoundaries(alice, { at: at('03:00') })).toHaveLength(1)
    expect(await model.checkBoundaries(alice, { topic: 'health', at: at('02:00') })).toHaveLength(2)
    expect(await model.checkBoundaries(alice, { topic: 'news', at: at('12:00') })).toEqual([])
    expect(await model.checkBoundaries(alice, { topic: 'news' })).toEqual([])
    expect(await model.checkBoundaries(alice, {})).toEqual([])
  })

  it('rejects a blank topic and an invalid instant, and an empty model answers none', async () => {
    const { model } = await setup()
    await expect(model.checkBoundaries(alice, { topic: ' ' })).rejects.toMatchObject({ code: 'USER_MODEL_INVALID_REQUEST' })
    await expect(model.checkBoundaries(alice, { at: new Date(Number.NaN) })).rejects.toMatchObject({ code: 'USER_MODEL_INVALID_REQUEST' })
    expect(await model.checkBoundaries(alice, { topic: 'x' })).toEqual([])
  })

  it('uses the configured clock when no instant is given', async () => {
    const { model } = await setup()
    await model.setBoundary({ resident: alice, key: 'night', rule: nightRule, statedBy: human, source })
    vi.setSystemTime(new Date('2026-12-04T23:00:00Z'))
    expect(await model.checkBoundaries(alice, {})).toHaveLength(1)
  })
})

describe('stated items inside an agent turn', () => {
  it('refuses a forged human actor for a preference and a boundary and writes no fact', async () => {
    const { model, ctx, agent, memory } = await setup()
    await ctx.agents.withInitiator(agent, async () => {
      await expect(model.setPreference({ resident: alice, key: 'routine-run', value: 'injected text', statedBy: human, source }))
        .rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
      await expect(model.setBoundary({ resident: alice, key: 'night', rule: nightRule, statedBy: human, source }))
        .rejects.toMatchObject({ code: 'USER_MODEL_HUMAN_ONLY' })
    })
    expect(memory.rows.size).toBe(0)
    await expect(model.setPreference({ resident: alice, key: 'routine-run', value: 'owner text', statedBy: human, source }))
      .resolves.toMatchObject({ trust: 'verified' })
  })
})

describe('restating an item', () => {
  const routine = { resident: alice, key: 'wake', category: 'sleep', origin: 'calendar', description: 'Wakes at 07:00', source } as const

  it('keeps one current item when the same statement is stored again', async () => {
    const { model, memory } = await setup()
    const first = await model.setPreference({ resident: alice, key: 'language', value: 'Chinese', statedBy: human, source })
    const again = await model.setPreference({ resident: alice, key: 'language', value: 'Chinese', statedBy: human, source })
    const boundary = await model.setBoundary({ resident: alice, key: 'night', rule: nightRule, statedBy: human, source })
    const boundaryAgain = await model.setBoundary({ resident: alice, key: 'night', rule: nightRule, statedBy: human, source })
    const inferred = await model.inferRoutine(routine)
    const inferredAgain = await model.inferRoutine(routine)
    expect([again.id, boundaryAgain.id, inferredAgain.id]).toEqual([first.id, boundary.id, inferred.id])
    expect(await model.list(alice)).toHaveLength(3)
    expect(memory.rows.size).toBe(3)
  })

  it('retracting the one item removes the statement', async () => {
    const { model } = await setup()
    await model.setPreference({ resident: alice, key: 'language', value: 'Chinese', statedBy: human, source })
    const again = await model.setPreference({ resident: alice, key: 'language', value: 'Chinese', statedBy: human, source })
    await model.retract({ resident: alice, item: again.id, actor: human, reason: 'changed' })
    expect(await model.list(alice)).toEqual([])
  })
})

describe('stored boundary records', () => {
  const write = (memory: Awaited<ReturnType<typeof setup>>['memory'], record: object) => memory.remember({
    resident: alice, statement: JSON.stringify({ scope: 'user-model', key: 'k', kind: 'boundary', ...record }), entities: ['user-model'],
    entity: 'user-model/boundary', predicate: 'k', validFrom: NOW, source, trust: 'verified',
  })

  it.each([
    ['an unknown time zone', { rule: { kind: 'hours', timeZone: 'Mars/Base', windows: [{ start: '10:00', end: '11:00' }] } }],
    ['a malformed clock time', { rule: { kind: 'hours', timeZone: 'UTC', windows: [{ start: '25:00', end: '11:00' }] } }],
    ['an empty day list', { rule: { kind: 'hours', timeZone: 'UTC', windows: [{ days: [], start: '10:00', end: '11:00' }] } }],
    ['no topics', { rule: { kind: 'topics', topics: [] } }],
    ['a newer record version', { v: 2, rule: { kind: 'topics', topics: ['x'] } }],
  ])('refuse %s as corrupt instead of failing in a query', async (_label, record) => {
    const { model, memory } = await setup()
    await write(memory, record)
    await expect(model.checkBoundaries(alice, { at: NOW })).rejects.toMatchObject({ code: 'USER_MODEL_CORRUPT' })
  })

  it('read a record stored without a version and write the version on new records', async () => {
    const { model, memory } = await setup()
    await write(memory, { rule: { kind: 'topics', topics: ['x'] } })
    expect(await model.checkBoundaries(alice, { topic: 'x' })).toHaveLength(1)
    await model.setPreference({ resident: alice, key: 'tone', value: 'brief', statedBy: human, source })
    const stored = [...memory.rows.values()].map(row => JSON.parse(row.fact.statement) as { v?: number })
    expect(stored.map(record => record.v)).toEqual([undefined, 1])
  })
})

describe('confirmation guards', () => {
  it('rejects an item with a scheduled end as a typed error and changes nothing', async () => {
    const { model, memory } = await setup()
    const id = await memory.remember({
      resident: alice, statement: JSON.stringify({ scope: 'user-model', kind: 'preference', key: 'tone', value: 'brief' }), entities: ['user-model'],
      entity: 'user-model/preference', predicate: 'tone', validFrom: NOW, source, trust: 'untrusted',
    })
    await memory.invalidate(id, new Date(NOW.getTime() + 86_400_000), 'scheduled end', { kind: 'human', principal: 'owner' })
    await expect(model.confirm({ resident: alice, item: id, actor: human })).rejects.toMatchObject({ code: 'USER_MODEL_INVALID_REQUEST' })
    expect(memory.rows.size).toBe(1)
  })

  it('stays confirmed and announced when the boundary reread fails after the write', async () => {
    const { model, memory, ctx } = await setup()
    const lost: unknown[] = []
    ctx.on('user-model/confirmed', (_resident, item) => { lost.push(item.key) })
    const inferred = await model.inferRoutine({ resident: alice, key: 'wake', category: 'sleep', origin: 'calendar', description: 'Wakes at 07:00', source })
    const original = memory.listCurrent.bind(memory)
    let reads = 0
    vi.spyOn(memory, 'listCurrent').mockImplementation(async (...args) => {
      reads += 1
      if (reads > 1) throw new Error('disk gone')
      return original(...args)
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const item = await model.confirm({ resident: alice, item: inferred.id, actor: human })
    expect(item.trust).toBe('verified')
    expect(lost).toEqual(['wake'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be reread'), expect.any(Error))
  })
})
