import { describe, expect, it } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { createDutySubscriptionReader } from '../src/duty-reader.ts'
import type { FeedSourceId, FeedSubscription } from '../src/types.ts'

const source = brandString<FeedSourceId>('rss')
const subscriptions: FeedSubscription[] = [
  {
    source, flow: 'F1', resource: 'https://a.example/feed', enabled: true,
    snapshot: {
      fetchedAt: '2026-12-03T10:00:00.000Z',
      items: [
        { id: '1', title: 'One', url: 'https://a.example/1', publishedAt: '2026-12-03T09:00:00.000Z', summary: 'S', sourceName: 'A' },
        { id: '2', title: 'Two', excerpt: 'E', publishedAt: 'garbage' },
      ],
    },
  },
  { source, flow: 'F2', enabled: true },
  { source, flow: 'F3', enabled: false, snapshot: { fetchedAt: '2026-12-03T10:00:00.000Z', items: [{ id: '9', title: 'Hidden' }] } },
]
const reader = createDutySubscriptionReader({ visible: () => Promise.resolve(subscriptions) })

describe('duty subscription reader', () => {
  it('reads items of an enabled saved subscription', async () => {
    const items = await reader.read({ source: 'rss', flow: 'F1', resource: 'https://a.example/feed' })
    expect(items).toEqual([
      { id: '1', url: 'https://a.example/1', title: 'One', summary: 'S', publishedAt: Date.parse('2026-12-03T09:00:00.000Z'), outlet: 'A' },
      { id: '2', url: 'rss#2', title: 'Two', summary: 'E', publishedAt: Date.parse('2026-12-03T10:00:00.000Z'), outlet: undefined },
    ])
  })

  it('refuses subscriptions the owner does not hold, has disabled, or has no snapshot for', async () => {
    expect(await reader.owns({ source: 'rss', flow: 'F1', resource: 'https://a.example/feed' })).toBe(true)
    expect(await reader.owns({ source: 'rss', flow: 'F1' })).toBe(false)
    expect(await reader.owns({ source: 'rss', flow: 'F3' })).toBe(false)
    expect(await reader.read({ source: 'rss', flow: 'F3' })).toEqual([])
    expect(await reader.read({ source: 'rss', flow: 'F2' })).toEqual([])
    expect(await reader.read({ source: 'other', flow: 'F1' })).toEqual([])
  })
})
