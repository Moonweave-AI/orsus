import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BindingInvalidReading, BindingResolveFailed, BindingSourceId, KeyResultId, KeyResultNotFound, ObjectivesClosed, ObjectivesInvalid,
  ObjectivesNoResolver,
  type BindingReading, type KeyResultBinding, type ObjectiveBindingResolver, type ResolvableBinding,
} from '../src/index.ts'
import { ada, alice, boot, contexts, keyResult, MINUTE, objective, rawEngine, type Harness } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const deals = BindingSourceId('deals')
const sumAmount: KeyResultBinding = { kind: 'record-aggregate', source: deals, op: 'sum', property: 'amount' }
const unit = { kind: 'number', start: 0, goal: 1 } as const
const projectRate: KeyResultBinding = { kind: 'task-rate', scope: { kind: 'project', id: 'p1' } }

type Scripted = ObjectiveBindingResolver & { calls: ResolvableBinding[]; signals: AbortSignal[] }

function scripted(reading: () => BindingReading | Promise<BindingReading>): Scripted {
  const calls: ResolvableBinding[] = []
  const signals: AbortSignal[] = []
  return {
    calls,
    signals,
    resolve: (binding, ctx) => {
      calls.push(binding)
      signals.push(ctx.signal)
      return Promise.resolve(reading())
    },
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

async function bound(h: Harness, binding: KeyResultBinding = sumAmount, target: Parameters<typeof keyResult>[2] = {}) {
  const o = await objective(h)
  return keyResult(h, o.id, { binding, ...target })
}

describe('refreshing a bound key result', () => {
  it('writes the reading, appends history once per change, and recomputes progress', async () => {
    const h = await boot()
    const k = await bound(h)
    let value = 40
    h.objectives.registerResolver('record-aggregate', scripted(() => ({ value, sampledAt: h.clock.now().getTime() })))
    expect(await h.objectives.refresh(k.id)).toEqual({ id: k.id, status: 'changed' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ current: 40, state: 'ok', progress: 0.4 })
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'unchanged' })
    value = 80
    await h.clock.advance(1)
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'changed' })
    const stored = h.objectives.keyResult(k.id)
    expect(stored?.history.map(p => [p.value, p.by])).toEqual([[40, 'binding'], [80, 'binding']])
    expect(stored?.progress).toBe(0.8)
    expect(h.objectives.progress(stored!.objectiveId)).toBe(0.8)
  })

  it('passes the stored binding to the resolver', async () => {
    const h = await boot()
    const filtered: KeyResultBinding = { kind: 'record-aggregate', source: deals, op: 'count', filter: { stage: 'won' } }
    const k = await bound(h, filtered)
    const resolver = scripted(() => ({ value: 3, sampledAt: 1 }))
    h.objectives.registerResolver('record-aggregate', resolver)
    await h.objectives.refresh(k.id)
    expect(resolver.calls).toEqual([filtered])
  })

  it('leaves a manual key result alone and rejects an unknown id', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id)
    expect(await h.objectives.refresh(k.id)).toEqual({ id: k.id, status: 'unchanged' })
    await expect(h.objectives.refresh(KeyResultId('x'))).rejects.toBeInstanceOf(KeyResultNotFound)
  })

  it('reports a missing resolver in the outcome and keeps the value', async () => {
    const h = await boot()
    const k = await bound(h)
    const outcome = await h.objectives.refresh(k.id)
    expect(outcome.status).toBe('failed')
    expect(outcome.error).toBeInstanceOf(ObjectivesNoResolver)
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'no-data', current: 0 })
  })

  it('keeps the last value and marks the source missing, then recovers', async () => {
    const h = await boot()
    const k = await bound(h)
    let reading: BindingReading = { value: 60, sampledAt: 1 }
    h.objectives.registerResolver('record-aggregate', scripted(() => reading))
    await h.objectives.refresh(k.id)
    reading = { missing: true }
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'changed' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'source-missing', current: 60, progress: 0.6 })
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'unchanged' })
    expect(h.objectives.keyResult(k.id)?.history).toHaveLength(1)
    reading = { value: 70, sampledAt: 2 }
    await h.objectives.refresh(k.id)
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'ok', current: 70 })
  })

  it('reports no data for a zero denominator with progress 0 and no NaN', async () => {
    const h = await boot()
    const k = await bound(h, projectRate, { target: { kind: 'task-rate' } })
    let reading: BindingReading = { value: 0.5, sampledAt: 1 }
    h.objectives.registerResolver('task-rate', scripted(() => reading))
    await h.objectives.refresh(k.id)
    expect(h.objectives.keyResult(k.id)?.progress).toBe(0.5)
    reading = { denominator: 0 }
    await h.objectives.refresh(k.id)
    const stored = h.objectives.keyResult(k.id)
    expect(stored).toMatchObject({ state: 'no-data', progress: 0 })
    expect(Number.isFinite(stored?.progress)).toBe(true)
    expect(Number.isFinite(h.objectives.progress(stored!.objectiveId))).toBe(true)
  })

  it('rejects non-finite values and bad sample times without touching the key result', async () => {
    const h = await boot()
    const k = await bound(h)
    let reading: BindingReading = { value: 10, sampledAt: 1 }
    h.objectives.registerResolver('record-aggregate', scripted(() => reading))
    await h.objectives.refresh(k.id)
    for (const bad of [
      { value: Number.NaN, sampledAt: 2 }, { value: Number.POSITIVE_INFINITY, sampledAt: 2 }, { value: 5, sampledAt: -1 },
    ]) {
      reading = bad
      const outcome = await h.objectives.refresh(k.id)
      expect(outcome.status).toBe('failed')
      expect(outcome.error).toBeInstanceOf(BindingInvalidReading)
      expect(outcome.error?.code).toBe('binding-invalid-reading')
    }
    expect(h.objectives.keyResult(k.id)).toMatchObject({ current: 10, state: 'ok' })
    expect(h.objectives.keyResult(k.id)?.history).toHaveLength(1)
  })

  it('ignores a reading older than the newest applied one', async () => {
    const h = await boot()
    const k = await bound(h)
    let reading: BindingReading = { value: 10, sampledAt: 100 }
    h.objectives.registerResolver('record-aggregate', scripted(() => reading))
    await h.objectives.refresh(k.id)
    reading = { value: 99, sampledAt: 50 }
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'superseded' })
    expect(h.objectives.keyResult(k.id)?.current).toBe(10)
  })

  it('reports a resolver failure with its cause', async () => {
    const h = await boot()
    const k = await bound(h)
    const boom = new Error('boom')
    h.objectives.registerResolver('record-aggregate', { resolve: () => Promise.reject(boom) })
    const outcome = await h.objectives.refresh(k.id)
    expect(outcome.error).toBeInstanceOf(BindingResolveFailed)
    expect(outcome.error?.cause).toBe(boom)
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'no-data' })
  })

  it('aborts and reports a resolver that runs past the time limit', async () => {
    const h = await boot({ config: { resolveTimeoutSeconds: 5 } })
    const k = await bound(h)
    const resolver: ObjectiveBindingResolver & { signal?: AbortSignal } = {
      resolve: (_binding, ctx) => { resolver.signal = ctx.signal; return new Promise<BindingReading>(() => undefined) },
    }
    h.objectives.registerResolver('record-aggregate', resolver)
    const pending = h.objectives.refresh(k.id)
    await h.clock.advance(5000)
    const outcome = await pending
    expect(outcome.error).toBeInstanceOf(BindingResolveFailed)
    expect(resolver.signal?.aborted).toBe(true)
    expect(h.clock.pendingTimers).toBe(1)
  })

  it('does not apply a reading after the key result was rebound or removed during the read', async () => {
    const h = await boot()
    const k = await bound(h)
    const gate = deferred<BindingReading>()
    h.objectives.registerResolver('record-aggregate', { resolve: () => gate.promise })
    const first = h.objectives.refresh(k.id)
    await h.objectives.updateKeyResult(k.id, { binding: { ...sumAmount, op: 'max' } }, ada)
    gate.resolve({ value: 50, sampledAt: 1 })
    expect(await first).toMatchObject({ status: 'superseded' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'no-data', current: 0 })

    const second = h.objectives.refresh(k.id)
    await h.objectives.removeKeyResult(k.id, ada)
    expect(await second).toMatchObject({ status: 'superseded' })
    expect(h.objectives.keyResult(k.id)).toBeUndefined()
  })

  it('keeps a manual write out of a bound key result while refreshes race', async () => {
    const h = await boot()
    const k = await bound(h)
    h.objectives.registerResolver('record-aggregate', scripted(() => ({ value: 7, sampledAt: 1 })))
    const results = await Promise.allSettled([
      h.objectives.refresh(k.id), h.objectives.recordValue(k.id, 99, alice), h.objectives.refresh(k.id),
    ])
    expect(results[1]).toMatchObject({ status: 'rejected' })
    expect(h.objectives.keyResult(k.id)?.current).toBe(7)
    expect(h.objectives.keyResult(k.id)?.history).toHaveLength(1)
  })

  it('rethrows a storage failure instead of reporting it as a refresh outcome', async () => {
    const { engine, domain } = await rawEngine()
    const o = await engine.createObjective({ title: 'o', owner: ada, period: { startsAt: 1, endsAt: 2 } })
    const k = await engine.createKeyResult({ objectiveId: o.id, title: 'k', target: unit, binding: sumAmount }, ada)
    engine.registerResolver('record-aggregate', scripted(() => ({ value: 1, sampledAt: 1 })))
    vi.spyOn(domain, 'transaction').mockRejectedValueOnce(new Error('disk'))
    await expect(engine.refresh(k.id)).rejects.toThrow('disk')
  })
})

