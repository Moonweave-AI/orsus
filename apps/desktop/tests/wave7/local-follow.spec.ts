/** Captured native Fliggy official page/detail replies and synthetic signed-in account checks. */
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { localFollowFliggyFeed } from '../../src/feed-sources/wave7/local-follow.ts'
import { fliggyFeed } from '../../src/feed-sources/wave4/d18-fliggy.ts'
import { record } from '../../src/feed-sources/wave4/d01-transport.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { fliggyFollowFixture as harness, readFliggyFixture as fixture } from './local-follow-fixture.ts'

const command = localFollowFliggyFeed.commands.F2
const detail = localFollowFliggyFeed.detail?.command
if (!command || command.driver !== 'local' || !command.authPage || !detail || detail.driver !== 'local') throw new Error('Missing native Fliggy following reader')
const following = command
const actor = command.authPage
const open = detail
const pageReply = fixture('fliggy-official-page')
const details = fixture('fliggy-official-details')
if (!Array.isArray(details)) throw new Error('Missing captured native details')
const firstId = '70263587443577'
const firstUrl = `https://market.m.taobao.com/app/trip/rx-content-community/pages/video?contentId=${firstId}`
const firstDetail = record(details[0]).response
const noFetch: typeof fetch = async () => { throw new Error('Unexpected request') }

describe('Fliggy native selected shop following', () => {
  it('verifies the server account and live follow relationship around the native official first page', async () => {
    const h = harness()
    expect(await actor.verifyActor(h.page)).toBe('123456789')
    const rows = await following.read({ page: h.page, actor: '123456789', args: { shop: '3504342744' }, fetch: h.fetcher })
    if (!Array.isArray(rows)) throw new Error('Missing official rows')
    expect(rows).toHaveLength(20)
    expect(rows[0]).toMatchObject({ id: `official:3504342744:${firstId}`, url: firstUrl, title: '三亚海棠湾JW万豪度假酒店｜别墅管家服务' })
    expect(rows.some(row => record(row).summary && String(record(row).summary).startsWith('marriott海外天猫官方'))).toBe(true)
    expect(rows[0]).not.toHaveProperty('content')
    expect(h.calls.map(row => row.api)).toEqual(['mtop.user.getUserSimple', 'mtop.user.getUserSimple',
      'mtop.fliggy.miniApp.store.focus.info.get', 'mtop.trip.hotel.mi.contentFeeds.getContentsByType',
      'mtop.fliggy.miniApp.store.focus.info.get', 'mtop.user.getUserSimple'])
    expect(h.calls[3]?.data).toEqual({ contentType: '官方', pageNo: 1, sortField: 'score' })
    await expect(JSON.stringify(rows, null, 2) + '\n').toMatchFileSnapshot('./expected/fliggy-official-follow-page.json')
  })

  it('rejects a guest, a changed server account and an unfollowed shop before retaining publications', async () => {
    const guest = harness({ accounts: [] })
    await expect(actor.verifyActor(guest.page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const changed = harness({ accounts: ['123456789', '987654321'] })
    await expect(following.read({ page: changed.page, actor: '123456789', args: { shop: '3504342744' }, fetch: changed.fetcher })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const unfollowed = harness({ follows: false })
    await expect(following.read({ page: unfollowed.page, actor: '123456789', args: { shop: '3504342744' }, fetch: unfollowed.fetcher })).rejects.toThrow('does not follow')
    expect(unfollowed.calls.some(row => row.api.includes('getContentsByType'))).toBe(false)
  })

  it('refuses wrong shop metadata, unsupported modules, inventory and wrong native page responses', async () => {
    const wrong = harness({ metadata: { success: true, status: 0, module: { globalData: { sellerId: '99' } } } })
    await expect(following.read({ page: wrong.page, actor: '123456789', args: { shop: '3504342744' }, fetch: wrong.fetcher })).rejects.toThrow('another shop')
    const unsupported = harness({ metadata: fixture('fliggy-shop-home') })
    await expect(following.read({ page: unsupported.page, actor: '123456789', args: { shop: '3504342744' }, fetch: unsupported.fetcher })).rejects.toThrow('publication module')
    for (const patch of [{ currentPageNo: 2 }, { items: [{ contentId: 1, type: 3, title: '商品', tabName: '官方' }] }]) {
      const payload = structuredClone(record(pageReply))
      const data = record(payload.data)
      payload.data = { ...data, module: { ...record(data.module), ...patch } }
      const h = harness({ rows: payload })
      await expect(following.read({ page: h.page, actor: '123456789', args: { shop: '3504342744' }, fetch: h.fetcher })).rejects.toThrow('official publication')
    }
  })

  it('opens the exact native public caption without relabelling the feed summary as full text', async () => {
    const h = harness()
    const rows = await open.read({ page: h.page, args: { url: firstUrl }, fetch: h.fetcher })
    if (!Array.isArray(rows)) throw new Error('Missing Fliggy native full caption')
    expect(rows).toMatchObject([{ id: `official:3504342744:${firstId}`, url: firstUrl,
      publishedAt: '2026-09-30T05:46:37.409Z' }])
    expect(record(rows[0]).content).toContain('JW MARRIOTT. STAY IN THE MOMENT.')
    expect(h.calls[1]?.data).toEqual({ contentId: firstId, platform: null })
    await expect(JSON.stringify(rows, null, 2) + '\n').toMatchFileSnapshot('./expected/fliggy-official-native-full.json')
    const payload = structuredClone(record(firstDetail))
    const data = record(payload.data)
    payload.data = { ...data, data: { ...record(data.data), contentId: '99999' } }
    const wrong = harness({ publication: payload })
    await expect(open.read({ page: wrong.page, args: { url: firstUrl }, fetch: wrong.fetcher })).rejects.toThrow('same public official publication')
  })

  it('reads the captured official article body through its own native identity and share address', async () => {
    const h = harness({ publication: record(details[1]).response })
    const url = 'https://outfliggys.m.taobao.com/app/trip/rx-content-community/pages/detail?contentId=506281671093'
    const rows = await open.read({ page: h.page, args: { url }, fetch: h.fetcher })
    if (!Array.isArray(rows)) throw new Error('Missing Fliggy native full article')
    expect(rows).toMatchObject([{ id: 'official:3504342744:506281671093', url,
      title: '情人节倒计时2⃣️天|以爱之名 喜爱万分' }])
    expect(record(rows[0]).content).toContain('共赴这场浪漫之旅🎈奏响爱的乐章🎵')
    expect(h.calls[1]?.data).toEqual({ contentId: '506281671093', platform: null })
  })

  it('keeps prior Fliggy commands and product detail routing', async () => {
    expect(localFollowFliggyFeed.commands.F1).toBe(fliggyFeed.commands.F1)
    expect(localFollowFliggyFeed.commands.F4).toBe(fliggyFeed.commands.F4)
    expect(localFollowFliggyFeed.commands.F5).toBe(fliggyFeed.commands.F5)
    const goto = vi.fn(async (_url: string) => {})
    const page = feedPageFixture({ goto, evaluate: async () => ({ title: '原商品', seller: '原商家', blocks: ['原预订规则'] }) })
    await expect(open.read({ page, args: { url: 'https://traveldetail.fliggy.com/item.htm?id=12345' }, fetch: noFetch }))
      .resolves.toMatchObject([{ id: '12345', title: '原商品', content: { text: '商家 · 原商家\n\n原预订规则', format: 'text', truncated: true } }])
    expect(goto).toHaveBeenCalledWith('https://outfliggys.m.taobao.com/app/trip/rx-travel-detail/pages/index?id=12345')
  })
})
