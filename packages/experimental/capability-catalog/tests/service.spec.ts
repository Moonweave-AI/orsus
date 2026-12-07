import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { describe, expect, it, vi } from 'vitest'
import { CapabilityCatalog, CapabilityEntryId, CapabilityError, type CapabilitySource, type SourceReading } from '../src/index.ts'
import { entry, RANKING, scripted } from './support.ts'

function setup() {
  const clock = createFakeClock(new Date('2026-12-04T10:00:00.000Z'))
  const catalog = new CapabilityCatalog(clock, { ranking: RANKING, refreshIntervalMs: 60_000, sourceTimeoutMs: 5_000 })
  return { clock, catalog }
}

const reading = (...names: string[]): SourceReading => ({ entries: names.map(name => entry(name)), rejected: [] })

/** A source whose read stays open until the test resolves it. */
function gated(name: string): CapabilitySource & { release(value: SourceReading): void; reads: number } {
  let release: (value: SourceReading) => void = () => undefined
  const source = {
    name,
    reads: 0,
    release: (value: SourceReading) => { release(value) },
    read: (): Promise<SourceReading> => {
      source.reads += 1
      return new Promise((resolve) => { release = resolve })
    },
  }
  return source
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}

describe('registration and refresh', () => {
  it('reads a registered source in the background and builds an id-ordered snapshot with one report per source', async () => {
    const { catalog } = setup()
    const first = scripted('alpha', [{ entries: [entry('zeta'), entry('beta')], rejected: [{ item: 'x', reason: 'bad' }] }])
    const second = scripted('omega', [reading('gamma')])
    catalog.registerSource(first)
    catalog.registerSource(second)
    expect(catalog.snapshot().reports.map(report => [report.source, report.status])).toEqual([['alpha', 'pending'], ['omega', 'pending']])
    const snapshot = await catalog.refresh()
    expect(snapshot.entries.map(item => item.name)).toEqual(['beta', 'gamma', 'zeta'])
    expect(snapshot.reports).toEqual([
      { source: 'alpha', status: 'ok', entries: 2, rejected: [{ item: 'x', reason: 'bad' }], stale: false, readAt: snapshot.builtAt },
      { source: 'omega', status: 'ok', entries: 1, rejected: [], stale: false, readAt: snapshot.builtAt },
    ])
    expect(first.reads + second.reads).toBeGreaterThanOrEqual(2)
    await catalog.dispose()
  })

  it('starts one background refresh for a burst of registrations without any refresh call', async () => {
    const { catalog } = setup()
    const first = scripted('one', [reading('a')])
    const second = scripted('two', [reading('b')])
    catalog.registerSource(first)
    catalog.registerSource(second)
    await settle()
    expect(catalog.snapshot().entries.map(item => item.name)).toEqual(['a', 'b'])
    expect([first.reads, second.reads]).toEqual([1, 1])
    await catalog.dispose()
  })

  it('answers get, require, and find from the snapshot', async () => {
    const { catalog } = setup()
    catalog.registerSource(scripted('s', [reading('alpha-tool')]))
    await catalog.refresh()
    const id = CapabilityEntryId('plugin:alpha-tool@1.0.0')
    expect(catalog.get(id)?.name).toBe('alpha-tool')
    expect(catalog.require(id).name).toBe('alpha-tool')
    expect(catalog.find({ text: 'alpha' }).map(result => result.entry.id)).toEqual([id])
    const missing = CapabilityEntryId('plugin:none@1.0.0')
    expect(catalog.get(missing)).toBeUndefined()
    expect(() => catalog.require(missing)).toThrow(expect.objectContaining({ code: 'CAPABILITY_NOT_FOUND' }))
    await catalog.dispose()
  })

  it('keeps the earlier entry when two sources claim one id and reports the duplicate on the later source', async () => {
    const { catalog } = setup()
    catalog.registerSource(scripted('first', [reading('same')]))
    catalog.registerSource(scripted('second', [reading('same', 'other')]))
    const snapshot = await catalog.refresh()
    expect(snapshot.entries.map(item => item.name)).toEqual(['other', 'same'])
    expect(snapshot.reports.map(report => [report.source, report.entries, report.rejected])).toEqual([
      ['first', 1, []],
      ['second', 1, [{ item: 'plugin:same@1.0.0', reason: 'duplicate id; the entry of source "first" is kept' }]],
    ])
    await catalog.dispose()
  })

  it('refuses a second source of one name and any registration after disposal', async () => {
    const { catalog } = setup()
    catalog.registerSource(scripted('dup', [reading('a')]))
    expect(() => catalog.registerSource(scripted('dup', []))).toThrow(expect.objectContaining({ code: 'CAPABILITY_SOURCE_DUPLICATE' }))
    await catalog.dispose()
    expect(() => catalog.registerSource(scripted('late', []))).toThrow(expect.objectContaining({ code: 'CAPABILITY_CLOSED' }))
  })

  it('removes a source and its entries when its disposer runs, once', async () => {
    const { catalog } = setup()
    const dispose = catalog.registerSource(scripted('gone', [reading('x')]))
    catalog.registerSource(scripted('stays', [reading('y')]))
    await catalog.refresh()
    const before = catalog.snapshot().generation
    dispose()
    expect(catalog.snapshot().entries.map(item => item.name)).toEqual(['y'])
    expect(catalog.snapshot().reports.map(report => report.source)).toEqual(['stays'])
    dispose()
    expect(catalog.snapshot().generation).toBe(before + 1)
    await catalog.dispose()
  })
})

