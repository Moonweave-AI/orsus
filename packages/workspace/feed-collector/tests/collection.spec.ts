import { brandString } from '@moonweaveai/cantilune-brand'
import { describe, expect, it } from 'vitest'
import { FeedCollection } from '../src/collection.ts'
import type { FeedSourceId } from '../src/types.ts'

const rss = brandString<FeedSourceId>('rss')
const atom = brandString<FeedSourceId>('atom')
const fetchedAt = '2026-11-05T00:00:00.000Z'

describe('collected feeds', () => {
  it('filters source, flow, and normalized terms against complete retained text', () => {
    const collection = new FeedCollection(4096)
    const a = collection.retain(rss, 'F5', undefined, { status: 'ok', fetchedAt,
      items: [{ id: 'same', title: 'Weekly notes', content: { text: 'Ｃａｎｔｉｌｕｎｅ 真實消息', format: 'text' } }],
    })
    const b = collection.retain(atom, 'F2', undefined, { status: 'ok', fetchedAt,
      items: [{ id: 'same', title: 'Cantilune', summary: 'Preview only' }],
    })
    const ref = a.items[0]!.ref!
    expect(ref).not.toBe(b.items[0]!.ref)
    expect(a.items[0]).not.toHaveProperty('content')
    expect(collection.search({ mode: 'collected', query: 'cantilune 消息', source: rss, flow: 'F5' }))
      .toMatchObject({ status: 'ok', items: [{ ref, source: rss, item: { title: 'Weekly notes' } }], truncated: false })
    expect(collection.search({ mode: 'collected', query: 'cantilune', source: atom, flow: 'F5' }))
      .toEqual({ status: 'ok', mode: 'collected', items: [], truncated: false })
    expect(collection.readItem(ref)).toMatchObject({
      status: 'ok', content: { kind: 'full', text: 'Ｃａｎｔｉｌｕｎｅ 真實消息', format: 'text' },
    })
    expect(collection.readItem(b.items[0]!.ref!)).toMatchObject({
      status: 'ok', content: { kind: 'summary', text: 'Preview only' },
    })
  })

  it('excludes signed-in snapshots without explicit account visibility and evicts old revisions', () => {
    const collection = new FeedCollection(1024)
    const previous = collection.retain(rss, 'F6', undefined, { status: 'ok', fetchedAt,
      items: [{ id: 'x', title: 'Private account A', content: { text: 'A', format: 'text' } }],
    }, 'account-a')
    const ref = previous.items[0]!.ref!
    const request = { mode: 'collected' as const, query: 'Private', source: rss }
    expect(collection.search(request)).toMatchObject({ status: 'ok', items: [] })
    expect(collection.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(collection.search(request, collection.snapshots())).toMatchObject({ status: 'ok', items: [{ ref }] })
    const replacement = collection.retain(rss, 'F6', undefined, { status: 'ok', fetchedAt,
      items: [{ id: 'x', title: 'Private account A', content: { text: 'A', format: 'text' } }],
    }, 'account-b')
    expect(replacement.items[0]?.ref).not.toBe(ref)
    expect(collection.readItem(ref, collection.snapshots())).toEqual({ status: 'unavailable' })
  })
})