describe('ordering of readings', () => {
  it('accepts an earlier sample from a new binding and drops the old sample time', async () => {
    const h = await boot()
    const k = await bound(h)
    let reading: BindingReading = { value: 10, sampledAt: 5000 }
    h.objectives.registerResolver('record-aggregate', scripted(() => reading))
    await h.objectives.refresh(k.id)
    await h.objectives.updateKeyResult(k.id, { binding: { ...sumAmount, op: 'max' } }, ada)
    expect(h.objectives.keyResult(k.id)).toMatchObject({ lastSampledAt: undefined, lastRefreshStartedAt: undefined })
    reading = { value: 3, sampledAt: 100 }
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'changed' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ current: 3, state: 'ok' })
  })

  it('does not let a slower, older refresh turn a newer value into no-data', async () => {
    const h = await boot()
    const k = await bound(h)
    const slow = deferred<BindingReading>()
    let calls = 0
    const fast: BindingReading = { value: 40, sampledAt: 50 }
    h.objectives.registerResolver('record-aggregate', { resolve: () => (calls++ === 0 ? slow.promise : Promise.resolve(fast)) })
    const first = h.objectives.refresh(k.id)
    await h.clock.advance(5)
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'changed' })
    slow.resolve({ denominator: 0 })
    expect(await first).toMatchObject({ status: 'superseded' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'ok', current: 40, progress: 0.4 })
  })
})