describe('failing sources', () => {
  it('reports a failing source with a localized message and leaves the other sources intact', async () => {
    const { catalog } = setup()
    catalog.registerSource(scripted('good', [reading('kept')]))
    catalog.registerSource(scripted('bad', [new CapabilityError('Registry offline at 10.0.0.1', 'CAPABILITY_SOURCE_UNREACHABLE')]))
    catalog.registerSource(scripted('weird', [new Error('secret token abc and /Users/me/file')]))
    const snapshot = await catalog.refresh()
    expect(snapshot.entries.map(item => item.name)).toEqual(['kept'])
    const [good, bad, weird] = snapshot.reports
    expect(good).toMatchObject({ status: 'ok', entries: 1 })
    expect(bad).toMatchObject({ status: 'failed', entries: 0, stale: false, failure: { code: 'CAPABILITY_SOURCE_UNREACHABLE' } })
    expect(bad?.failure?.message.en).toContain('"bad"')
    expect(bad?.failure?.message.zh).toContain('“bad”')
    expect(JSON.stringify(bad)).not.toContain('10.0.0.1')
    expect(weird?.failure?.code).toBe('CAPABILITY_SOURCE_FAILED')
    expect(JSON.stringify(weird)).not.toMatch(/secret|\/Users/u)
    await catalog.dispose()
  })

  it('serves the last good entries of a source whose later read fails and recovers on the next success', async () => {
    const { catalog } = setup()
    const flaky = scripted('flaky', [reading('first'), new CapabilityError('down', 'CAPABILITY_SOURCE_INCOMPLETE'), reading('first', 'second')])
    catalog.registerSource(flaky)
    await catalog.refresh()
    const stale = await catalog.refresh()
    expect(stale.entries.map(item => item.name)).toEqual(['first'])
    expect(stale.reports[0]).toMatchObject({ status: 'failed', stale: true, entries: 1, failure: { code: 'CAPABILITY_SOURCE_INCOMPLETE' } })
    const recovered = await catalog.refresh()
    expect(recovered.entries.map(item => item.name)).toEqual(['first', 'second'])
    expect(recovered.reports[0]).toMatchObject({ status: 'ok', stale: false })
    expect(recovered.reports[0]?.failure).toBeUndefined()
    await catalog.dispose()
  })

  it('aborts a source that outlasts the source timeout and reports it as timed out', async () => {
    const { catalog, clock } = setup()
    let aborted: unknown
    const slow = scripted('slow', [signal => new Promise(() => { signal.addEventListener('abort', () => { aborted = signal.reason }) })])
    catalog.registerSource(slow)
    catalog.registerSource(scripted('quick', [reading('fast')]))
    const run = catalog.refresh()
    await clock.advance(5_000)
    const snapshot = await run
    expect(snapshot.reports[0]).toMatchObject({ source: 'slow', status: 'failed', failure: { code: 'CAPABILITY_SOURCE_TIMEOUT' } })
    expect(snapshot.reports[1]).toMatchObject({ source: 'quick', status: 'ok' })
    expect(aborted).toMatchObject({ code: 'CAPABILITY_SOURCE_TIMEOUT' })
    expect(clock.pendingTimers).toBe(0)
    await catalog.dispose()
  })
})

