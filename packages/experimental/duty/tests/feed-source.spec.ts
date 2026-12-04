import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  createDutyFeedSource, DutyFeedError, resolveFeedSourceConfig, subscriptionKey,
  type DutyFeedItem, type FeedReader, type FeedSourceConfigInput, type FeedSubscriptionRef,
} from '../src/sources/feed.ts'
import { cosineSimilarity, extractEntities, extractLinks } from '../src/sources/feed-cluster.ts'
import type { TriggerEvent } from '../src/types.ts'
import fixture from './fixtures/feed-outlets.json' with { type: 'json' }

const recorded = z.object({
  recordedAt: z.string(),
  items: z.array(z.object({
    outlet: z.string(), id: z.string(), url: z.string(), title: z.string(), summary: z.string(),
    offsetMinutes: z.number(), embedding: z.array(z.number()),
  })),
}).parse(fixture)
type Recorded = (typeof recorded.items)[number]
const late = z.object({ late: z.object({
  outlet: z.string(), id: z.string(), url: z.string(), title: z.string(), summary: z.string(),
  offsetMinutes: z.number(), embedding: z.array(z.number()),
}), lookalike: z.object({
  outlet: z.string(), id: z.string(), url: z.string(), title: z.string(), summary: z.string(),
  offsetMinutes: z.number(), embedding: z.array(z.number()),
}) }).parse(fixture)

const T0 = new Date(recorded.recordedAt)
const resident = ResidentId('resident-1')
const ref: FeedSubscriptionRef = { source: 'rss', flow: 'F1', resource: 'https://harbor.example/feed' }
const base: FeedSourceConfigInput = {
  instance: 'news', subscriptions: [{ resident: 'resident-1', ...ref }],
  pollSeconds: 60, similarity: 0.9, windowSeconds: 3600, settleSeconds: 300,
}

function toItem(record: Recorded): DutyFeedItem {
  return {
    id: record.id, url: record.url, title: record.title, summary: record.summary, outlet: record.outlet,
    publishedAt: T0.getTime() + record.offsetMinutes * 60_000,
  }
}

function setup(overrides: Partial<FeedSourceConfigInput> = {}, initial: readonly Recorded[] = recorded.items) {
  const clock = createFakeClock(T0)
  const all = [...initial, late.late, late.lookalike]
  let current: readonly Recorded[] = initial
  const reader = {
    owns: vi.fn((_ref: FeedSubscriptionRef): boolean | Promise<boolean> => true),
    read: vi.fn((_ref: FeedSubscriptionRef, _signal: AbortSignal) => Promise.resolve(current.map(toItem))),
  } satisfies FeedReader
  const embed = vi.fn((texts: readonly string[], _signal: AbortSignal) => Promise.resolve(texts.map((text) => {
    const hit = all.find(item => text.startsWith(item.title))
    return hit?.embedding ?? [0, 0, 0]
  })))
  const emit = vi.fn<(event: TriggerEvent) => void>()
  const errors: unknown[] = []
  let residents = [resident]
  const source = createDutyFeedSource({
    config: resolveFeedSourceConfig({ ...base, ...overrides }), clock, reader, embed,
    residents: () => residents, onError: (error) => { errors.push(error) },
  })
  return {
    clock, reader, embed, emit, errors, source,
    setItems(items: readonly Recorded[]) { current = items },
    setResidents(next: ResidentId[]) { residents = next },
  }
}

function cited(event: TriggerEvent): { sources: { outlet: string | null; url: string }[]; omitted: number; headline: string } {
  const block = event.payload[0]
  if (block?.type !== 'text') throw new Error('expected a text block')
  const envelope = z.object({ data: z.object({
    headline: z.string(), omitted: z.number(),
    sources: z.array(z.object({ outlet: z.string().nullable(), url: z.string() })),
  }) }).parse(JSON.parse(block.text))
  return envelope.data
}