describe('ordering of overlapping refreshes', () => {
  it('orders two refreshes that start at the same clock instant by start order', async () => {
    const h = await boot()
    const k = await bound(h)
    const gates = [deferred<BindingReading>(), deferred<BindingReading>()]
    let calls = 0
    h.objectives.registerResolver('record-aggregate', { resolve: () => gates[calls++]!.promise })
    const first = h.objectives.refresh(k.id)
    const second = h.objectives.refresh(k.id)
    gates[1]!.resolve({ value: 40, sampledAt: 10 })
    expect(await second).toMatchObject({ status: 'changed' })
    gates[0]!.resolve({ denominator: 0 })
    expect(await first).toMatchObject({ status: 'superseded' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'ok', current: 40 })
  })

  it('keeps the watermark moving when a later refresh confirms the stored state', async () => {
    const h = await boot()
    const k = await bound(h)
    const slow = deferred<BindingReading>()
    let calls = 0
    const readings: BindingReading[] = [{ missing: true }, { missing: true }]
    const next = (): Promise<BindingReading> => Promise.resolve(readings.shift()!)
    h.objectives.registerResolver('record-aggregate', { resolve: () => (calls++ === 0 ? slow.promise : next()) })
    const old = h.objectives.refresh(k.id)
    await h.clock.advance(5)
    expect(await h.objectives.refresh(k.id)).toMatchObject({ status: 'changed' })
    await h.clock.advance(5)
    slow.resolve({ value: 1, sampledAt: 1 })
    expect(await old).toMatchObject({ status: 'superseded' })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ state: 'source-missing' })
  })
})

describe('resolver registry', () => {
  it('allows one resolver per kind and releases it on dispose', async () => {
    const h = await boot()
    const first = scripted(() => ({ missing: true }))
    const dispose = h.objectives.registerResolver('record-aggregate', first)
    expect(() => h.objectives.registerResolver('record-aggregate', scripted(() => ({ missing: true })))).toThrow(ObjectivesInvalid)
    h.objectives.registerResolver('task-rate', scripted(() => ({ missing: true })))
    dispose()
    const second = scripted(() => ({ missing: true }))
    const disposeSecond = h.objectives.registerResolver('record-aggregate', second)
    dispose()
    expect(() => h.objectives.registerResolver('record-aggregate', first)).toThrow(ObjectivesInvalid)
    disposeSecond()
    h.objectives.registerResolver('record-aggregate', first)
  })
})

