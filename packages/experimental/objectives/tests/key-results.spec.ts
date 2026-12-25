import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BindingSourceId, KeyResultBound, KeyResultId, KeyResultNotFound, ObjectiveNotFound, ObjectivesAuthorityDenied, ObjectivesInvalid,
  ObjectivesLimitExceeded, type KeyResultBinding, type KeyResultTarget, type ObjectiveId,
} from '../src/index.ts'
import { ada, alice, boot, contexts, keyResult, objective, PERIOD } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const aggregate = (patch: Record<string, unknown> = {}): KeyResultBinding =>
  ({ kind: 'record-aggregate', source: BindingSourceId('deals'), op: 'sum', property: 'amount', ...patch })

it('stores a note at the same value and rechecks the current objective before writing', async () => {
  const h = await boot()
  const objectiveRow = await objective(h)
  const result = await keyResult(h, objectiveRow.id)
  await expect(h.objectives.recordValue(result.id, result.current, ada, { authorize() { throw new Error('Permission changed') } }))
    .rejects.toThrow('Permission changed')
  expect(h.objectives.keyResult(result.id)?.history).toEqual([])
  await h.clock.advance(50)
  const saved = await h.objectives.recordValue(result.id, result.current, ada, { note: '  Verified the count  ' })
  expect(saved.history).toMatchObject([{ value: result.current, note: 'Verified the count' }])
  expect(h.objectives.objective(objectiveRow.id)?.updatedAt).toBe(h.clock.now().getTime())
})

describe('creating an objective with its key results', () => {
  const input = { title: 'Grow', owner: ada, period: PERIOD, createdBy: ada }
  const result = (title: string) => ({ title, target: { kind: 'number' as const, start: 0, goal: 10 } })

  it('stores them in the order given, whatever their ids are', async () => {
    const ids = ['o', 'c', 'b', 'a']
    const h = await boot({ ids: () => ids.shift() ?? 'spare' })
    const o = await h.objectives.createObjective({ ...input, keyResults: ['First', 'Second', 'Third'].map(result) })
    expect(h.objectives.keyResults(o.id).map(row => [row.title, row.setBy])).toEqual([['First', ada], ['Second', ada], ['Third', ada]])
  })

  it('stores nothing when a key result is refused', async () => {
    const h = await boot({ config: { maxKeyResultsPerObjective: 1 } })
    await expect(h.objectives.createObjective({ ...input, keyResults: [result('A'), result('B')] })).rejects.toBeInstanceOf(ObjectivesLimitExceeded)
    await expect(h.objectives.createObjective({ ...input, keyResults: [result(' ')] })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.createObjective({ ...input, createdBy: undefined, keyResults: [result('A')] })).rejects.toBeInstanceOf(ObjectivesInvalid)
    expect(h.objectives.objectives()).toEqual([])
  })
})