describe('duty feed source', () => {
  it('admits one event citing every outlet that reported the same event, and keeps unrelated items apart', async () => {
    const t = setup()
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.source.openClusters()).toBe(2)
    expect(t.emit).not.toHaveBeenCalled()
    await t.clock.advance(300_000)
    expect(t.emit).toHaveBeenCalledTimes(2)
    const events = t.emit.mock.calls.map(([event]) => event)
    const deal = events.find(event => cited(event).headline.startsWith('Acme acquires'))
    const weather = events.find(event => cited(event).headline.startsWith('Oslo'))
    expect(cited(deal as TriggerEvent).sources.map(source => source.outlet)).toEqual(['Harbor Ledger', 'Daily Meridian', 'Tech Courier'])
    expect(cited(weather as TriggerEvent).sources).toHaveLength(1)
    expect(deal).toMatchObject({ kind: 'feed', trust: 'untrusted', targets: [resident], origin: { source: 'news' } })
    expect(deal?.dedupeKey).toContain('cantilune:feed/news')
    expect(t.errors).toEqual([])
    stop()
  })

  it('joins a late item to the open cluster without a new event, then closes after the window', async () => {
    const t = setup()
    const stop = t.source.start(t.emit)
    await t.clock.advance(360_000)
    expect(t.emit).toHaveBeenCalledTimes(2)
    t.setItems([...recorded.items, late.late])
    await t.clock.advance(60_000)
    expect(t.embed).toHaveBeenLastCalledWith([`${late.late.title}\n${late.late.summary}`], expect.any(AbortSignal))
    expect(t.emit).toHaveBeenCalledTimes(2)
    expect(t.source.openClusters()).toBe(2)
    await t.clock.advance(3_600_000)
    expect(t.source.openClusters()).toBe(0)
    expect(t.emit).toHaveBeenCalledTimes(2)
    stop()
  })

  it('opens a new cluster for a similar item once the first cluster closed', async () => {
    const t = setup({ windowSeconds: 900, settleSeconds: 300 }, [recorded.items[0] as Recorded])
    const stop = t.source.start(t.emit)
    await t.clock.advance(360_000)
    expect(t.emit).toHaveBeenCalledTimes(1)
    await t.clock.advance(600_000)
    expect(t.source.openClusters()).toBe(0)
    t.setItems([{ ...late.late, offsetMinutes: 16 }])
    await t.clock.advance(60_000)
    await t.clock.advance(300_000)
    expect(t.emit).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps similar vectors apart when they share no entity or link', async () => {
    const t = setup({}, [recorded.items[0] as Recorded, late.lookalike])
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.source.openClusters()).toBe(2)
    stop()
  })

  it('merges by similarity alone when no shared signal is required', async () => {
    const t = setup({ minSharedSignals: 0 }, [recorded.items[0] as Recorded, late.lookalike])
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.source.openClusters()).toBe(1)
    stop()
  })

  it('does not admit items published before the window', async () => {
    const t = setup({ windowSeconds: 480, settleSeconds: 60 })
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.embed.mock.calls[0]?.[0]).toHaveLength(2)
    expect(t.source.openClusters()).toBe(2)
    stop()
  })

  it('refuses a subscription the owner does not hold and a resident that is not active', async () => {
    const t = setup()
    t.reader.owns.mockResolvedValue(false)
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.reader.read).not.toHaveBeenCalled()
    expect(t.errors[0]).toMatchObject({ code: 'DUTY_FEED_OWNERSHIP' })
    expect(t.errors[0]).toBeInstanceOf(DutyFeedError)
    t.reader.owns.mockResolvedValue(true)
    t.setResidents([])
    await t.clock.advance(60_000)
    expect(t.reader.read).not.toHaveBeenCalled()
    expect(t.errors).toHaveLength(2)
    expect(t.emit).not.toHaveBeenCalled()
    stop()
  })

  it('reports unusable embeddings and retries the items at the next poll', async () => {
    const t = setup()
    t.embed.mockResolvedValueOnce([[1]])
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.errors[0]).toMatchObject({ code: 'DUTY_FEED_EMBEDDING' })
    expect(t.source.openClusters()).toBe(0)
    await t.clock.advance(60_000)
    expect(t.source.openClusters()).toBe(2)
    stop()
  })

  it('reports non-finite vectors', async () => {
    const t = setup({}, [recorded.items[0] as Recorded])
    t.embed.mockResolvedValueOnce([[Number.NaN, 1]])
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.errors[0]).toMatchObject({ code: 'DUTY_FEED_EMBEDDING' })
    stop()
  })

  it('reports read failures and survives a throwing error sink', async () => {
    const clock = createFakeClock(T0)
    const sink = vi.fn(() => { throw new Error('sink failed') })
    const source = createDutyFeedSource({
      config: resolveFeedSourceConfig(base), clock,
      reader: { owns: () => true, read: () => Promise.reject(new Error('offline')) },
      embed: () => Promise.resolve([]), residents: () => [resident], onError: sink,
    })
    const stop = source.start(vi.fn())
    await clock.advance(120_000)
    expect(sink).toHaveBeenCalledTimes(2)
    stop()
  })

  it('limits open clusters and cited items', async () => {
    const t = setup({ maxOpenClusters: 1 })
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.source.openClusters()).toBe(1)
    expect(t.errors[0]).toMatchObject({ code: 'DUTY_FEED_CLUSTER_LIMIT' })
    stop()

    const capped = setup({ maxClusterItems: 2 }, recorded.items.slice(0, 3))
    const stopCapped = capped.source.start(capped.emit)
    await capped.clock.advance(360_000)
    const [event] = capped.emit.mock.calls[0] ?? []
    expect(cited(event as TriggerEvent)).toMatchObject({ omitted: 1 })
    expect(cited(event as TriggerEvent).sources).toHaveLength(2)
    stopCapped()
  })

  it('cites a URL once and caps pulled items per poll', async () => {
    const duplicate = { ...(recorded.items[0] as Recorded), id: 'hl-1b' }
    const t = setup({ maxItemsPerPoll: 2 }, [recorded.items[0] as Recorded, duplicate, recorded.items[1] as Recorded])
    const stop = t.source.start(t.emit)
    await t.clock.advance(360_000)
    const [event] = t.emit.mock.calls[0] ?? []
    expect(t.embed.mock.calls[0]?.[0]).toHaveLength(2)
    expect(cited(event as TriggerEvent).sources.map(source => source.outlet)).toEqual(['Harbor Ledger', 'Daily Meridian'])
    stop()
  })

  it('reports an event that exceeds the data limit', async () => {
    const t = setup({ maxDataBytes: 10 }, [recorded.items[0] as Recorded])
    const stop = t.source.start(t.emit)
    await t.clock.advance(360_000)
    expect(t.emit).not.toHaveBeenCalled()
    expect(t.errors[0]).toMatchObject({ code: 'CLOUDEVENT_TOO_LARGE' })
    stop()
  })

  it('stops timers and in-flight work when the source is disposed', async () => {
    const t = setup()
    const gate = Promise.withResolvers<readonly (readonly number[])[]>()
    t.embed.mockReturnValueOnce(gate.promise)
    const stop = t.source.start(t.emit)
    const advancing = t.clock.advance(60_000)
    await vi.waitFor(() => { expect(t.embed).toHaveBeenCalledOnce() })
    stop()
    expect(t.clock.pendingTimers).toBe(0)
    gate.resolve(recorded.items.map(item => item.embedding))
    await advancing
    await t.clock.advance(3_600_000)
    expect(t.source.openClusters()).toBe(0)
    expect(t.emit).not.toHaveBeenCalled()
    expect(t.errors).toEqual([])
  })

  it('stops timers of open clusters', async () => {
    const t = setup()
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.clock.pendingTimers).toBe(5)
    stop()
    expect(t.clock.pendingTimers).toBe(0)
  })

  it('describes itself', () => {
    expect(setup().source.describe()).toContain('"news"')
  })
})

