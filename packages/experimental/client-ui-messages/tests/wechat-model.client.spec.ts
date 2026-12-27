/** Ordering, merging, day groups, addresses, reconnect delay and picture URLs. */
import { describe, expect, it } from 'vitest'
import {
  groupByDay, imageDataUrl, mergeConversations, mergeMessages, parseWechatRoute, reconnectDelay, wechatHash,
} from '../src/client/wechat/model.ts'
import { resolveLimits } from '../src/client/wechat/config.ts'
import { message } from './wechat-fixture.client.tsx'

describe('WeChat page rules', () => {
  it('merges by message id, newest copy first, in time order', () => {
    const merged = mergeMessages([message(2), message(1)], [message(3), message(2, { text: 'again' })])
    expect(merged.map(item => [item.messageId, item.text])).toEqual([['m001', 'line 1'], ['m002', 'again'], ['m003', 'line 3']])
  })

  it('orders conversations by their newest message', () => {
    const row = (id: string, n: number) => ({ conversationId: id, name: id, kind: null, memberCount: null, lastMessage: message(n) })
    expect(mergeConversations([row('a', 1), row('b', 2)], [row('a', 3)]).map(item => item.conversationId)).toEqual(['a', 'b'])
  })

  it('splits messages by local day', () => {
    const groups = groupByDay([message(1, { occurredAt: new Date(2026, 0, 5, 23, 59).toISOString() }),
      message(2, { occurredAt: new Date(2026, 0, 6, 0, 1).toISOString() })])
    expect(groups.map(group => group.day)).toEqual(['2026-01-05', '2026-01-06'])
  })

  it('reads and writes addresses', () => {
    expect(parseWechatRoute('#/wechat/groups')).toEqual({ tab: 'groups', conversationId: '' })
    expect(parseWechatRoute(wechatHash({ tab: 'chats', conversationId: 'a@chatroom' }))?.conversationId).toBe('a@chatroom')
    expect(parseWechatRoute('#/wechat/chat/%E0')?.conversationId).toBe('')
    expect(parseWechatRoute('#/messages')).toBeUndefined()
  })

  it('doubles the reconnect delay up to the maximum', () => {
    expect([1, 2, 3, 4, 9].map(n => reconnectDelay(n, 100, 500))).toEqual([100, 200, 400, 500, 500])
  })

  it('builds picture URLs for raster types only', () => {
    expect(imageDataUrl('image/png', 'aGk=')).toBe('data:image/png;base64,aGk=')
    expect(imageDataUrl('image/svg+xml', 'aGk=')).toBeNull()
    expect(imageDataUrl('image/png', '"><script>')).toBeNull()
  })

  it('refuses contradictory reconnect settings', () => {
    expect(resolveLimits({}).listPageSize).toBe(50)
    expect(() => resolveLimits({ reconnectInitialMs: 5000, reconnectMaxMs: 1000 })).toThrow('reconnectInitialMs')
    expect(() => resolveLimits({ listPageSize: 2000 })).toThrow()
  })
})