describe('creating key results', () => {
  it('defaults to a manual key result at the target start with weight 1', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id, { target: { kind: 'number', start: 5, goal: 50, unit: 'deals' } })
    expect(k).toMatchObject({ weight: 1, binding: { kind: 'manual' }, current: 5, state: 'ok', setBy: ada, history: [], progress: 0 })
    expect(h.objectives.keyResult(k.id)).toEqual(k)
    expect(h.objectives.keyResult(KeyResultId('x'))).toBeUndefined()
    expect(await keyResult(h, o.id, { target: { kind: 'boolean' } })).toMatchObject({ current: 0 })
    expect(await keyResult(h, o.id, { target: { kind: 'task-rate' } })).toMatchObject({ current: 0 })
    const seeded = await keyResult(h, o.id, { current: 40 })
    expect(seeded).toMatchObject({ current: 40, progress: 0.4, history: [{ value: 40, by: ada }] })
  })

  it('starts a bound key result without data', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id, { binding: aggregate() })
    expect(k).toMatchObject({ state: 'no-data', progress: 0 })
    await expect(keyResult(h, o.id, { binding: aggregate(), current: 3 })).rejects.toBeInstanceOf(ObjectivesInvalid)
  })

  it('rejects malformed targets', async () => {
    const h = await boot()
    const o = await objective(h)
    const bad: KeyResultTarget[] = [
      { kind: 'number', start: Number.NaN, goal: 1 },
      { kind: 'number', start: 0, goal: Number.POSITIVE_INFINITY },
      { kind: 'currency', start: 0, goal: 1, currency: 'usd' },
      { kind: 'number', start: 0, goal: 1, unit: '' },
      { kind: 'boolean', extra: 1 } as KeyResultTarget,
    ]
    for (const target of bad) await expect(keyResult(h, o.id, { target })).rejects.toBeInstanceOf(ObjectivesInvalid)
    expect(h.objectives.keyResults(o.id)).toEqual([])
  })

  it('rejects malformed bindings', async () => {
    const h = await boot()
    const o = await objective(h)
    const bad: KeyResultBinding[] = [
      aggregate({ op: 'count' }),
      aggregate({ property: undefined }),
      aggregate({ source: '' }),
      aggregate({ filter: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i])) }),
      aggregate({ filter: { a: Number.NaN } }),
      { kind: 'task-rate', scope: { kind: '', id: 'x' } },
    ]
    for (const binding of bad) await expect(keyResult(h, o.id, { binding })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await keyResult(h, o.id, { binding: aggregate({ op: 'count', property: undefined, filter: { stage: 'won', ok: true, n: 1 } }) })
  })

  it('rejects a binding the target kind cannot follow', async () => {
    const h = await boot()
    const o = await objective(h)
    await expect(keyResult(h, o.id, { target: { kind: 'boolean' }, binding: aggregate() })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, o.id, { target: { kind: 'task-rate' }, binding: aggregate() })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, o.id, { binding: { kind: 'task-rate', scope: { kind: 'project', id: 'p' } } }))
      .rejects.toBeInstanceOf(ObjectivesInvalid)
    await keyResult(h, o.id, { target: { kind: 'task-rate' }, binding: { kind: 'task-rate', scope: { kind: 'project', id: 'p' } } })
    await keyResult(h, o.id, { target: { kind: 'currency', start: 0, goal: 9, currency: 'EUR' }, binding: aggregate() })
  })

  it('rejects bad weights, bad initial values, blank titles, and a missing objective', async () => {
    const h = await boot()
    const o = await objective(h)
    for (const weight of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e6 + 1, Number.MAX_VALUE]) {
      await expect(keyResult(h, o.id, { weight })).rejects.toBeInstanceOf(ObjectivesInvalid)
    }
    await expect(keyResult(h, o.id, { target: { kind: 'boolean' }, current: 2 })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, o.id, { current: Number.NaN })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, o.id, { current: 1e13 })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, o.id, { target: { kind: 'number', start: -1e308, goal: 1e308 } })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, o.id, { title: ' ' })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(keyResult(h, 'ghost' as ObjectiveId)).rejects.toBeInstanceOf(ObjectiveNotFound)
    expect(() => h.objectives.keyResults('ghost' as ObjectiveId)).toThrow(ObjectiveNotFound)
  })

  it('bounds key results per objective', async () => {
    const h = await boot({ config: { maxKeyResultsPerObjective: 2 } })
    const o = await objective(h)
    const other = await objective(h, 'other')
    await keyResult(h, o.id)
    await keyResult(h, o.id)
    await expect(keyResult(h, o.id)).rejects.toBeInstanceOf(ObjectivesLimitExceeded)
    await keyResult(h, other.id)
  })

  it('rejects a duplicate key result id', async () => {
    let n = 0
    const h = await boot({ ids: () => (n++ === 0 ? 'o' : 'dup') })
    const o = await objective(h)
    await keyResult(h, o.id)
    await expect(keyResult(h, o.id)).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('changing a key result', () => {
  it('lets an agent not change what a human set, but allow its title', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id, { weight: 2 })
    await expect(h.objectives.updateKeyResult(k.id, { target: { kind: 'number', start: 0, goal: 1 } }, alice))
      .rejects.toBeInstanceOf(ObjectivesAuthorityDenied)
    await expect(h.objectives.updateKeyResult(k.id, { weight: 9 }, alice)).rejects.toBeInstanceOf(ObjectivesAuthorityDenied)
    await expect(h.objectives.updateKeyResult(k.id, { binding: aggregate() }, alice)).rejects.toBeInstanceOf(ObjectivesAuthorityDenied)
    await expect(h.objectives.removeKeyResult(k.id, alice)).rejects.toBeInstanceOf(ObjectivesAuthorityDenied)
    expect(h.objectives.keyResult(k.id)).toMatchObject({ weight: 2, target: { goal: 100 } })
    const renamed = await h.objectives.updateKeyResult(k.id, { title: 'Renamed' }, alice)
    expect(renamed).toMatchObject({ title: 'Renamed', setBy: ada })
  })

  it('lets an agent change what an agent set, and a human take it over', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id, {}, alice)
    expect(await h.objectives.updateKeyResult(k.id, { weight: 3 }, alice)).toMatchObject({ weight: 3, setBy: alice })
    expect(await h.objectives.updateKeyResult(k.id, { weight: 4 }, ada)).toMatchObject({ weight: 4, setBy: ada })
    await expect(h.objectives.updateKeyResult(k.id, { weight: 5 }, alice)).rejects.toBeInstanceOf(ObjectivesAuthorityDenied)
  })

  it('changes the target values but never the target kind', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id, { current: 50 })
    const widened = await h.objectives.updateKeyResult(k.id, { target: { kind: 'number', start: 0, goal: 200 } }, ada)
    expect(widened).toMatchObject({ progress: 0.25 })
    await expect(h.objectives.updateKeyResult(k.id, { target: { kind: 'boolean' } }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.updateKeyResult(k.id, { target: { kind: 'number', start: Number.NaN, goal: 1 } }, ada))
      .rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.updateKeyResult(k.id, { weight: 0 }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.updateKeyResult(k.id, { title: '' }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.updateKeyResult(KeyResultId('x'), {}, ada)).rejects.toBeInstanceOf(KeyResultNotFound)
  })

  it('resets the state when the binding changes and keeps it when the binding is the same', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id, { binding: aggregate() })
    expect(await h.objectives.updateKeyResult(k.id, { binding: aggregate() }, ada)).toMatchObject({ state: 'no-data' })
    const manual = await h.objectives.updateKeyResult(k.id, { binding: { kind: 'manual' } }, ada)
    expect(manual).toMatchObject({ state: 'ok', binding: { kind: 'manual' } })
    expect(await h.objectives.updateKeyResult(k.id, { binding: { kind: 'manual' } }, ada)).toMatchObject({ state: 'ok' })
    await expect(h.objectives.updateKeyResult(k.id, { binding: { kind: 'task-rate', scope: { kind: 'p', id: '1' } } }, ada))
      .rejects.toBeInstanceOf(ObjectivesInvalid)
  })
})