describe('feed source configuration', () => {
  it('fills tunables only through resolve and fails loud on bad settings', () => {
    expect(resolveFeedSourceConfig({ instance: 'n', subscriptions: [{ resident: 'r', source: 's', flow: 'F1' }] })).toMatchObject({
      pollSeconds: 300, similarity: 0.8, windowSeconds: 21_600, settleSeconds: 600, minSharedSignals: 1,
      maxItemsPerPoll: 100, maxOpenClusters: 200, maxClusterItems: 20, maxDataBytes: 262_144,
    })
    const sub = { resident: 'r', source: 's', flow: 'F1' }
    const bad = (extra: Partial<FeedSourceConfigInput>) => () => resolveFeedSourceConfig({ instance: 'n', subscriptions: [sub], ...extra })
    expect(bad({ instance: ' ' })).toThrow('instance')
    expect(bad({ similarity: 0 })).toThrow('similarity')
    expect(bad({ similarity: 1.5 })).toThrow('similarity')
    expect(bad({ pollSeconds: 0 })).toThrow('pollSeconds')
    expect(bad({ windowSeconds: 60, settleSeconds: 61 })).toThrow('settleSeconds must not exceed')
    expect(bad({ subscriptions: [] })).toThrow('at least one')
    expect(bad({ subscriptions: [sub, sub] })).toThrow('twice')
    expect(bad({ subscriptions: [{ ...sub, resident: ' ' }] })).toThrow('resident')
    expect(bad({ subscriptions: [{ ...sub, flow: '' }] })).toThrow('source and a flow')
  })

  it('keys subscriptions by source, flow, and resource', () => {
    expect(subscriptionKey({ source: 'a', flow: 'F1' })).toBe('["a","F1",null]')
  })
})

describe('feed clustering helpers', () => {
  it('extracts entities, links, and cosine similarity', () => {
    expect(extractEntities('Acme buys Globex in Oslo, says ACME')).toEqual(['acme', 'globex', 'oslo'])
    expect([...extractLinks({ id: '1', url: 'https://a.example/x/', title: 't', summary: 'see https://b.example/y?utm_source=z.', publishedAt: 0 })])
      .toEqual(['https://a.example/x', 'https://b.example/y'])
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1)
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0)
  })

  it('uses supplied entities over extraction', async () => {
    const clock = createFakeClock(T0)
    const item = (id: string): DutyFeedItem => ({ id, url: `https://x.example/${id}`, title: 'plain words', publishedAt: T0.getTime(), entities: ['Shared'] })
    const source = createDutyFeedSource({
      config: resolveFeedSourceConfig({ ...base, similarity: 0.5 }), clock,
      reader: { owns: () => true, read: () => Promise.resolve([item('1'), item('2')]) },
      embed: texts => Promise.resolve(texts.map(() => [1, 0])), residents: () => [resident], onError: vi.fn(),
    })
    const stop = source.start(vi.fn())
    await clock.advance(60_000)
    expect(source.openClusters()).toBe(1)
    stop()
  })
})
