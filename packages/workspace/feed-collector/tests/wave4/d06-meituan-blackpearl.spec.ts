import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'

const api = 'https://apimeishi.meituan.com/blackpearl/pc/rank/'
const input = 'blackpearl/北京/北京菜'
const restaurant = {
  shopId: '755365024', shopName: '京艷·翰林书院', shopCountryCityName: '中国 北京',
  avgPriceDisplay: '¥880', diamondLevel: 2, cateName: '北京菜', cateId: 10, language: 'zh',
}

it('collects a selected Black Pearl Guide, retains the same restaurant, and rejects a foreign city', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  let location = restaurant.shopCountryCityName
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
    const request = new Request(target, init)
    expect(request.method).toBe('POST')
    if (request.url === api + 'getSelectorList') {
      return Response.json({ code: 200, data: { language: 'zh',
        countryCityInfoList: [{ countryName: '中国', cityList: [{ cityId: 2, cityName: '北京' }] }],
        cateList: [{ selfCatId: 10, cateName: '北京菜' }],
      } })
    }
    expect(request.url).toBe(api + 'filterList')
    expect(await request.json()).toMatchObject({
      pcRankListRequest: { cityId: 2, selfCatId: 10, pageNum: 1 },
      commonRequest: { language: 'zh' },
    })
    return Response.json({ code: 200, data: { totalCount: 1, shopList: [{ ...restaurant, shopCountryCityName: location }] } })
  })
  try {
    const invocation: RemoteInvocation = {
      peer: owner, request: { namespace: 'feeds', method: 'search', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === '美团')
    if (!source) throw new Error('Missing registered Meituan source')
    const board = await feeds.readInput(source.id, 'F4', input)
    if (board.status !== 'ok') throw new Error(`Meituan Black Pearl Guide collection returned ${board.status}`)
    expect(board.items).toMatchObject([{ id: restaurant.shopId, title: restaurant.shopName,
      url: 'https://blackpearl.meituan.com/home/zh/restaurant-detail?shopId=755365024',
      summary: '黑珍珠餐厅指南 · 2钻 · 中国 北京 · 北京菜 · ¥880',
    }])
    const matches = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: '翰林书院' })
    const hit = matches.status === 'ok' ? matches.items[0] : undefined
    if (!hit?.ref) throw new Error('Meituan search did not retain the restaurant')
    expect(hit.item.id).toBe(restaurant.shopId)
    await expect(feeds.readItem(hit.ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'summary', format: 'text', text: board.items[0]?.summary },
    })
    location = '中国 上海'
    await expect(feeds.readInput(source.id, 'F4', input)).resolves.toMatchObject({ status: 'failed' })
    expect(fetcher).toHaveBeenCalledTimes(4)
  } finally {
    fetcher.mockRestore()
    await owner.dispose()
    await ctx.fiber.dispose()
  }
})