describe('recording values', () => {
  it('records a manual value with history and ignores an equal value', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id)
    await h.clock.advance(10)
    const next = await h.objectives.recordValue(k.id, 25, alice)
    expect(next).toMatchObject({ current: 25, progress: 0.25 })
    expect(next.history).toEqual([{ at: h.clock.now().getTime(), value: 25, state: 'ok', by: alice }])
    expect((await h.objectives.recordValue(k.id, 25, ada)).history).toHaveLength(1)
  })

  it('keeps only the configured number of history points', async () => {
    const h = await boot({ config: { maxHistory: 3 } })
    const o = await objective(h)
    const k = await keyResult(h, o.id)
    for (let value = 1; value <= 5; value++) await h.objectives.recordValue(k.id, value, ada)
    expect(h.objectives.keyResult(k.id)?.history.map(p => p.value)).toEqual([3, 4, 5])
  })

  it('rejects a value for a bound key result, a bad boolean, a non-finite value, and a missing key result', async () => {
    const h = await boot()
    const o = await objective(h)
    const bound = await keyResult(h, o.id, { binding: aggregate() })
    await expect(h.objectives.recordValue(bound.id, 1, ada)).rejects.toBeInstanceOf(KeyResultBound)
    await expect(h.objectives.recordValue(bound.id, 1, alice)).rejects.toBeInstanceOf(KeyResultBound)
    const flag = await keyResult(h, o.id, { target: { kind: 'boolean' } })
    await expect(h.objectives.recordValue(flag.id, 2, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    expect(await h.objectives.recordValue(flag.id, 1, ada)).toMatchObject({ progress: 1 })
    const plain = await keyResult(h, o.id)
    await expect(h.objectives.recordValue(plain.id, Number.NaN, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.recordValue(plain.id, Number.POSITIVE_INFINITY, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.recordValue(KeyResultId('x'), 1, ada)).rejects.toBeInstanceOf(KeyResultNotFound)
  })

  it('applies concurrent updates in order without losing history', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id)
    await Promise.all(Array.from({ length: 20 }, (_, i) => h.objectives.recordValue(k.id, i + 1, i % 2 === 0 ? ada : alice)))
    const stored = h.objectives.keyResult(k.id)
    expect(stored?.current).toBe(20)
    expect(stored?.history.map(p => p.value)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })
})

describe('removing key results', () => {
  it('removes by a human or by an agent for its own, and rejects a missing one', async () => {
    const h = await boot()
    const o = await objective(h)
    const own = await keyResult(h, o.id, {}, alice)
    const humans = await keyResult(h, o.id)
    await h.objectives.removeKeyResult(own.id, alice)
    await h.objectives.removeKeyResult(humans.id, ada)
    expect(h.objectives.keyResults(o.id)).toEqual([])
    await expect(h.objectives.removeKeyResult(humans.id, ada)).rejects.toBeInstanceOf(KeyResultNotFound)
  })
})

describe('reordering key results', () => {
  it('moves a key result one place and keeps legacy rows after the positioned ones', async () => {
    const h = await boot()
    const o = await objective(h)
    const first = await keyResult(h, o.id, { title: 'first' })
    const second = await keyResult(h, o.id, { title: 'second' })
    const third = await keyResult(h, o.id, { title: 'third' })
    const titles = () => h.objectives.keyResults(o.id).map(row => row.title)
    expect(titles()).toEqual(['first', 'second', 'third'])
    expect((await h.objectives.moveKeyResult(third.id, 'up')).map(row => row.title)).toEqual(['first', 'third', 'second'])
    expect(titles()).toEqual(['first', 'third', 'second'])
    expect(h.objectives.tree()[0]?.keyResults.map(row => row.title)).toEqual(['first', 'third', 'second'])
    await h.objectives.moveKeyResult(first.id, 'down')
    expect(titles()).toEqual(['third', 'first', 'second'])
    expect((await h.objectives.moveKeyResult(third.id, 'up')).map(row => row.title)).toEqual(['third', 'first', 'second'])
    expect((await h.objectives.moveKeyResult(second.id, 'down')).map(row => row.title)).toEqual(['third', 'first', 'second'])
    expect(h.objectives.keyResult(second.id)?.updatedAt).toBe(second.updatedAt)
    expect(h.objectives.keyResult(second.id)?.lastChange).toEqual(second.lastChange)
    const fourth = await keyResult(h, o.id, { title: 'fourth' })
    expect(titles()).toEqual(['third', 'first', 'second', 'fourth'])
    await h.objectives.moveKeyResult(fourth.id, 'up')
    expect(titles()).toEqual(['third', 'first', 'fourth', 'second'])
  })

  it('refuses an unknown key result and a caller the objective does not admit', async () => {
    const h = await boot()
    const o = await objective(h)
    const result = await keyResult(h, o.id)
    await expect(h.objectives.moveKeyResult(KeyResultId('missing'), 'up')).rejects.toBeInstanceOf(KeyResultNotFound)
    await expect(h.objectives.moveKeyResult(result.id, 'up', () => { throw new Error('Permission changed') })).rejects.toThrow('Permission changed')
  })
})