describe('refreshing many', () => {
  it('refreshes every bound key result in order, at most the configured number at once', async () => {
    const h = await boot({ config: { refreshConcurrency: 2 } })
    const o = await objective(h)
    const ids: KeyResultId[] = []
    for (let i = 0; i < 6; i++) ids.push((await keyResult(h, o.id, { binding: { ...sumAmount, property: `p${i}` } })).id)
    await keyResult(h, o.id)
    let active = 0
    let peak = 0
    h.objectives.registerResolver('record-aggregate', {
      resolve: async (binding) => {
        active++
        peak = Math.max(peak, active)
        await Promise.resolve()
        await Promise.resolve()
        active--
        return { value: Number((binding as { property: string }).property.slice(1)), sampledAt: 1 }
      },
    })
    const outcomes = await h.objectives.refreshAll()
    expect(outcomes.map(o2 => o2.id)).toEqual(ids)
    expect(outcomes.every(o2 => o2.status === 'changed')).toBe(true)
    expect(peak).toBe(2)
    expect(ids.map(id => h.objectives.keyResult(id)?.current)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('returns no outcomes when nothing is bound', async () => {
    const h = await boot()
    expect(await h.objectives.refreshAll()).toEqual([])
  })

  it('refreshes only the key results a source or scope change affects', async () => {
    const h = await boot()
    const o = await objective(h)
    const byDeals = await keyResult(h, o.id, { binding: sumAmount })
    const byOther = await keyResult(h, o.id, { binding: { ...sumAmount, source: BindingSourceId('other') } })
    const byProject = await keyResult(h, o.id, { target: { kind: 'task-rate' }, binding: projectRate })
    const rate = { kind: 'task-rate' } as const
    const byKind = await keyResult(h, o.id, { target: rate, binding: { kind: 'task-rate', scope: { kind: 'circle', id: 'p1' } } })
    const byId = await keyResult(h, o.id, { target: rate, binding: { kind: 'task-rate', scope: { kind: 'project', id: 'p2' } } })
    const aggregateResolver = scripted(() => ({ value: 5, sampledAt: 1 }))
    const rateResolver = scripted(() => ({ value: 0.5, sampledAt: 1 }))
    h.objectives.registerResolver('record-aggregate', aggregateResolver)
    h.objectives.registerResolver('task-rate', rateResolver)
    expect((await h.objectives.notifyChanged({ kind: 'source', source: deals })).map(x => x.id)).toEqual([byDeals.id])
    const scoped = await h.objectives.notifyChanged({ kind: 'scope', scope: { kind: 'project', id: 'p1' } })
    expect(scoped.map(x => x.id)).toEqual([byProject.id])
    expect(await h.objectives.notifyChanged({ kind: 'source', source: BindingSourceId('nothing') })).toEqual([])
    expect(aggregateResolver.calls).toHaveLength(1)
    expect(rateResolver.calls).toHaveLength(1)
    expect(h.objectives.keyResult(byOther.id)?.state).toBe('no-data')
    expect(h.objectives.keyResult(byKind.id)?.state).toBe('no-data')
    expect(h.objectives.keyResult(byId.id)?.state).toBe('no-data')
  })
})

describe('automatic updates', () => {
  it('follows matching records: a key result updates when records change and the adapter notifies', async () => {
    const h = await boot()
    const records: { stage: string; amount: number }[] = []
    h.objectives.registerResolver('record-aggregate', {
      resolve: (binding) => {
        const spec = binding as Extract<ResolvableBinding, { kind: 'record-aggregate' }>
        const entries = Object.entries(spec.filter ?? {})
        const matches = (row: Record<string, unknown>): boolean => entries.every(([key, expected]) => row[key] === expected)
        const rows = records.filter(matches)
        return Promise.resolve({ value: rows.reduce((sum, row) => sum + row.amount, 0), sampledAt: h.clock.now().getTime() })
      },
    })
    const o = await objective(h)
    const k = await keyResult(h, o.id, {
      binding: { ...sumAmount, filter: { stage: 'won' } }, target: { kind: 'currency', start: 0, goal: 1000, currency: 'USD' },
    })
    records.push({ stage: 'won', amount: 250 }, { stage: 'open', amount: 900 })
    await h.objectives.notifyChanged({ kind: 'source', source: deals })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ current: 250, progress: 0.25 })
    records.push({ stage: 'won', amount: 250 })
    await h.clock.advance(MINUTE)
    await h.objectives.notifyChanged({ kind: 'source', source: deals })
    expect(h.objectives.keyResult(k.id)).toMatchObject({ current: 500, progress: 0.5 })
    expect(h.objectives.progress(o.id)).toBe(0.5)
    records.length = 0
    await h.clock.advance(15 * MINUTE)
    expect(h.objectives.keyResult(k.id)).toMatchObject({ current: 0, progress: 0 })
  })

  it('refreshes every bound key result on the interval and skips a tick while one is running', async () => {
    const h = await boot({ config: { refreshMinutes: 10, resolveTimeoutSeconds: 3600 } })
    const k = await bound(h)
    const gate = deferred<BindingReading>()
    let calls = 0
    h.objectives.registerResolver('record-aggregate', { resolve: () => { calls++; return gate.promise } })
    await h.clock.advance(10 * MINUTE)
    await h.clock.advance(10 * MINUTE)
    expect(calls).toBe(1)
    gate.resolve({ value: 30, sampledAt: 1 })
    await vi.waitFor(() => { expect(h.objectives.keyResult(k.id)?.current).toBe(30) })
    await h.clock.advance(10 * MINUTE)
    expect(calls).toBe(2)
  })

  it('reports refresh failures from the timer', async () => {
    const h = await boot({ config: { refreshMinutes: 1 } })
    await bound(h)
    h.objectives.registerResolver('record-aggregate', { resolve: () => Promise.reject(new Error('down')) })
    await h.clock.advance(MINUTE)
    await vi.waitFor(() => { expect(h.reported).toHaveLength(1) })
    expect(h.reported[0]).toBeInstanceOf(BindingResolveFailed)
  })

  it('reports an unexpected failure from the timer', async () => {
    const { engine, clock, reported } = await rawEngine({ refreshMinutes: 1 })
    vi.spyOn(engine, 'refreshAll').mockRejectedValueOnce(new Error('unexpected'))
    engine.arm()
    await clock.advance(MINUTE)
    await vi.waitFor(() => { expect(reported).toEqual([new Error('unexpected')]) })
    await engine.close()
  })
})

async function boundRaw(options: Parameters<typeof rawEngine>[0] = {}) {
  const raw = await rawEngine(options)
  const o = await raw.engine.createObjective({ title: 'o', owner: ada, period: { startsAt: 1, endsAt: 2 } })
  const k = await raw.engine.createKeyResult({ objectiveId: o.id, title: 'k', target: unit, binding: sumAmount }, ada)
  return { ...raw, k }
}

describe('closing during a refresh', () => {
  it('aborts the read, waits for it, and rejects the late refresh as closed', async () => {
    const { engine, k } = await boundRaw()
    const gate = deferred<BindingReading>()
    const resolver = { resolve: vi.fn((_binding: ResolvableBinding, _ctx: { signal: AbortSignal }) => gate.promise) }
    engine.registerResolver('record-aggregate', resolver)
    const settled = engine.refresh(k.id).then(() => 'resolved', (error: unknown) => error)
    const closing = engine.close()
    gate.resolve({ value: 1, sampledAt: 1 })
    await closing
    expect(await settled).toBeInstanceOf(ObjectivesClosed)
    expect(resolver.resolve.mock.calls[0]?.[1].signal.aborted).toBe(true)
  })

  it('does not report the closed error of a timer refresh that was running at shutdown', async () => {
    const { engine, clock, reported } = await boundRaw({ refreshMinutes: 1 })
    const gate = deferred<BindingReading>()
    const started = deferred<null>()
    engine.registerResolver('record-aggregate', { resolve: () => { started.resolve(null); return gate.promise } })
    engine.arm()
    await clock.advance(MINUTE)
    await started.promise
    const closing = engine.close()
    gate.resolve({ value: 1, sampledAt: 1 })
    await closing
    await Promise.resolve()
    expect(reported).toEqual([])
    expect(clock.pendingTimers).toBe(0)
  })

  it('does not start a tick after close', async () => {
    const { engine, reported } = await boundRaw({ refreshMinutes: 1 })
    engine.arm()
    await engine.close()
    await engine.tick()
    expect(reported).toEqual([])
  })

  it('refuses to start more work in a refresh batch after close', async () => {
    const { engine, k } = await boundRaw({ refreshConcurrency: 1 })
    await engine.createKeyResult({ objectiveId: k.objectiveId, title: 'b', target: unit, binding: { ...sumAmount, property: 'b' } }, ada)
    const gate = deferred<BindingReading>()
    engine.registerResolver('record-aggregate', { resolve: () => gate.promise })
    const settled = engine.refreshAll().then(() => 'resolved', (error: unknown) => error)
    const closing = engine.close()
    gate.resolve({ value: 1, sampledAt: 1 })
    await closing
    expect(await settled).toBeInstanceOf(ObjectivesClosed)
  })
})