describe('shared and scheduled refresh', () => {
  it('shares one run between concurrent refresh calls and serves the last good snapshot while it runs', async () => {
    const { catalog } = setup()
    const source = gated('g')
    catalog.registerSource(source)
    const first = catalog.refresh()
    const second = catalog.refresh()
    expect(second).toBe(first)
    expect(catalog.snapshot().entries).toEqual([])
    source.release(reading('one'))
    await first
    expect(source.reads).toBe(1)
    const previous = catalog.snapshot()
    const third = catalog.refresh()
    await settle()
    expect(catalog.snapshot()).toBe(previous)
    source.release(reading('one', 'two'))
    expect((await third).entries.map(item => item.name)).toEqual(['one', 'two'])
    expect(source.reads).toBe(2)
    await catalog.dispose()
  })

  it('reads a source registered during a run in a follow-up run that the same refresh promise covers', async () => {
    const { catalog } = setup()
    const slow = gated('slow')
    catalog.registerSource(slow)
    const run = catalog.refresh()
    const late = scripted('late', [reading('late-entry')])
    catalog.registerSource(late)
    slow.release(reading('early'))
    await settle()
    slow.release(reading('early'))
    const snapshot = await run
    expect(snapshot.entries.map(item => item.name)).toEqual(['early', 'late-entry'])
    await catalog.dispose()
  })

  it('discards the result of a source that was removed while its read ran', async () => {
    const { catalog } = setup()
    const source = gated('vanishing')
    const dispose = catalog.registerSource(source)
    const run = catalog.refresh()
    dispose()
    source.release(reading('ghost'))
    expect((await run).entries).toEqual([])
  })

  it('refreshes on the configured interval, never overlapping a run that is still open', async () => {
    const { catalog, clock } = setup()
    const source = scripted('tick', [reading('a')])
    catalog.registerSource(source)
    catalog.start()
    await catalog.refresh()
    const afterFirst = source.reads
    await clock.advance(60_000)
    expect(source.reads).toBe(afterFirst + 1)
    await clock.advance(60_000)
    expect(source.reads).toBe(afterFirst + 2)
    await catalog.dispose()
  })
})

describe('teardown', () => {
  it('clears the timer, aborts reads in flight, and rejects the running and later refreshes as closed', async () => {
    const { catalog, clock } = setup()
    let aborted: unknown
    const source = scripted('hung', [signal => new Promise(() => { signal.addEventListener('abort', () => { aborted = signal.reason }) })])
    catalog.registerSource(source)
    catalog.start()
    const run = catalog.refresh()
    const rejected = run.catch((error: unknown) => error)
    await catalog.dispose()
    expect(await rejected).toMatchObject({ code: 'CAPABILITY_CLOSED' })
    expect(aborted).toMatchObject({ code: 'CAPABILITY_CLOSED' })
    expect(clock.pendingTimers).toBe(0)
    await expect(catalog.refresh()).rejects.toMatchObject({ code: 'CAPABILITY_CLOSED' })
    await catalog.dispose()
    expect(clock.pendingTimers).toBe(0)
  })

  it('leaves no timer when it was never started or never had a read', async () => {
    const { catalog, clock } = setup()
    await catalog.dispose()
    expect(clock.pendingTimers).toBe(0)
  })
})

describe('abort listeners of a read', () => {
  it('leaves no abort listener behind on the signal of a read that finished first', async () => {
    const { catalog } = setup()
    const live = new Set<EventListenerOrEventListenerObject>()
    const add = vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) {
      if (type === 'abort' && listener !== null) live.add(listener)
      EventTarget.prototype.addEventListener.call(this, type, listener, options)
    })
    const remove = vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) {
      if (type === 'abort' && listener !== null) live.delete(listener)
      EventTarget.prototype.removeEventListener.call(this, type, listener, options)
    })
    try {
      catalog.registerSource(scripted('alpha', [reading('one')]))
      await catalog.refresh()
      await catalog.refresh()
      expect(add).toHaveBeenCalled()
      expect(remove).toHaveBeenCalled()
      expect(live.size).toBe(0)
    } finally {
      add.mockRestore()
      remove.mockRestore()
    }
  })
})
