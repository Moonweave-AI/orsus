import { expect, it } from 'vitest'
import { queryOptions } from '../src/query-options.ts'
import { MessageStore } from '../src/store.ts'
import { MessageService } from '../src/service.ts'

it('validates chronological bounds and cursor inputs', () => {
  expect(queryOptions({ order: 'desc', after: '2026-11-03T00:00:00Z' })).toMatchObject({ order: 'desc', after: '2026-11-03T00:00:00Z' })
  for (const params of [{ order: 'latest' }, { cursor: {} }, { before: 'yesterday' }, { after: '2026-11-04T00:00:00Z', before: '2026-11-03T00:00:00Z' }]) expect(() => queryOptions(params)).toThrow()
})

it('reads the newest synthetic messages and traverses equal-time records without duplicates', () => {
  const store = MessageStore.open(':memory:')
  try {
    store.ingest(Array.from({ length: 1201 }, (_, n) => ({ sourceId: 's', platform: 'import' as const, accountId: 'a', generation: 1, conversationId: 'c', nativeId: String(n), senderId: 's', occurredAt: n === 1200 ? '2026-11-04T00:00:00Z' : '2026-11-03T00:00:00Z', observedAt: '2026-11-04T00:00:00Z', kind: 'message.created' as const, content: `row ${n}`, contentType: 'text', locator: String(n), sourceEventKey: String(n) })))
    const scope = { accountIds: ['a'] }
    const first = store.getMessages(scope, { conversationId: 'c', order: 'desc', limit: 500 })
    expect(first.items[0]?.nativeId).toBe('1200')
    const ids = first.items.map(m => m.messageId)
    let cursor = first.nextCursor
    while (cursor !== null) {
      const page = store.getMessages(scope, { conversationId: 'c', order: 'desc', limit: 500, cursor })
      ids.push(...page.items.map(m => m.messageId)); cursor = page.nextCursor
    }
    expect(ids).toHaveLength(1201); expect(new Set(ids).size).toBe(1201)
    expect(() => store.getMessages(scope, { conversationId: 'other', order: 'desc', limit: 500, cursor: first.nextCursor! })).toThrow()
    const service = new MessageService(store, scope)
    expect(service.call({ role: 'query', method: 'search_messages', params: { order: 'desc', query: 'row 1200' } })).toMatchObject({ items: [{ nativeId: '1200' }], hasMore: false, coverage: { complete: false } })
  } finally { store.close() }
})
