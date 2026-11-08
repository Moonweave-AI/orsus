import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave7NewsFinanceFeeds } from '../../src/feed-sources/wave7/news-finance.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

// Native web consumer: https://web.okjike.com/assets/index-COQcR2LR.js (Oo/Wc/tE).
// Independently captured selected/热门 tab: https://github.com/bqw1013/AnyTrend/tree/main/assets/websculpt-commands/commands/jike/get-hot
const topic = '63579abb6724cc583b9bba9a'
const postId = '6aeed8a3136b2761c65b3831'
const actor = '9653043B-54DD-4AE5-8DC7-C7FD0FA0BF87'
const command = wave7NewsFinanceFeeds[0]?.commands.F4
if (!command || command.driver !== 'local') throw new Error('Missing Jike native topic hot reader')
const page = feedPageFixture({ evaluate: vi.fn(async () => ({ token: 'fixture-token', device: 'fixture-device' })) })
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct request') }
const ok = (value: object) => Response.json({ success: true, ...value })
const account = (username = actor) => ok({ user: { username } })
const metadata = (name = '热门') => ok({ data: { id: topic, type: 'TOPIC', content: 'AI探索站', isValid: true,
  operateStatus: 'ONLINE', tabs: [{ name: '动态', type: 'square' }, { name, type: 'selected' }] } })
const post = { id: postId, type: 'ORIGINAL_POST', status: 'NORMAL', isSuppressed: false, topic: { id: topic },
  content: '原生热门动态\n完整正文', createdAt: '2026-11-07T07:52:03.062Z', user: { screenName: '公开作者' } }

describe('Jike native selected-topic hot feed', () => {
  it('verifies the native hot tab and preserves provider order, membership, full body and stable item identity', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce(ok({ data: [post, { ...post, id: '6aeed8a3136b2761c65b3832', topic: { id: '111111111111111111111111' } }] }))
      .mockResolvedValueOnce(account())
    const result = await command.read({ page, actor, args: { topic }, fetch: noFetch, sessionFetch: fetcher })
    expect(result).toEqual([{ id: postId, title: '原生热门动态', url: `https://web.okjike.com/originalPost/${postId}`,
      publishedAt: post.createdAt, content: post.content, summary: 'AI探索站 · 热门 #1' }])
    expect(fetcher.mock.calls.map(([url]) => url instanceof Request ? url.url : url.toString())).toEqual([
      'https://api.ruguoapp.com/1.0/users/profile', `https://api.ruguoapp.com/1.0/topics/getDetail?id=${topic}`,
      'https://api.ruguoapp.com/1.0/topics/tabs/selected/feed', 'https://api.ruguoapp.com/1.0/users/profile',
    ])
    const init = fetcher.mock.calls[2]?.[1]
    expect(init?.method).toBe('POST')
    if (typeof init?.body !== 'string') throw new Error('Missing Jike native JSON request')
    expect(JSON.parse(init.body)).toEqual({ topicId: topic, limit: 20 })
    expect(init?.headers).toMatchObject({ platform: 'web', 'x-jike-access-token': 'fixture-token' })
    expect(command.input?.pattern && new RegExp(`^${command.input.pattern}$`).test(`https://web.okjike.com/topic/${topic}/selected`)).toBe(true)
  })

  it('refuses an absent topic, a non-hot selected tab, an empty response and a switched account', async () => {
    const context = { page, actor, fetch: noFetch, args: { topic } }
    const missing = vi.fn<typeof fetch>()
    await expect(command.read({ ...context, args: {}, sessionFetch: missing })).rejects.toThrow('selection')
    expect(missing).not.toHaveBeenCalled()
    const editorial = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(metadata('精选'))
    await expect(command.read({ ...context, sessionFetch: editorial })).rejects.toThrow('no native hot tab')
    expect(editorial).toHaveBeenCalledTimes(2)
    const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce(ok({ data: [] }))
    await expect(command.read({ ...context, sessionFetch: empty })).rejects.toThrow('no readable posts')
    const changed = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce(ok({ data: [post] })).mockResolvedValueOnce(account('other-user'))
    await expect(command.read({ ...context, sessionFetch: changed })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('rejects an expired native session instead of falling back to chronological or anonymous content', async () => {
    const denied = vi.fn<typeof fetch>(async () => new Response('', { status: 401 }))
    await expect(command.read({ page, actor, args: { topic }, fetch: noFetch, sessionFetch: denied }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(denied).toHaveBeenCalledTimes(1)
    expect(wave7NewsFinanceFeeds[0]?.sourceName).toBe('即刻')
    expect(command.fields).toMatchObject({ content: 'content', contentFormat: 'text' })
  })
})
